"""Spook - Your homie. Discovery's ears for DHCP.

Home Assistant's DHCP discovery sees every device that asks the network for
an address, and only looks for the integrations it has. This listener hears
the same requests, and looks for the devices of the catalog.

Home Assistant has no public way to follow those requests: the callback its
DHCP discovery calls for every new or changed address is marked internal.
Spook uses it anyway, and it is touched in this module and nowhere else.
Every touch is fenced. When it moves, Spook falls back to what Home
Assistant offers in public: the list of what DHCP discovery saw so far, read
when Spook starts and again on a timer. Slower, never broken.

The timer runs while the callback works too. It costs a read of a list, and
it catches what the callback could not hand over.
"""

from __future__ import annotations

from contextlib import suppress
from datetime import timedelta
from itertools import chain
from typing import TYPE_CHECKING, Any, Final

from homeassistant.const import EVENT_COMPONENT_LOADED
from homeassistant.core import callback
from homeassistant.helpers.event import async_track_time_interval
from homeassistant.helpers.service_info.dhcp import DhcpServiceInfo

from ...const import LOGGER
from ..matching import dhcp_entry_matches

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable, Mapping
    from datetime import datetime

    from homeassistant.core import CALLBACK_TYPE, Event, HomeAssistant
    from homeassistant.setup import EventComponentLoaded

    from ..entries import CatalogEntry

# How often to read what Home Assistant's DHCP discovery saw. The same pace
# as Home Assistant's own scan for new devices over SSDP.
SNAPSHOT_INTERVAL: Final = timedelta(minutes=10)

# No address and no name: no request ever says that, so the next one is news.
_NOTHING_HEARD: Final = ("", "")

# What a moved or renamed internal of DHCP raises when touched.
_MOVED = (ImportError, AttributeError, KeyError, TypeError)


