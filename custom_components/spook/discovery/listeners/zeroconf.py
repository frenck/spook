"""Spook - Your homie. Discovery's ears for zeroconf.

Home Assistant only browses for the service types of integrations it has.
A device that needs an integration that is not installed announces itself,
and nobody listens. This listener browses for the service types of the
catalog, on Home Assistant's own zeroconf instance, and looks each
announcement up the way Home Assistant's discovery does.
"""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, Final

from zeroconf import BadTypeInNameException, ServiceStateChange
from zeroconf.asyncio import AsyncServiceBrowser, AsyncServiceInfo

from homeassistant.components.zeroconf import (
    async_get_async_instance,
    info_from_service,
)
from homeassistant.core import callback

from ...const import LOGGER
from ..matching import zeroconf_entry_matches

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable

    from zeroconf import Zeroconf

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.service_info.zeroconf import ZeroconfServiceInfo

    from ..entries import CatalogEntry

# How long to wait, in milliseconds, for a device to answer a lookup. The
# same as Home Assistant's own zeroconf discovery.
_REQUEST_TIMEOUT: Final = 3000


class ZeroconfListener:
    """Browse for the service types of the catalog, and report the matches."""

    def __init__(
        self,
        hass: HomeAssistant,
        catalog: Iterable[CatalogEntry],
        found: Callable[[CatalogEntry, ZeroconfServiceInfo], None],
        gone: Callable[[str], None],
    ) -> None:
        """Set up the listener, without listening yet.

        `found` hears of every announcement that matches an entry, with the
        entry. `gone` hears the name of every service that said goodbye.
        """
        self._hass = hass
        self._catalog = tuple(entry for entry in catalog if entry.zeroconf)
        self._found = found
        self._gone = gone
        self._browser: AsyncServiceBrowser | None = None
        self._zeroconf: Zeroconf | None = None

        # Lookups still waiting for a device to answer, by service name. What
        # one hears after its device said goodbye, or after listening
        # stopped, is old news.
        self._lookups: dict[str, asyncio.Task[None]] = {}

    async def async_start(self) -> None:
        """Start browsing."""
        types = sorted(
            {rule.type for entry in self._catalog for rule in entry.zeroconf}
        )
        if not types:
            return

        self._zeroconf = (await async_get_async_instance(self._hass)).zeroconf
        LOGGER.debug("Discovery browses zeroconf for: %s", ", ".join(types))
        self._browser = AsyncServiceBrowser(
            self._zeroconf, types, handlers=[self.async_service_update]
        )

    async def async_stop(self) -> None:
        """Stop browsing, and the lookups still waiting for an answer."""
        if self._browser is not None:
            await self._browser.async_cancel()
            self._browser = None

        lookups = list(self._lookups.values())
        self._lookups.clear()
        for lookup in lookups:
            lookup.cancel()
        await asyncio.gather(*lookups, return_exceptions=True)

    @callback
    def async_look_again(self, service_type: str, name: str) -> None:
        """Look at a service once more, like when it was announced just now."""
        if self._zeroconf is not None:
            self._async_look_up(self._zeroconf, service_type, name)

    @callback
    def async_service_update(
        self,
        zeroconf: Zeroconf,
        service_type: str,
        name: str,
        state_change: ServiceStateChange,
    ) -> None:
        """Follow what the browser hears."""
        if state_change is ServiceStateChange.Removed:
            if (lookup := self._lookups.pop(name, None)) is not None:
                lookup.cancel()
            self._gone(name)
            return

        self._async_look_up(zeroconf, service_type, name)

    @callback
    def _async_look_up(self, zeroconf: Zeroconf, service_type: str, name: str) -> None:
        """Get the details of a service, from the cache or by asking for them."""
        try:
            service = AsyncServiceInfo(service_type, name)
        except BadTypeInNameException as err:
            LOGGER.debug("Discovery skips a bad name in zeroconf: %s: %s", name, err)
            return

        if service.load_from_cache(zeroconf):
            self._async_process(service)
            return

        # One lookup per service at a time: the device answers them all.
        if name in self._lookups:
            return

        lookup = self._hass.async_create_background_task(
            self._async_request_and_process(zeroconf, service),
            name=f"spook discovery zeroconf lookup {name}",
        )
        self._lookups[name] = lookup
        lookup.add_done_callback(lambda _: self._async_lookup_done(name, lookup))

    @callback
    def _async_lookup_done(self, name: str, lookup: asyncio.Task[None]) -> None:
        """Forget a lookup once it is done, unless a newer one took its place."""
        if self._lookups.get(name) is lookup:
            del self._lookups[name]

    async def _async_request_and_process(
        self, zeroconf: Zeroconf, service: AsyncServiceInfo
    ) -> None:
        """Ask for the details of a service, then process them."""
        await service.async_request(zeroconf, _REQUEST_TIMEOUT)
        self._async_process(service)

    @callback
    def _async_process(self, service: AsyncServiceInfo) -> None:
        """Hear a service, once its details are in."""
        if (info := info_from_service(service)) is not None:
            self.async_hear(info)

    @callback
    def async_hear(self, info: ZeroconfServiceInfo) -> None:
        """Report an announcement to discovery, for every entry it matches."""
        for entry in self._catalog:
            if zeroconf_entry_matches(entry, info):
                self._found(entry, info)
