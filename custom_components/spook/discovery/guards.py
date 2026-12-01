"""Spook - Your homie. When discovery stays quiet about a device.

A suggestion to install something is only worth showing when nothing else
has the device covered. Home Assistant's own card is always the better
answer, and so is an integration that is installed already.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.loader import async_get_custom_components, async_get_zeroconf

from .matching import zeroconf_claimed_by
from .schema import PROTOCOL_ZEROCONF

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

    from . import DiscoveredDevice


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

    # Installed, and known to the loader: through the Marketplace at once,
    # copied in by hand once Home Assistant scans for it again. Home
    # Assistant's own discovery takes it from here after a restart.
    if domain in await async_get_custom_components(hass):
        return f"{domain} is installed already"

    if claimed_by := await _async_claimed_by(hass, device):
        return f"the device is claimed by {claimed_by}"

    return None


async def _async_claimed_by(
    hass: HomeAssistant, device: DiscoveredDevice
) -> str | None:
    """Return the integration that already claims the device, if any does.

    Home Assistant's own matchers, built-in and installed integrations
    alike, asked the way its discovery asks them.
    """
    if device.protocol == PROTOCOL_ZEROCONF:
        return zeroconf_claimed_by(await async_get_zeroconf(hass), device.service_info)

    return None
