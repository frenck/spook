"""Tests for Spook's X-ray tool about how the devices connect."""

# pylint: disable=redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from homeassistant.config_entries import ConfigEntryState
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    floor_registry as fr,
)
import pytest

from custom_components.spook.ectoplasms.homeassistant.tools.xray_connections import (
    _crossing as connections_crossing,
    _data as connections_data,
    _end as connections_end,
    _no_bluetooth_devices as connections_no_bluetooth,
)
from custom_components.spook.xray.model import DATA_XRAY, async_get_xray
from custom_components.spook.xray.connections import answer, async_read_connections
from custom_components.spook.xray.links import async_setup_xray_links
from tests.xray.links.test_link import House
from tests.xray.links.xray_bluetooth import Bluetooth

if TYPE_CHECKING:
    from collections.abc import AsyncIterator

    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from .conftest import CallTool

CONNECTIONS = "spook__xray_connections"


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


def placed_house(hass: HomeAssistant) -> House:
    """Return the small Zigbee house, with its rooms on two floors.

    The coordinator and the kitchen plug downstairs in the kitchen, the
    hallway plug and the sleeping sensor upstairs.
    """
    house = House(hass)
    # Top down, the way people order their floors.
    floors = fr.async_get(hass)
    first = floors.async_create("First floor", level=1).floor_id
    ground = floors.async_create("Ground floor", level=0).floor_id
    areas = ar.async_get(hass)
    kitchen = areas.async_create("Kitchen", floor_id=ground).id
    hallway = areas.async_create("Hallway", floor_id=first).id
    bedroom = areas.async_create("Bedroom", floor_id=first).id
    devices = dr.async_get(hass)
    for device_id, area_id in (
        (house.coordinator, kitchen),
        (house.kitchen, kitchen),
        (house.hallway, hallway),
        (house.sensor, bedroom),
    ):
        devices.async_update_device(device_id, area_id=area_id)
    return house


