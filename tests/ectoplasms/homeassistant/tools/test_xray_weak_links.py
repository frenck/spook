"""Tests for Spook's X-ray tools about real links: the weakest, and the route."""

# pylint: disable=redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.config_entries import ConfigEntryState
from homeassistant.helpers import device_registry as dr
import pytest

from custom_components.spook.xray.model import DATA_XRAY
from custom_components.spook.xray.links import (
    DATA_XRAY_LINKS,
    async_get_links,
    async_setup_xray_links,
)
from tests.xray.links.test_link import (
    BEDROOM_SENSOR,
    HALLWAY_PLUG,
    KITCHEN_PLUG,
    STRANGER,
    House,
)
from tests.xray.links.xray_zigbee import Zigbee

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
    for entry in hass.config_entries.async_entries("zha"):
        entry.mock_state(hass, ConfigEntryState.NOT_LOADED)


async def test_the_weakest_link_and_what_hangs_behind(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test the weak route of the sleeping sensor, with its age and what is behind."""
    house = House(hass)

    result = await call(WEAK_LINKS, hass_admin_user)

    assert not result.error, result.data
    assert result.data["total"] == 1
    (link,) = result.data["links"]
    assert link["from"]["id"] == house.sensor
    assert link["to"]["name"] == "Hallway plug"
    assert (link["strength"], link["value"], link["unit"]) == ("weak", 40, "lqi")
    assert link["sleeps"] is True
    # Measured by the hallway plug, hearing the sensor: the way it sends.
    assert link["heard_by"] == "to"
    assert link["measured"]["exact"] is False
    assert [row["id"] for row in link["behind"]] == [house.sensor]
    assert link["behind_total"] == 1
    # How the sensor's last message arrived: weak too, and no route.
    assert [row["device"]["id"] for row in result.data["weak_signals"]] == [
        house.sensor
    ]
    assert result.data["networks"] == []
    assert result.data["networks_read"] == ["Zigbee"]


async def test_a_weak_router_carries_what_routes_over_it(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a weak router names everything whose route goes over it."""
    house = House(hass)
    zigbee = house.zigbee
    # The kitchen plug hears the hallway plug badly now.
    for row in zigbee.topology.neighbors[
        zigbee.devices["00:12:4b:00:00:00:00:0a"].ieee
    ]:
        if str(row.ieee) == "00:12:4b:00:00:00:00:0b":
            row.lqi = 30

    result = await call(WEAK_LINKS, hass_admin_user, limit=1)

    assert result.data["total"] == 2  # noqa: PLR2004
    (link,) = result.data["links"]
    assert link["from"]["id"] == house.hallway
    # The link's own device first, then by name.
    assert [row["id"] for row in link["behind"]] == [house.hallway, house.sensor]


async def test_a_loop_counts_each_device_once(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test two routers that each say the other is their way home.

    What hangs behind each weak link is counted once, and the count ends.
    """
    zigbee = Zigbee(hass)
    kitchen = zigbee.add(KITCHEN_PLUG, 0x1A1A, "router", "Kitchen plug")
    hallway = zigbee.add(HALLWAY_PLUG, 0x1B1B, "router", "Hallway plug")
    sensor = zigbee.add(BEDROOM_SENSOR, 0x5555, "end_device", "Bedroom sensor")
    zigbee.routes_home(KITCHEN_PLUG, 0x1B1B)
    zigbee.routes_home(HALLWAY_PLUG, 0x1A1A)
    zigbee.hears(KITCHEN_PLUG, HALLWAY_PLUG, 30)
    zigbee.hears(HALLWAY_PLUG, KITCHEN_PLUG, 30)
    zigbee.hears(
        HALLWAY_PLUG, BEDROOM_SENSOR, 150, kind="end_device", relationship="Child"
    )

    result = await call(WEAK_LINKS, hass_admin_user)

    assert result.data["total"] == 2  # noqa: PLR2004
    for link in result.data["links"]:
        behind = [row["id"] for row in link["behind"]]
        assert sorted(behind) == sorted([kitchen, hallway, sensor])
        assert link["behind_total"] == len(behind)


async def test_a_network_that_could_not_be_read(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a network that could not be read is said, not taken for strong."""
    Zigbee(hass, loaded=False)

    result = await call(WEAK_LINKS, hass_admin_user)

    assert result.data["links"] == []
    assert result.data["networks"] == [
        {
            "protocol": "zigbee",
            "integration": "zha",
            "title": "Zigbee",
            "problem": "Its integration is set up, but not loaded right now.",
        }
    ]


async def test_the_path_has_the_real_route(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test the path keeps the registry's chain, and adds the route over the air."""
    house = House(hass)

    result = await call(PATH, hass_admin_user, thing=house.sensor)

    assert not result.error, result.data
    assert [row["id"] for row in result.data["chain"]] == [house.sensor]
    assert [
        (hop["from"]["name"], hop["to"]["name"], hop["strength"])
        for hop in result.data["route"]
    ] == [
        ("Bedroom sensor", "Hallway plug", "weak"),
        ("Hallway plug", "Kitchen plug", "medium"),
        ("Kitchen plug", "Coordinator", "strong"),
    ]
    assert result.data["route_known"] is True
    assert [hop["heard_by"] for hop in result.data["route"]] == ["to", "to", "to"]


async def test_a_part_takes_the_route_of_its_device(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test one socket of a plug has the plug's route: it shares its radio."""
    house = House(hass)
    socket = (
        dr.async_get(hass)
        .async_get_or_create_child(
            config_entry_id=house.zigbee.entry.entry_id,
            identifiers={("zha", "hallway-socket-1")},
            name="Hallway socket",
            parent_device_id=house.hallway or "",
        )
        .id
    )

    result = await call(PATH, hass_admin_user, thing=socket)

    assert not result.error, result.data
    assert [hop["from"]["name"] for hop in result.data["route"]] == [
        "Hallway plug",
        "Kitchen plug",
    ]
    assert result.data["route_known"] is True


async def test_a_node_without_a_device_is_named_by_its_address(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a route over a node Home Assistant has no device for."""
    zigbee = Zigbee(hass)
    sensor = zigbee.add(BEDROOM_SENSOR, 0x5555, "end_device", "Bedroom sensor")
    zigbee.add(STRANGER, 0xEEEE, "router", None)
    zigbee.hears(STRANGER, BEDROOM_SENSOR, 10, kind="end_device", relationship="Child")

    result: Any = await call(PATH, hass_admin_user, thing=sensor)

    assert [hop["to"] for hop in result.data["route"]] == [
        {"node": STRANGER, "protocol": "zigbee"}
    ]
    assert result.data["route_known"] is False


async def test_the_weakest_links_when_spook_goes_while_reading(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test Spook going while the links are read: said not loaded, not half read."""
    House(hass)
    readers = async_get_links(hass)
    assert readers is not None
    read = readers.async_read

    async def read_then_go(protocol: str | None = None) -> Any:
        """Read, and have Spook unload meanwhile."""
        found = await read(protocol)
        hass.data.pop(DATA_XRAY_LINKS)
        return found

    monkeypatch.setattr(readers, "async_read", read_then_go)

    result = await call(WEAK_LINKS, hass_admin_user)

    assert result.error
    assert result.data["error"] == "Spook is not loaded right now."
