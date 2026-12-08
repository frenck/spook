"""Tests for X-ray's Zigbee links, read from Home Assistant's own ZHA.

The stand-in in `tests/xray/links/xray_zigbee.py` covers the reader in depth. This
one checks the boundary itself: ZHA set up for real, over a made-up radio,
and the reader finding what it needs where ZHA keeps it.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from custom_components.spook.xray.links import XrayLinks
from custom_components.spook.xray.links.link import (
    KNOWN_CHILD,
    KNOWN_HEARING,
    KNOWN_ROUTE_TABLE,
    MEDIUM,
    route_known,
    route_of,
)

from .conftest import COORDINATOR, LAMP, SENSOR, STRANGER, device_id

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable

    from pytest_homeassistant.common import MockConfigEntry

    from homeassistant.core import HomeAssistant


async def test_the_route_on_home_assistants_own_zha(
    hass: HomeAssistant, make_zha: Callable[[], Awaitable[MockConfigEntry]]
) -> None:
    """Test the sensor's route over the lamp, read from a ZHA that is set up.

    The lamp's last scan says the sensor is its child, and that it routes
    to the coordinator. It also hears a router that never joined.
    """
    entry = await make_zha()
    sensor = device_id(hass, SENSOR)
    lamp = device_id(hass, LAMP)
    coordinator = device_id(hass, COORDINATOR)

    readers = XrayLinks(hass)
    readers.async_start()
    found = await readers.async_read()
    readers.async_stop()

    assert [(source.entry_id, source.problem) for source in found.sources] == [
        (entry.entry_id, None)
    ]
    route = route_of(found.links, [sensor])
    assert [(link.from_device, link.to_device, link.known_from) for link in route] == [
        (sensor, lamp, KNOWN_CHILD),
        (lamp, coordinator, KNOWN_ROUTE_TABLE),
    ]
    assert route_known(route)

    (stranger,) = (link for link in found.links if link.from_node == str(STRANGER))
    assert (stranger.from_device, stranger.to_device) == (None, lamp)
    assert (stranger.uses, stranger.known_from) == (False, KNOWN_HEARING)

    signals = {signal.device: signal.strength for signal in found.signals}
    assert signals[sensor] == MEDIUM