async def test_the_whole_home_draws_every_hop(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test the whole home: every hop, the backbone said apart."""
    house = placed_house(hass)

    result = await call(CONNECTIONS, hass_admin_user)

    assert not result.error, result.data
    (zigbee,) = result.data["networks"]
    assert zigbee["protocol"] == "zigbee"
    assert zigbee["routes"] is True
    # The sensor's own hop is no backbone: nothing passes over it.
    assert {
        line["from"]["id"]: (line["backbone"], line["known_from"], line["status"])
        for line in result.data["lines"]
    } == {
        house.kitchen: (True, "route_table", None),
        house.hallway: (True, "route_table", None),
        house.sensor: (False, "child", None),
    }
    busiest = result.data["busiest"]
    assert busiest["from"]["id"] == house.kitchen
    assert busiest["to"]["name"] == "Coordinator"
    assert busiest["behind_total"] == 3  # noqa: PLR2004
    # The weak hop of the sensor, with how old it is.
    (weak,) = result.data["weak"]
    assert weak["device"]["id"] == house.sensor
    assert (weak["kind"], weak["strength"], weak["to"]) == (
        "link",
        "weak",
        "Hallway plug",
    )
    assert weak["measured"]["exact"] is False
    assert "leaves" not in result.data


async def test_one_room_brings_the_far_ends_along(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a room by its name: every hop that touches it, and where it leads."""
    house = placed_house(hass)

    result = await call(CONNECTIONS, hass_admin_user, area="Hallway")

    assert not result.error, result.data
    devices = {device["id"]: device for device in result.data["devices"]}
    assert devices[house.hallway]["here"] is True
    assert devices[house.hallway]["passes_on"] is True
    # The kitchen plug and the sensor are where the hallway's hops end.
    assert devices[house.kitchen]["here"] is False
    assert devices[house.kitchen]["area"] == "Kitchen"
    assert devices[house.sensor]["here"] is False
    # Here first.
    assert result.data["devices"][0]["id"] == house.hallway
    assert result.data["lines_total"] == 2  # noqa: PLR2004
    # Most leaned on first: the hallway's own way home carries the sensor too.
    first = result.data["lines"][0]
    assert (first["from"]["id"], first["to"]["id"]) == (house.hallway, house.kitchen)
    assert [row["id"] for row in first["behind"]] == [house.hallway, house.sensor]


async def test_one_floor_says_where_its_lines_leave(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a floor: a line that leaves it ends elsewhere, counted in `leaves`."""
    house = placed_house(hass)

    result = await call(CONNECTIONS, hass_admin_user, floor="First floor")

    assert not result.error, result.data
    leaving = [line for line in result.data["lines"] if line["to"].get("elsewhere")]
    assert [(line["from"]["id"], line["to"]) for line in leaving] == [
        (house.hallway, {"elsewhere": "below"})
    ]
    # Nothing downstairs goes home over this floor: the line only leads there.
    below = result.data["leaves"]["below"]
    assert below["places"] == ["Ground floor"]
    assert (below["devices"], below["through"]) == (0, [])
    assert result.data["leaves"]["above"] is None

    # Downstairs, both upstairs devices come in through the kitchen plug.
    result = await call(CONNECTIONS, hass_admin_user, floor="Ground floor")

    above = result.data["leaves"]["above"]
    assert above["places"] == ["First floor"]
    assert above["devices"] == 2  # noqa: PLR2004
    assert [(entry["id"], entry["count"]) for entry in above["through"]] == [
        (house.kitchen, 2)
    ]


async def test_limit_counts_the_rest(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test `limit` cuts each list, and the totals count all of it."""
    placed_house(hass)

    result = await call(CONNECTIONS, hass_admin_user, limit=1)

    assert len(result.data["devices"]) == 1
    assert result.data["devices_total"] == 4  # noqa: PLR2004
    assert len(result.data["lines"]) == 1
    assert result.data["lines_total"] == 3  # noqa: PLR2004


@pytest.mark.parametrize(
    ("asked", "says"),
    [
        ({"area": "Kitchen", "floor": "Ground floor"}, "not both"),
        ({"area": "Attic"}, "Attic"),
        ({"floor": "Basement"}, "Basement"),
    ],
)
async def test_what_cannot_be_answered_says_why(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    asked: dict[str, str],
    says: str,
) -> None:
    """Test both a floor and a room, or one that is not there, is said in words."""
    placed_house(hass)

    result = await call(CONNECTIONS, hass_admin_user, **asked)

    assert result.error
    assert says in result.data["error"]


async def test_names_the_devices_that_only_listen(hass: HomeAssistant) -> None:
    """Test a device that only listens is named, not only counted.

    Like an RTS blind: no signal is how it works, which an agent can only
    tell apart from a device nothing was read of when it knows which one.
    """
    house = placed_house(hass)
    connections = await async_read_connections(hass)
    assert connections is not None
    model, reading = connections
    found = {**answer(reading), "listen_only": [house.sensor]}

    data = connections_data(model, found, 10)

    assert data["listen_only_total"] == 1
    assert [row["id"] for row in data["listen_only"]] == [house.sensor]


async def test_says_a_box_measured_a_weak_way(hass: HomeAssistant) -> None:
    """Test a weak way a box measured says so: no last message, the box's word.

    An Overkiz box says how the signal between it and a device is, which is
    not how well a last message arrived.
    """
    placed_house(hass)
    connections = await async_read_connections(hass)
    assert connections is not None
    model, reading = connections
    found = answer(reading)
    found["weak"] = [{**found["weak"][0], "kind": "signal", "box": True}]

    data = connections_data(model, found, 10)

    assert data["weak"][0]["box"] is True


async def test_a_loose_area_is_named_as_an_area(hass: HomeAssistant) -> None:
    """Test a loose crossing names its area, also when a floor has its ID.

    Floors and areas are two registries: a floor Garden and an area Garden
    on no floor are both `garden`.
    """
    floor = fr.async_get(hass).async_create("Garden").floor_id
    area = ar.async_get(hass).async_create("Garden").id
    fr.async_get(hass).async_update(floor, name="Outside")
    assert floor == area
    model = await async_get_xray(hass).async_index()
    crossing = {"places": [area], "no_room": False, "devices": 1, "through": []}

    assert connections_crossing(model, crossing, "loose")["places"] == ["Garden"]
    assert connections_crossing(model, crossing, "below")["places"] == ["Outside"]


async def test_two_nodes_of_one_name_stay_two(hass: HomeAssistant) -> None:
    """Test a line's end without a device goes by its address, its name beside.

    Two Thread border routers can both be called Home Assistant: the way
    `spook__xray_weak_links` says a node, by its address in the network.
    """
    model = await async_get_xray(hass).async_index()
    nodes = {
        key: {"key": key, "protocol": "thread", "name": "Home Assistant", "home": True}
        for key in ('["otbr","0a1b"]', '["otbr","0c2d"]')
    }

    ends = [
        connections_end(model, {"kind": "node", "key": key}, nodes) for key in nodes
    ]

    assert ends == [
        {"node": "0a1b", "name": "Home Assistant", "protocol": "thread", "home": True},
        {"node": "0c2d", "name": "Home Assistant", "protocol": "thread", "home": True},
    ]


async def test_reads_the_home_once(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test the tool names what it found from the model it found it in.

    A registry change between two reads would name a device by its new
    room on a line of the old one.
    """
    placed_house(hass)
    xray = async_get_xray(hass)
    index = xray.async_index

    with patch.object(xray, "async_index", wraps=index) as reads:
        result = await call(CONNECTIONS, hass_admin_user, floor="First floor")

    assert not result.error, result.data
    assert reads.call_count == 1


async def test_bluetooth_none_matched_is_not_none(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    enable_bluetooth: None,
) -> None:
    """Test a scanner that hears addresses, none a device, is no zero devices.

    A device whose integration keeps its address somewhere Spook does not
    look is heard all the same.
    """
    _ = enable_bluetooth
    home = Bluetooth(hass)
    kitchen = await home.proxy("AA:BB:CC:DD:EE:20", "Kitchen proxy")
    home.hears(kitchen, "5C:F3:70:00:00:99", -50)

    result = await call(CONNECTIONS, hass_admin_user)
    home.stop()

    assert not result.error, result.data
    bluetooth = next(
        network
        for network in result.data["networks"]
        if network["protocol"] == "bluetooth"
    )
    assert bluetooth["devices"] is None
    assert "hear 1 addresses" in bluetooth["devices_not_known"]


async def test_bluetooth_devices_counted(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    enable_bluetooth: None,
) -> None:
    """Test a device heard by its Bluetooth address is counted, plainly."""
    _ = enable_bluetooth
    home = Bluetooth(hass)
    kitchen = await home.proxy("AA:BB:CC:DD:EE:20", "Kitchen proxy")
    home.device("A4:C1:38:00:00:01", "Thermometer")
    home.hears(kitchen, "A4:C1:38:00:00:01", -60)

    result = await call(CONNECTIONS, hass_admin_user)
    home.stop()

    bluetooth = next(
        network
        for network in result.data["networks"]
        if network["protocol"] == "bluetooth"
    )
    # The thermometer, and the proxy's own Bluetooth device it is heard by.
    assert bluetooth["devices"] == 2  # noqa: PLR2004
    assert "devices_not_known" not in bluetooth


def test_bluetooth_heard_nothing_is_a_real_zero() -> None:
    """Test scanners that hear nothing at all keep zero devices."""
    network: dict[str, Any] = {"protocol": "bluetooth", "devices": 0}
    connections_no_bluetooth(network, 0)
    assert network["devices"] == 0

    connections_no_bluetooth(network, None)
    assert network["devices"] is None
    assert "could not be read" in network["devices_not_known"]