class DhcpListener:
    """Hear DHCP requests through Home Assistant's DHCP discovery, report matches."""

    def __init__(
        self,
        hass: HomeAssistant,
        catalog: Iterable[CatalogEntry],
        found: Callable[[CatalogEntry, DhcpServiceInfo], None],
        gone: Callable[[str, str], None],
    ) -> None:
        """Set up the listener, without listening yet.

        `found` hears of every request that matches an entry, with the entry.
        There is no goodbye in DHCP: a device that leaves just stops asking.
        The closest thing is a device that asks again with a name a rule no
        longer takes. `gone` hears the MAC address of that one, with the
        domain of each entry it stopped matching.
        """
        self._hass = hass
        self._catalog = tuple(entry for entry in catalog if entry.dhcp)
        self._found = found
        self._gone = gone
        self._unsubscribe: list[CALLBACK_TYPE] = []

        # Waiting for Home Assistant to set up its DHCP discovery, when it
        # had none yet as the listener started.
        self._unsubscribe_loaded: CALLBACK_TYPE | None = None

        # What each matching device said last, by MAC address, and the
        # domains of the entries it matched. The timer reads the whole list
        # again and again: only news is passed on.
        self._heard: dict[str, tuple[tuple[str, str], frozenset[str]]] = {}

    async def async_start(self) -> None:
        """Start listening, and look at what DHCP discovery saw before that."""
        if not self._catalog:
            return

        if "dhcp" not in self._hass.config.components:
            LOGGER.debug("Discovery waits for Home Assistant to set up DHCP discovery")
            self._unsubscribe_loaded = self._hass.bus.async_listen(
                EVENT_COMPONENT_LOADED,
                self._async_dhcp_loaded,
                event_filter=_is_dhcp,
            )
            return

        self._async_listen()

    async def async_stop(self) -> None:
        """Stop listening."""
        if self._unsubscribe_loaded is not None:
            self._unsubscribe_loaded()
            self._unsubscribe_loaded = None

        for unsubscribe in self._unsubscribe:
            unsubscribe()
        self._unsubscribe.clear()
        self._heard.clear()

    @callback
    def _async_dhcp_loaded(self, _event: Event[EventComponentLoaded]) -> None:
        """Start listening, now that Home Assistant has DHCP discovery."""
        if self._unsubscribe_loaded is None:
            return

        self._unsubscribe_loaded()
        self._unsubscribe_loaded = None
        self._async_listen()

    @callback
    def _async_listen(self) -> None:
        """Follow DHCP discovery, and look at what it saw before that."""
        self._unsubscribe.append(
            async_track_time_interval(
                self._hass,
                self._async_read_snapshot,
                SNAPSHOT_INTERVAL,
                name="spook discovery dhcp snapshot",
                cancel_on_shutdown=True,
            )
        )
        self._async_subscribe()
        self._async_read_snapshot()

    @callback
    def async_look_again(self, macaddress: str) -> None:
        """Look at a device once more, like when it asked for an address just now.

        Still knowing the entries it matched: a new name it took meanwhile,
        unheard, takes it away from the ones that no longer match it.
        """
        if (previous := self._heard.get(macaddress)) is not None:
            self._heard[macaddress] = (_NOTHING_HEARD, previous[1])

        for info in self._snapshot():
            if info.macaddress == macaddress:
                self._async_hear(info)

    @callback
    def async_hear(self, info: DhcpServiceInfo) -> None:
        """Report a request to discovery, for every entry it matches, once.

        Once until the device asks with another address or another name.
        """
        matches = [entry for entry in self._catalog if dhcp_entry_matches(entry, info)]
        domains = frozenset(entry.domain for entry in matches)
        heard = ((info.ip, info.hostname), domains)

        previous = self._heard.get(info.macaddress)
        if previous == heard:
            return

        # It matched before, by its name: for those entries, what it was, it
        # is no longer.
        if previous is not None:
            for domain in sorted(previous[1] - domains):
                self._gone(info.macaddress, domain)

        if not matches:
            self._heard.pop(info.macaddress, None)
            return

        for entry in matches:
            self._found(entry, info)

        # Only once it got through: a request that did not is news again
        # the next time the timer reads the list.
        self._heard[info.macaddress] = heard

    @callback
    def _async_hear(self, info: DhcpServiceInfo) -> None:
        """Hear a request, while listening."""
        if self._unsubscribe:
            self.async_hear(info)

    @callback
    def _async_subscribe(self) -> None:
        """Follow requests as Home Assistant's DHCP discovery processes them."""
        try:
            # Imported here, not at the top: a moved internal is the timer,
            # not a Spook that fails to load.
            # pylint: disable-next=import-outside-toplevel
            from homeassistant.components.dhcp.helpers import (  # noqa: PLC0415
                async_register_dhcp_callback_internal,
            )

            unsubscribe = async_register_dhcp_callback_internal(
                self._hass, self._async_address_changed
            )
        except _MOVED as err:
            LOGGER.debug(
                "Home Assistant's DHCP discovery changed, discovery reads what it "
                "saw every %s instead: %r",
                SNAPSHOT_INTERVAL,
                err,
            )
            return

        self._unsubscribe.append(unsubscribe)

    @callback
    def _async_address_changed(self, address_data: Mapping[str, Any]) -> None:
        """Hear a request, as Home Assistant's DHCP discovery hands it over.

        Called from inside Home Assistant's DHCP discovery, for every device
        on the network, before it puts up its own cards. Whatever goes wrong
        here stays here, or the device would miss those. The timer picks up
        what this one dropped.
        """
        try:
            for macaddress, data in address_data.items():
                self._async_hear(
                    DhcpServiceInfo(
                        ip=data["ip"],
                        hostname=data["hostname"].lower(),
                        macaddress=macaddress,
                    )
                )
        # pylint: disable-next=broad-exception-caught
        except Exception:  # noqa: BLE001
            LOGGER.exception("Discovery could not handle what DHCP discovery heard")

    @callback
    def _async_read_snapshot(self, _now: datetime | None = None) -> None:
        """Look at everything Home Assistant's DHCP discovery saw so far."""
        for info in self._snapshot():
            self._async_hear(info)

    def _snapshot(self) -> list[DhcpServiceInfo]:
        """Return what Home Assistant's DHCP discovery saw, as it hands it out.

        Public, but in a package that needs its requirements installed to
        import. Without them, nothing.
        """
        try:
            # pylint: disable-next=import-outside-toplevel
            from homeassistant.components.dhcp import (  # noqa: PLC0415
                async_discovered_service_info,
            )

            return async_discovered_service_info(self._hass)
        except _MOVED as err:
            LOGGER.debug("Discovery cannot read what DHCP saw: %r", err)
            return []


@callback
def _is_dhcp(event_data: EventComponentLoaded) -> bool:
    """Return whether the integration just set up is Home Assistant's DHCP discovery."""
    return event_data["component"] == "dhcp"


def running_matchers(hass: HomeAssistant) -> list[Mapping[str, Any]] | None:
    """Return the matchers Home Assistant's DHCP discovery runs with.

    Built once, when it started: an integration installed after that is not
    in it until the next restart. None when Spook cannot tell, for the
    guards to fall back to the loader's list.
    """
    with suppress(*_MOVED):
        # pylint: disable-next=import-outside-toplevel
        from homeassistant.components.dhcp.models import DATA_DHCP  # noqa: PLC0415

        if (data := hass.data.get(DATA_DHCP)) is None:
            return None

        indexed = data.integration_matchers
        return [
            *chain.from_iterable(indexed.oui_matchers.values()),
            *chain.from_iterable(indexed.no_oui_matchers.values()),
            *(
                {"domain": domain, "registered_devices": True}
                for domain in indexed.registered_devices_domains
            ),
        ]

    return None
