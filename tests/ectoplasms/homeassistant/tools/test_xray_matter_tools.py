"""Tests for Spook's X-ray tools about real links, on a Thread network of Matter."""

# pylint: disable=redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.config_entries import ConfigEntryState
from homeassistant.helpers import device_registry as dr
import pytest

from custom_components.spook.xray.model import DATA_XRAY
from custom_components.spook.xray.links import async_setup_xray_links
from tests.xray.links.test_matter import (
    BEDROOM_SENSOR,
    BORDER_ROUTER,
    DESK_LAMP,
    HALLWAY_PLUG,
    House,
)

if TYPE_CHECKING:
    from collections.abc import AsyncIterator

    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from .conftest import CallTool

WEAK_LINKS = "spook__xray_weak_links"
PATH = "spook__xray_path"


@pytest.fixture(autouse=True)
async def links(hass: HomeAssistant) -> AsyncIterator[None]:
    """Follow the links the way Spook does, and stop it all after."""
    stop = await async_setup_xray_links(hass)
    yield
    stop()
    if (xray := hass.data.get(DATA_XRAY)) is not None:
        xray.async_stop()
    for entry in hass.config_entries.async_entries("matter"):
        entry.mock_state(hass, ConfigEntryState.NOT_LOADED)


async def test_the_weakest_thread_link_and_wifi_signal(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test the sleeping sensor's weak route, and the lamp's weak Wi-Fi."""
    house = House(hass)
    matter = house.matter
    matter.hears(HALLWAY_PLUG, BEDROOM_SENSOR, 1)
    matter.joins_wifi(DESK_LAMP, "aa:bb:cc:dd:ee:ff", -90, "weak")
    await matter.async_load()

    result = await call(WEAK_LINKS, hass_admin_user)

    assert not result.error, result.data
    (link,) = result.data["links"]
    assert link["from"]["id"] == house.sensor
    assert link["to"]["name"] == "Hallway plug"
    assert (link["strength"], link["value"], link["unit"]) == ("weak", 1, "lqi")
    assert link["known_from"] == "child"
    assert link["sleeps"] is True
    (signal,) = result.data["weak_signals"]
    assert signal["device"]["id"] == house.lamp
    assert (signal["protocol"], signal["value"], signal["unit"]) == ("wifi", -90, "dBm")
    assert result.data["networks_read"] == ["Matter"]

    wifi = await call(WEAK_LINKS, hass_admin_user, protocol="wifi")
    assert wifi.data["links"] == []
    assert len(wifi.data["weak_signals"]) == 1


async def test_a_server_too_old_is_said(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a server without the topology is said, not taken for strong."""
    house = House(hass, schema_version=12)
    await house.matter.async_load()

    result = await call(WEAK_LINKS, hass_admin_user)

    assert result.data["links"] == []
    assert [network["problem"] for network in result.data["networks"]] == [
        (
            "Its integration is loaded, but its server is too old to know its "
            "links. Updating the server will help."
        )
    ]


async def test_the_path_to_a_border_router(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test the path of a light that hears the border router, by its address."""
    house = House(hass)
    await house.matter.async_load()

    result = await call(PATH, hass_admin_user, thing=house.kitchen)

    assert not result.error, result.data
    assert [
        (hop["from"]["name"], hop["to"], hop["strength"], hop["known_from"])
        for hop in result.data["route"]
    ] == [
        (
            "Kitchen light",
            {
                "node": BORDER_ROUTER,
                "name": "core-silabs-multiprotocol",
                "protocol": "thread",
            },
            "strong",
            "hearing",
        )
    ]
    assert result.data["route_known"] is True


async def test_the_path_of_a_sensor_nobody_says_all_of(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test the path stops where the server stops saying: at the hallway plug."""
    house = House(hass)
    await house.matter.async_load()

    result = await call(PATH, hass_admin_user, thing=house.sensor)

    assert [
        (hop["from"]["name"], hop["to"]["name"]) for hop in result.data["route"]
    ] == [("Bedroom sensor", "Hallway plug")]
    assert result.data["route_known"] is False


async def test_a_part_of_a_node_takes_its_route(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a child device of a node, like one endpoint of it, goes the node's way.

    Home Assistant's Matter registers an endpoint of a node as a child
    device of the node's own (`components/matter/adapter.py`).
    """
    house = House(hass)
    await house.matter.async_load()
    socket = dr.async_get(hass).async_get_or_create_child(
        config_entry_id=house.matter.entry.entry_id,
        identifiers={("matter", "kitchen light, second socket")},
        parent_device_id=house.kitchen or "",
        name="Kitchen light, second socket",
    )

    result = await call(PATH, hass_admin_user, thing=socket.id)

    assert not result.error, result.data
    assert [hop["from"]["name"] for hop in result.data["route"]] == ["Kitchen light"]
    assert result.data["route_known"] is True
