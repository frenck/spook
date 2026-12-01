"""Spook - Your homie. Discovery's ears for SSDP.

Home Assistant's SSDP discovery hears every device on the network, it only
starts flows for the integrations it has. It also lets anybody listen along,
with a public callback. This listener does, for the rules of the catalog,
and looks each announcement up the way Home Assistant's discovery does.

Home Assistant searches the network by itself every ten minutes, and hands
a new callback what it heard before. Nothing to refresh here.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final

from homeassistant.core import callback

from ...const import LOGGER
from ..matching import ssdp_entry_matches, ssdp_udn

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable

    from homeassistant.core import CALLBACK_TYPE, HomeAssistant
    from homeassistant.helpers.service_info.ssdp import SsdpServiceInfo

    from ..entries import CatalogEntry

# Home Assistant's own SSDP integration, which does the listening.
_SSDP: Final = "ssdp"


class SsdpListener:
    """Listen along with Home Assistant's SSDP discovery, and report the matches."""

    def __init__(
        self,
        hass: HomeAssistant,
        catalog: Iterable[CatalogEntry],
        found: Callable[[CatalogEntry, SsdpServiceInfo], None],
        gone: Callable[[str], None],
    ) -> None:
        """Set up the listener, without listening yet.

        `found` hears of every announcement that matches an entry, with the
        entry. `gone` hears the USN of every matched service of a device
        that said goodbye.
        """
        self._hass = hass
        self._catalog = tuple(entry for entry in catalog if entry.ssdp)
        self._found = found
        self._gone = gone
        self._unsubscribe: list[CALLBACK_TYPE] = []

        # The services that matched, by USN, with the UDN of their device. A
        # goodbye of any other device on the network is not discovery's
        # business.
        self._heard: dict[str, str] = {}

    async def async_start(self) -> None:
        """Start listening along."""
        if not self._catalog:
            return

        # Without it, Home Assistant listens for nobody, and neither does
        # Spook. Never a reason to start it: that is the person's choice.
        if _SSDP not in self._hass.config.components:
            LOGGER.debug("Discovery skips SSDP: Home Assistant does not listen for it")
            return

        # Imported here: it needs the SSDP integration's own requirements,
        # which are only there when that integration is.
        # pylint: disable-next=import-outside-toplevel
        from homeassistant.components import ssdp  # noqa: PLC0415

        # One callback that hears everything, matched here. The callback can
        # only filter on headers, and most rules are about fields of the
        # device's description. A goodbye says NT where an answer to a search
        # says ST, so even a rule on headers alone would miss it.
        self._unsubscribe.append(
            await ssdp.async_register_callback(self._hass, self.async_hear)
        )

    async def async_stop(self) -> None:
        """Stop listening along."""
        for unsubscribe in self._unsubscribe:
            unsubscribe()
        self._unsubscribe.clear()
        self._heard.clear()

    @callback
    def async_hear(self, info: SsdpServiceInfo, change: Any) -> None:
        """Report an announcement to discovery, for every entry it matches.

        `change` is Home Assistant's `SsdpChange`, read by name: importing it
        here would need the SSDP integration's requirements.
        """
        # A device without an ID of its own cannot get a card that sticks
        # when it is ignored. Home Assistant would not know it again either.
        if (udn := ssdp_udn(info)) is None:
            return

        # A goodbye is for the whole device. Home Assistant forgets all of it
        # at the first one, and passes on none of the goodbyes of its other
        # services after that.
        if getattr(change, "name", None) == "BYEBYE":
            for usn in [usn for usn, of in self._heard.items() if of == udn]:
                del self._heard[usn]
                self._gone(usn)
            return

        for entry in self._catalog:
            if ssdp_entry_matches(entry, info):
                self._heard[info.ssdp_usn] = udn
                self._found(entry, info)
