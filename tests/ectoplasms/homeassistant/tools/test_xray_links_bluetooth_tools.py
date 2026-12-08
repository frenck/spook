"""Tests for Spook's X-ray tools about real links, with Bluetooth.

Bluetooth is heard, not routed: only the scanner Home Assistant uses is a
route. Every other scanner that hears a device is never one, in either tool.
"""

# pylint: disable=redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING

import pytest

from custom_components.spook.xray.model import DATA_XRAY
from custom_components.spook.xray.links import async_setup_xray_links
from tests.xray.links.test_bluetooth import KITCHEN_PROXY, THERMOMETER, Home
from tests.xray.links.xray_bluetooth import Bluetooth

if TYPE_CHECKING:
    from collections.abc import AsyncIterator

    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from .conftest import CallTool

WEAK_LINKS = "spook__xray_weak_links"
PATH = "spook__xray_path"


@pytest.fixture
async def home(hass: HomeAssistant, enable_bluetooth: None) -> AsyncIterator[Home]:
    """Return the home, its links followed the way Spook does, all stopped after.

    The kitchen proxy is still the one Home Assistant uses for the
    thermometer, but hears it weakly now. The hallway hears it weakly too.
    """
    _ = enable_bluetooth
    bluetooth_home = Bluetooth(hass)
    home = await Home(bluetooth_home).build()
    bluetooth_home.hears(home.kitchen, THERMOMETER, -88)
    stop = await async_setup_xray_links(hass)
    yield home
    stop()
    if (xray := hass.data.get(DATA_XRAY)) is not None:
        xray.async_stop()
    bluetooth_home.stop()


async def test_only_the_scanner_used_is_a_weak_route(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser, home: Home
) -> None:
    """Test the weak link is the one Home Assistant uses, not every one that hears."""
    _ = hass

    result = await call(WEAK_LINKS, hass_admin_user, protocol="bluetooth")

    assert not result.error, result.data
    assert result.data["total"] == 1
    (link,) = result.data["links"]
    assert link["from"]["id"] == home.thermometer
    assert link["to"]["id"] == home.bluetooth.device_of(KITCHEN_PROXY)
    assert (link["strength"], link["value"], link["unit"]) == ("weak", -88, "dBm")
    assert link["known_from"] == "hearing"
    assert link["measured"]["exact"] is True
    assert [row["id"] for row in link["behind"]] == [home.thermometer]
    assert result.data["weak_signals"] == []
    assert result.data["networks"] == []
    assert len(result.data["networks_read"]) == 3  # noqa: PLR2004


async def test_an_offline_proxy_is_said(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser, home: Home
) -> None:
    """Test a proxy that is offline is said, not taken for strong."""
    _ = hass
    home.bluetooth.offline(KITCHEN_PROXY)

    result = await call(WEAK_LINKS, hass_admin_user, protocol="bluetooth")

    (network,) = result.data["networks"]
    assert network["integration"] == "bluetooth"
    assert network["problem"] == (
        "Its integration is loaded, but its radio cannot hear right now, like "
        "a Bluetooth proxy that is offline."
    )


async def test_the_path_is_the_scanner_used(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser, home: Home
) -> None:
    """Test the path goes one hop, to the scanner Home Assistant uses."""
    _ = hass

    result = await call(PATH, hass_admin_user, thing=home.thermometer)

    assert not result.error, result.data
    assert [(hop["from"]["id"], hop["to"]["id"]) for hop in result.data["route"]] == [
        (home.thermometer, home.bluetooth.device_of(KITCHEN_PROXY))
    ]
    assert result.data["route_known"] is True


async def test_a_twin_in_lower_case_has_the_path_too(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser, home: Home
) -> None:
    """Test a twin that has the address in lower case gets the same route.

    One address, one thing: whichever device the links are given to, the
    path of either finds them.
    """
    _ = hass
    twin = home.bluetooth.device(
        THERMOMETER, "Shelly", connection=THERMOMETER.lower(), integration="shelly"
    )

    for thing in (home.thermometer, twin):
        result = await call(PATH, hass_admin_user, thing=thing)

        assert not result.error, result.data
        assert [hop["to"]["id"] for hop in result.data["route"]] == [
            home.bluetooth.device_of(KITCHEN_PROXY)
        ], thing
