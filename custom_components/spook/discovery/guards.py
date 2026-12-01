"""Spook - Your homie. When discovery stays quiet about a device.

A suggestion to install something is only worth showing when nothing else
has the device covered. Home Assistant's own card is always the better
answer, and so is an integration that is installed already, once Home
Assistant's discovery knows about it.
"""

from __future__ import annotations

from contextlib import suppress
from typing import TYPE_CHECKING, Any

from homeassistant.helpers import device_registry as dr
from homeassistant.loader import (
    async_get_custom_components,
    async_get_dhcp,
    async_get_zeroconf,
)

from .listeners.dhcp import running_matchers as dhcp_running_matchers
from .matching import dhcp_claimed_by, zeroconf_claimed_by
from .schema import PROTOCOL_DHCP, PROTOCOL_ZEROCONF

if TYPE_CHECKING:
    from collections.abc import Iterable, Mapping

    from homeassistant.core import HomeAssistant

    from . import DiscoveredDevice

# What a moved or renamed internal of zeroconf raises when touched.
_MOVED = (ImportError, AttributeError, KeyError, TypeError)


async def async_reason_to_stay_quiet(
    hass: HomeAssistant, device: DiscoveredDevice
) -> str | None:
    """Return why the device is not Spook's to suggest, None when it is.

    The reason is for the debug log, nobody else reads it.
    """
    domain = device.domain

    # Ignored and disabled ones too: somebody already decided about it.
    if hass.config_entries.async_entries(
        domain, include_ignore=True, include_disabled=True
    ):
        return f"{domain} has a config entry already"

    if claimed_by := await _async_claimed_by(hass, device):
        return f"the device is claimed by {claimed_by}"

    # Installed, and known to the loader: through the Marketplace at once,
    # copied in by hand once Home Assistant scans for it again. Home
    # Assistant's own discovery only learns about it at the next restart.
    # Until then the card stays Spook's, for the devices the integration
    # asks for itself. Only those: Spook never discovers more for an
    # integration than it does on its own.
    if domain in await async_get_custom_components(
        hass
    ) and not await _async_asks_for_it(hass, device):
        return f"{domain} is installed already"

    return None


async def _async_claimed_by(
    hass: HomeAssistant, device: DiscoveredDevice
) -> str | None:
    """Return the integration Home Assistant's own discovery gives the device to."""
    if device.protocol == PROTOCOL_ZEROCONF:
        return zeroconf_claimed_by(
            await _async_running_zeroconf_matchers(hass), device.service_info
        )

    if device.protocol == PROTOCOL_DHCP:
        matchers = dhcp_running_matchers(hass)
        if matchers is None:
            matchers = await async_get_dhcp(hass)
        return dhcp_claimed_by(matchers, device.service_info) or (
            _dhcp_registered_to(hass, matchers, device.service_info.macaddress)
        )

    return None


async def _async_asks_for_it(hass: HomeAssistant, device: DiscoveredDevice) -> bool:
    """Return whether the device's integration asks for it in its own matchers.

    Of the integration as the loader has it now, installed or not yet known
    to Home Assistant's discovery.
    """
    domain = device.domain

    if device.protocol == PROTOCOL_ZEROCONF:
        matchers = {
            service_type: [m for m in found if m.get("domain") == domain]
            for service_type, found in (await async_get_zeroconf(hass)).items()
        }
        return zeroconf_claimed_by(matchers, device.service_info) is not None

    if device.protocol == PROTOCOL_DHCP:
        matchers = [m for m in await async_get_dhcp(hass) if m["domain"] == domain]
        return dhcp_claimed_by(matchers, device.service_info) is not None

    return False


async def _async_running_zeroconf_matchers(hass: HomeAssistant) -> Mapping[str, Any]:
    """Return the matchers Home Assistant's zeroconf discovery runs with.

    Built once, when it started: an integration installed after that is not
    in it until the next restart. Without it to look at, the loader's table
    stands in, the one it would start with now.
    """
    with suppress(*_MOVED):
        # Imported here: a moved internal is the loader's table, not a Spook
        # that fails to load.
        # pylint: disable-next=import-outside-toplevel
        from homeassistant.components.zeroconf.const import (  # noqa: PLC0415
            DATA_DISCOVERY,
        )

        if (running := hass.data.get(DATA_DISCOVERY)) is not None:
            return dict(running.zeroconf_types)

    return await async_get_zeroconf(hass)


def _dhcp_registered_to(
    hass: HomeAssistant, matchers: Iterable[Mapping[str, Any]], macaddress: str
) -> str | None:
    """Return the integration that follows the device by its MAC address, if any.

    The integrations that ask Home Assistant's DHCP discovery for devices
    they have already: one of those has this one, and hears of its new
    address. Not Spook's to suggest.
    """
    following = {
        str(matcher["domain"])
        for matcher in matchers
        if matcher.get("registered_devices")
    }
    if not following:
        return None

    # One device per config entry: every integration that has the device
    # has its own entry for it, the way Home Assistant's DHCP discovery
    # looks them up too.
    for device in dr.async_get(hass).async_get_devices(
        connections={(dr.CONNECTION_NETWORK_MAC, dr.format_mac(macaddress))}
    ):
        entry = hass.config_entries.async_get_entry(device.config_entry_id)
        if entry is not None and entry.domain in following:
            return entry.domain

    return None
