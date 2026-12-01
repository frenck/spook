"""Spook - Your homie. When discovery stays quiet about a device.

A suggestion to install something is only worth showing when nothing else
has the device covered. Home Assistant's own card is always the better
answer, and so is an integration that is installed already, once Home
Assistant's discovery knows about it.
"""

from __future__ import annotations

from contextlib import suppress
from typing import TYPE_CHECKING, Any

from homeassistant.loader import async_get_custom_components, async_get_zeroconf

from .matching import zeroconf_claimed_by
from .schema import PROTOCOL_ZEROCONF

if TYPE_CHECKING:
    from collections.abc import Mapping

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

    if claimed_by := _claimed_by(await _async_running_matchers(hass), device):
        return f"the device is claimed by {claimed_by}"

    # Installed, and known to the loader: through the Marketplace at once,
    # copied in by hand once Home Assistant scans for it again. Home
    # Assistant's own discovery only learns about it at the next restart.
    # Until then the card stays Spook's, for the devices the integration
    # asks for itself. Only those: Spook never discovers more for an
    # integration than it does on its own.
    if domain in await async_get_custom_components(hass):
        matchers = await async_get_zeroconf(hass)
        if _claimed_by(matchers, device, only=domain) is None:
            return f"{domain} is installed already"

    return None


async def _async_running_matchers(hass: HomeAssistant) -> Mapping[str, Any]:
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


def _claimed_by(
    matchers: Mapping[str, Any],
    device: DiscoveredDevice,
    *,
    only: str | None = None,
) -> str | None:
    """Return the integration whose matchers claim the device, if any does.

    Home Assistant's own matchers, built-in and installed integrations
    alike, asked the way its discovery asks them. With `only`, the matchers
    of that one integration.
    """
    if device.protocol != PROTOCOL_ZEROCONF:
        return None

    if only is not None:
        matchers = {
            service_type: [m for m in found if m.get("domain") == only]
            for service_type, found in matchers.items()
        }

    return zeroconf_claimed_by(matchers, device.service_info)
