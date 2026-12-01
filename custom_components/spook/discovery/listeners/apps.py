"""Spook - Your homie. Discovery's ears for apps.

An app tells the Supervisor which integration it wants, by its domain, and
the Supervisor keeps that message for as long as the app runs. Home
Assistant reads them when it starts and is told about new ones, and starts
a flow for the integration, if it has it. For one it does not have, nothing
happens. This listener reads the same list, for the integrations of the
catalog.

Home Assistant is told about new messages on an address of its own, there
is nothing to subscribe to. So the list is read when listening starts, and
again every few minutes. Only on a system with the Supervisor; anywhere
else there are no apps, and nothing to read.
"""

from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Final

from homeassistant.core import callback
from homeassistant.helpers.event import async_track_time_interval
from homeassistant.helpers.hassio import is_hassio
from homeassistant.helpers.service_info.hassio import HassioServiceInfo

from ...const import LOGGER
from ..matching import apps_entry_matches

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable
    from datetime import datetime

    from homeassistant.core import CALLBACK_TYPE, HomeAssistant

    from ..entries import CatalogEntry

# How often to read the list again. An app that starts in between waits at
# most this long for its card.
REFRESH_INTERVAL: Final = timedelta(minutes=5)


class AppsListener:
    """Read what apps announce with the Supervisor, and report the matches."""

    def __init__(
        self,
        hass: HomeAssistant,
        catalog: Iterable[CatalogEntry],
        found: Callable[[CatalogEntry, HassioServiceInfo], None],
        gone: Callable[[str], None],
    ) -> None:
        """Set up the listener, without listening yet.

        `found` hears of every message that matches an entry, with the entry,
        as Home Assistant would hand it to the integration. `gone` hears the
        ID of every matched message that is no longer there.
        """
        self._hass = hass
        self._catalog = tuple(entry for entry in catalog if entry.apps)
        self._services = {
            rule.service for entry in self._catalog for rule in entry.apps
        }
        self._found = found
        self._gone = gone

        # The timer, there for as long as the listener listens.
        self._unsubscribe: CALLBACK_TYPE | None = None

        # The messages read so far, by their ID, as service info. The name of
        # an app is one more question to the Supervisor, asked once per
        # message.
        self._heard: dict[str, tuple[str, HassioServiceInfo]] = {}

    async def async_start(self) -> None:
        """Read the list, and read it again every few minutes."""
        if not self._catalog:
            return

        if not is_hassio(self._hass):
            LOGGER.debug("Discovery skips apps: there is no Supervisor here")
            return

        self._unsubscribe = async_track_time_interval(
            self._hass,
            self._async_refresh_on_time,
            REFRESH_INTERVAL,
            name="Spook discovery apps",
        )
        await self.async_refresh()

    async def async_stop(self) -> None:
        """Stop reading the list."""
        if self._unsubscribe is not None:
            self._unsubscribe()
            self._unsubscribe = None
        self._heard.clear()

    async def _async_refresh_on_time(self, _now: datetime) -> None:
        """Read the list again, on the timer."""
        await self.async_refresh()

    async def async_refresh(self) -> None:
        """Read the list, report what is new for the catalog and what is gone.

        A Supervisor that does not answer leaves things as they are, until
        the next time.
        """
        # Imported here: they need the Supervisor integration's own
        # requirements, which are only there when that integration is.
        # pylint: disable-next=import-outside-toplevel
        from aiohasupervisor import SupervisorError  # noqa: PLC0415

        # pylint: disable-next=import-outside-toplevel
        from homeassistant.components.hassio import (  # noqa: PLC0415
            get_supervisor_client,
        )

        client = get_supervisor_client(self._hass)
        try:
            messages = await client.discovery.list()
        except SupervisorError as err:
            LOGGER.debug(
                "Discovery could not read the apps from the Supervisor: %s", err
            )
            return

        listed: set[str] = set()
        for message in messages:
            if message.service not in self._services:
                continue

            uuid = message.uuid.hex
            listed.add(uuid)
            if uuid in self._heard:
                continue

            # The name of the app, asked the way Home Assistant asks it.
            try:
                app = await client.addons.addon_info(message.addon)
            except SupervisorError as err:
                LOGGER.debug(
                    "Discovery could not look up app %s: %s", message.addon, err
                )
                listed.discard(uuid)
                continue

            # Built the way Home Assistant builds it for the integration.
            info = HassioServiceInfo(
                config={**message.config, "addon": app.name},
                name=app.name,
                slug=message.addon,
                uuid=uuid,
            )
            self._heard[uuid] = (message.service, info)

        # Stopped while the Supervisor was asked: what came back is old news.
        if self._unsubscribe is None:
            return

        for uuid in list(self._heard):
            if uuid not in listed:
                del self._heard[uuid]
                self._gone(uuid)

        for service, info in self._heard.values():
            self.async_hear(service, info)

    @callback
    def async_hear(self, service: str, info: HassioServiceInfo) -> None:
        """Report a message to discovery, for every entry it matches."""
        for entry in self._catalog:
            if apps_entry_matches(entry, service, info):
                self._found(entry, info)
