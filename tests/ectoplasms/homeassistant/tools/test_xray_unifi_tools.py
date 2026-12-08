"""Tests for Spook's X-ray tools on a UniFi site: which port, which access point."""

# pylint: disable=redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.config_entries import ConfigEntryState
import pytest

from custom_components.spook.xray.model import DATA_XRAY
from custom_components.spook.xray.links import async_setup_xray_links
from tests.xray.links.xray_unifi import PRINTER, SWITCH, Unifi

if TYPE_CHECKING:
    from collections.abc import AsyncIterator

    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from .conftest import CallTool

PATH = "spook__xray_path"


@pytest.fixture(autouse=True)
async def links(hass: HomeAssistant) -> AsyncIterator[None]:
    """Follow the links the way Spook does, and stop it all after."""
    stop = await async_setup_xray_links(hass)
    yield
    stop()
    if (xray := hass.data.get(DATA_XRAY)) is not None:
        xray.async_stop()
    for entry in hass.config_entries.async_entries("unifi"):
        entry.mock_state(hass, ConfigEntryState.NOT_LOADED)


async def test_the_path_says_the_switch_port(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test the printer's way says the port of the switch it is plugged in.

    It ends at the router, never at Home Assistant: the route is not known
    to reach it, and that is how such a network is.
    """
    unifi = Unifi(hass)

    path = await call(PATH, hass_admin_user, thing=unifi.devices[PRINTER])

    assert not path.error, path.data
    first = path.data["route"][0]
    assert (first["protocol"], first["to"]["id"], first["port"]) == (
        "wired",
        unifi.devices[SWITCH],
        7,
    )
    assert path.data["route_known"] is False
