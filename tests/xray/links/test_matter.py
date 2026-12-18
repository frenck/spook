"""Tests for the Thread links and Wi-Fi signals a Matter server knows of.

The Matter client is real, its connection to the server stands in. See
`xray_matter.py` for what is real and what stands in for Home Assistant's
Matter.
"""

# pylint: disable=redefined-outer-name
from __future__ import annotations

from dataclasses import replace
from datetime import timedelta
from importlib.metadata import version
import inspect
import json
from pathlib import Path
from typing import TYPE_CHECKING

from matter_server.client.client import MatterClient

from homeassistant import const as ha_const
from homeassistant.config_entries import ConfigEntryState
from homeassistant.util import dt as dt_util
from pytest_homeassistant.common import async_fire_time_changed
import pytest

from custom_components.spook.xray.links import (
    DATA_XRAY_LINKS,
    SIGNAL_XRAY_LINKS_CHANGED,
    _judged,
    async_setup_xray_links,
)
from custom_components.spook.xray.links.link import (
    CouldNotReadError,
    KNOWN_CHILD,
    KNOWN_HEARING,
    MEDIUM,
    NONE,
    PROBLEM_COULD_NOT_READ,
    PROBLEM_SERVER_TOO_OLD,
    STRONG,
    WEAK,
    Link,
    Links,
    Measured,
    route_known,
    route_of,
)
from custom_components.spook.xray.links.matter import (
    THREAD_LQI,
    TOPOLOGY_SCHEMA,
    WIFI_RSSI,
    MatterLinks,
)
from tests.dispatcher_helpers import listen
from tests.xray.links.xray_matter import Matter

if TYPE_CHECKING:
    from collections.abc import AsyncIterator, Iterator

    from freezegun.api import FrozenDateTimeFactory

    from homeassistant.core import HomeAssistant

    from custom_components.spook.xray.links import XrayLinks

BORDER_ROUTER = "br_1A2B3C4D5E6F7A8B"
KITCHEN_LIGHT = "1"
HALLWAY_PLUG = "2"
BEDROOM_SENSOR = "3"
DESK_LAMP = "4"
STRANGER = "5"

_COMPONENTS = Path(ha_const.__file__).parent / "components"

# One command, from memory, the way X-ray asks.
_ASKED = ("get_network_topology", {"refresh": False})


class House:  # pylint: disable=too-few-public-methods
    """A small Thread home, and a lamp on Wi-Fi.

    The kitchen light hears the border router well. The hallway plug hears
    the kitchen light, not the border router. The bedroom sensor sleeps, a
    child of the hallway plug, and the kitchen light still names it, as
    it was its parent before. A router Home Assistant has no device for
    hears the kitchen light. The desk lamp is on Wi-Fi.
    """

    def __init__(self, hass: HomeAssistant, **network: object) -> None:
        """Build it, the way the server knows it when X-ray first asks."""
        matter = self.matter = Matter(hass, **network)  # type: ignore[arg-type]
        self.border_router = matter.add_border_router(
            "1A2B3C4D5E6F7A8B", "core-silabs-multiprotocol"
        )
        self.kitchen = matter.add(1, "router", "Kitchen light")
        self.hallway = matter.add(2, "router", "Hallway plug")
        self.sensor = matter.add(3, "sleepy_end_device", "Bedroom sensor")
        self.lamp = matter.add(4, "station", "Desk lamp", network_type="wifi")
        matter.add(5, "router", None)

        matter.hears(KITCHEN_LIGHT, BORDER_ROUTER, 3)
        matter.hears(KITCHEN_LIGHT, HALLWAY_PLUG, 3)
        matter.hears(HALLWAY_PLUG, KITCHEN_LIGHT, 2)
        matter.hears(BEDROOM_SENSOR, HALLWAY_PLUG, 1)
        matter.hears(HALLWAY_PLUG, BEDROOM_SENSOR, 2)
        # Its parent before, until its table is read again.
        matter.hears(KITCHEN_LIGHT, BEDROOM_SENSOR, 1)
        matter.hears(STRANGER, KITCHEN_LIGHT, 1)
        matter.joins_wifi(DESK_LAMP, "aa:bb:cc:dd:ee:ff", -78, MEDIUM)


@pytest.fixture(autouse=True)
def fixture_unloaded_at_the_end(hass: HomeAssistant) -> Iterator[None]:
    """Leave the stand-in networks not loaded, once the test is done.

    Home Assistant unloads what is loaded when a test ends, and would set
    up its real Matter to do so.
    """
    yield
    for entry in hass.config_entries.async_entries("matter"):
        entry.mock_state(hass, ConfigEntryState.NOT_LOADED)


@pytest.fixture
async def links(hass: HomeAssistant) -> AsyncIterator[XrayLinks]:
    """Follow the links the way Spook does from its setup, and stop after."""
    stop = await async_setup_xray_links(hass)
    yield hass.data[DATA_XRAY_LINKS]
    stop()


async def _house(hass: HomeAssistant, **network: object) -> House:
    """Return the house, its server connected and its entry loaded."""
    house = House(hass, **network)
    await house.matter.async_load()
    return house


def _between(found: Links, from_node: str, to_node: str) -> Link:
    """Return the one link between two nodes."""
    (link,) = (
        link
        for link in found.links
        if (link.from_node, link.to_node) == (from_node, to_node)
    )
    return link


async def test_the_routes_of_a_thread_home(
    hass: HomeAssistant, links: XrayLinks
) -> None:
    """Test each link, and which of them are routes, the way the server knows."""
    house = await _house(hass)

    found = await links.async_read()

    kitchen = _between(found, KITCHEN_LIGHT, BORDER_ROUTER)
    assert (kitchen.from_device, kitchen.to_device) == (house.kitchen, None)
    assert kitchen.uses
    assert kitchen.to_home
    assert kitchen.known_from == KNOWN_HEARING
    # A border router's own table is never read: the light heard it.
    assert (kitchen.strength, kitchen.value, kitchen.unit) == (STRONG, 3, "lqi")
    assert kitchen.heard_by == "from"
    # Named the way the network names it: it has no device.
    assert (kitchen.from_name, kitchen.to_name) == (None, "core-silabs-multiprotocol")

    sensor = _between(found, BEDROOM_SENSOR, HALLWAY_PLUG)
    assert (sensor.from_device, sensor.to_device) == (house.sensor, house.hallway)
    assert sensor.uses
    assert sensor.known_from == KNOWN_CHILD
    assert sensor.sleeps
    # How the parent heard it, nearer home.
    assert (sensor.strength, sensor.heard_by) == (MEDIUM, "to")

    # The hallway plug hears no border router: nobody says its way home.
    hallway = _between(found, HALLWAY_PLUG, KITCHEN_LIGHT)
    assert not hallway.uses
    assert (hallway.strength, hallway.heard_by) == (STRONG, "to")
    stranger = _between(found, KITCHEN_LIGHT, STRANGER)
    assert not stranger.uses
    assert stranger.to_device is None

    assert len(found.links) == 4  # noqa: PLR2004
    assert {(link.protocol, link.source) for link in found.links} == {
        ("thread", "matter")
    }
    route = route_of(found.links, [house.sensor or ""])
    assert [link.to_node for link in route] == [HALLWAY_PLUG]
    assert not route_known(route)
    assert route_known(route_of(found.links, [house.kitchen or ""]))


async def test_wifi_is_a_signal_never_a_link(
    hass: HomeAssistant, links: XrayLinks
) -> None:
    """Test a Wi-Fi device has how well it hears its access point, and no route."""
    house = await _house(hass)

    found = await links.async_read()

    (signal,) = found.signals
    assert (signal.protocol, signal.source, signal.node) == (
        "wifi",
        "matter",
        DESK_LAMP,
    )
    assert signal.device == house.lamp
    assert (signal.strength, signal.value, signal.unit, signal.rssi) == (
        MEDIUM,
        -78,
        "dBm",
        -78,
    )
    assert all(
        house.lamp not in (link.from_device, link.to_device) for link in found.links
    )


async def test_a_border_router_without_a_host_name(
    hass: HomeAssistant, links: XrayLinks
) -> None:
    """Test a border router is named by its vendor and model, else not at all."""
    matter = Matter(hass)
    matter.add(1, "router", "Kitchen light")
    matter.add(2, "router", "Hallway plug")
    named = matter.add_border_router("00000000000000A1", None)
    nameless = matter.add_border_router("00000000000000A2", None)
    matter.nodes[-1] = replace(matter.nodes[-1], vendor_name=None, model_name=None)
    matter.hears(KITCHEN_LIGHT, named, 3)
    matter.hears(HALLWAY_PLUG, nameless, 3)
    await matter.async_load()

    found = await links.async_read()

    assert _between(found, KITCHEN_LIGHT, named).to_name == (
        "Home Assistant OpenThread Border Router"
    )
    assert _between(found, HALLWAY_PLUG, nameless).to_name is None


async def test_a_hub_that_is_a_border_router_too(
    hass: HomeAssistant, links: XrayLinks
) -> None:
    """Test a Matter node that is a border router is home, as its own device.

    The server lists it once, as the Matter node it is.
    """
    matter = Matter(hass)
    light = matter.add(1, "router", "Kitchen light")
    hub = matter.add(9, "leader", "Living room hub", border_router=True)
    matter.hears(KITCHEN_LIGHT, "9", 3)
    matter.hears("9", KITCHEN_LIGHT, 2)
    await matter.async_load()

    found = await links.async_read()

    (link,) = found.links
    assert (link.from_device, link.to_device) == (light, hub)
    assert link.uses
    assert link.to_home
    # It has a device: the registry names it.
    assert link.to_name is None
    assert route_known(route_of(found.links, [light or ""]))


async def test_one_network_of_a_reader_that_reads_two(
    hass: HomeAssistant, links: XrayLinks
) -> None:
    """Test asking for one network gives what is of it, whoever read it."""
    await _house(hass)

    wifi = await links.async_read("wifi")
    thread = await links.async_read("thread")
    zigbee = await links.async_read("zigbee")

    assert (len(wifi.links), len(wifi.signals)) == (0, 1)
    assert [source.integration for source in wifi.sources] == ["matter"]
    assert (len(thread.links), len(thread.signals)) == (4, 0)
    assert [source.protocol for source in thread.sources] == ["thread"]
    assert zigbee == Links((), (), ())


async def test_a_network_it_cannot_give_is_not_asked(
    hass: HomeAssistant, links: XrayLinks
) -> None:
    """Test asking for Zigbee never asks the Matter server anything."""
    house = await _house(hass)

    await links.async_read("zigbee")

    assert house.matter.commands() == []


async def test_a_router_that_hears_two_border_routers(
    hass: HomeAssistant, links: XrayLinks
) -> None:
    """Test the border router heard best is the way, and two as good are none."""
    house = await _house(hass)
    other = house.matter.add_border_router("0000000000000BBB", "living-room-hub")
    house.matter.hears(KITCHEN_LIGHT, other, 2)

    found = await links.async_read()

    assert _between(found, KITCHEN_LIGHT, BORDER_ROUTER).uses
    assert not _between(found, KITCHEN_LIGHT, other).uses

    # As good as the other now: nobody can tell which it takes.
    house.matter.hears(KITCHEN_LIGHT, other, 3)
    house.matter.push()
    await hass.async_block_till_done()
    found = await links.async_read()

    assert not _between(found, KITCHEN_LIGHT, BORDER_ROUTER).uses
    assert not _between(found, KITCHEN_LIGHT, other).uses
    assert (
        sum(link.from_node == KITCHEN_LIGHT and link.uses for link in found.links) == 0
    )


async def test_an_end_device_whose_own_table_is_not_read(
    hass: HomeAssistant, links: XrayLinks
) -> None:
    """Test one router hearing a child is likely its parent. Two, nobody knows."""
    matter = Matter(hass)
    matter.add(1, "router", "Kitchen light")
    matter.add(2, "router", "Hallway plug")
    matter.add(3, "end_device", "Bedroom sensor")
    matter.hears(KITCHEN_LIGHT, BEDROOM_SENSOR, 2)
    await matter.async_load()

    found = await links.async_read()

    (link,) = found.links
    assert (link.from_node, link.to_node) == (BEDROOM_SENSOR, KITCHEN_LIGHT)
    assert link.uses
    assert link.known_from == KNOWN_HEARING
    assert not link.sleeps

    matter.hears(HALLWAY_PLUG, BEDROOM_SENSOR, 2)
    matter.push()
    found = await links.async_read()

    assert len(found.links) == 2  # noqa: PLR2004
    assert not any(link.uses for link in found.links)


async def test_a_sleeping_device_without_a_route_still_sleeps(
    hass: HomeAssistant, links: XrayLinks
) -> None:
    """Test a sleeping device heard by two, with no route, is said to sleep."""
    matter = Matter(hass)
    matter.add(1, "router", "Kitchen light")
    matter.add(2, "router", "Hallway plug")
    matter.add(3, "sleepy_end_device", "Bedroom sensor")
    matter.hears(KITCHEN_LIGHT, BEDROOM_SENSOR, 2)
    matter.hears(HALLWAY_PLUG, BEDROOM_SENSOR, 2)
    await matter.async_load()

    found = await links.async_read()

    heard = [link for link in found.links if link.from_node == BEDROOM_SENSOR]
    assert len(heard) == 2  # noqa: PLR2004
    assert not any(link.uses for link in heard)
    assert all(link.sleeps for link in heard)


async def test_a_child_that_names_two(hass: HomeAssistant, links: XrayLinks) -> None:
    """Test a child naming two is probably the child of the one it hears best.

    Two as good: no route at all.
    """
    matter = Matter(hass)
    matter.add(1, "router", "Kitchen light")
    matter.add(2, "router", "Hallway plug")
    matter.add(3, "end_device", "Bedroom sensor")
    matter.hears(BEDROOM_SENSOR, KITCHEN_LIGHT, 1)
    matter.hears(BEDROOM_SENSOR, HALLWAY_PLUG, 2)
    await matter.async_load()

    found = await links.async_read()

    (route,) = (link for link in found.links if link.uses)
    assert (route.from_node, route.to_node) == (BEDROOM_SENSOR, HALLWAY_PLUG)
    assert route.known_from == KNOWN_HEARING

    matter.hears(BEDROOM_SENSOR, KITCHEN_LIGHT, 2)
    matter.push()
    found = await links.async_read()

    assert not any(link.uses for link in found.links)


async def test_a_new_connection_is_asked_again(
    hass: HomeAssistant, links: XrayLinks
) -> None:
    """Test a connection made again is asked: only one that asked is sent topologies."""
    house = await _house(hass)
    await links.async_read()

    house.matter.connection.server_info = replace(house.matter.connection.server_info)
    await links.async_read()
    await links.async_read()

    assert house.matter.commands() == [_ASKED, _ASKED]


async def test_reading_asks_once_and_never_refreshes(
    hass: HomeAssistant, links: XrayLinks
) -> None:
    """Test reading asks from memory once, then answers from what was sent.

    Nothing is added to what the server knows, and nothing else is sent.
    """
    house = await _house(hass)
    nodes, connections = list(house.matter.nodes), list(house.matter.connections)

    first = await links.async_read()
    second = await links.async_read()
    house.matter.push()
    third = await links.async_read()

    assert first == second == third
    assert house.matter.commands() == [_ASKED]
    assert (house.matter.nodes, house.matter.connections) == (nodes, connections)


async def test_not_listening_asks_every_time(hass: HomeAssistant) -> None:
    """Test a reader that does not listen asks each read, of unknown age."""
    house = await _house(hass)
    reader = MatterLinks(hass, house.matter.entry, lambda: None)

    first = await reader.async_read()
    await reader.async_read()

    assert house.matter.commands() == [_ASKED, _ASKED]
    assert {link.measured.at for link in first.links} == {None}


async def test_a_server_too_old(hass: HomeAssistant, links: XrayLinks) -> None:
    """Test a server without the topology says so, and is asked nothing."""
    house = await _house(hass, schema_version=TOPOLOGY_SCHEMA - 1)

    found = await links.async_read()

    assert found.links == found.signals == ()
    assert [source.problem for source in found.sources] == [PROBLEM_SERVER_TOO_OLD]
    assert house.matter.commands() == []


@pytest.mark.parametrize(
    ("before", "after"),
    [(TOPOLOGY_SCHEMA - 1, TOPOLOGY_SCHEMA), (TOPOLOGY_SCHEMA, TOPOLOGY_SCHEMA - 1)],
)
async def test_a_server_too_old_ticks_when_it_comes_and_goes(
    hass: HomeAssistant,
    links: XrayLinks,
    freezer: FrozenDateTimeFactory,
    before: int,
    after: int,
) -> None:
    """Test a server updated, or put back, ticks: its problem came or went.

    A network with no devices, so only how the read went changed. A server
    is only other on a new connection, and a connection that ends reloads
    Matter (pinned below): the new server comes with a load.
    """
    matter = Matter(hass, schema_version=before)
    await matter.async_load()
    ticks: list[set[str]] = []
    listen(hass, SIGNAL_XRAY_LINKS_CHANGED, ticks.append)

    async def settle() -> None:
        freezer.tick(timedelta(seconds=31))
        async_fire_time_changed(hass)
        await hass.async_block_till_done()

    await settle()
    ticks.clear()

    matter.entry.mock_state(hass, ConfigEntryState.NOT_LOADED)
    matter.connection.server_info = replace(
        matter.connection.server_info, schema_version=after
    )
    matter.entry.mock_state(hass, ConfigEntryState.LOADED)
    await settle()

    assert ticks == [set()]
    problems = [source.problem for source in (await links.async_read()).sources]
    assert problems == ([PROBLEM_SERVER_TOO_OLD] if after < TOPOLOGY_SCHEMA else [None])


async def test_a_network_it_could_not_read_is_said_for_wifi_too(
    hass: HomeAssistant, links: XrayLinks
) -> None:
    """Test asking for Wi-Fi says a Matter server that could not tell.

    No weak signal there is not the same as none to know of.
    """
    await _house(hass, schema_version=TOPOLOGY_SCHEMA - 1)

    found = await links.async_read("wifi")

    assert [source.problem for source in found.sources] == [PROBLEM_SERVER_TOO_OLD]


async def test_a_connection_that_drops_while_asked(
    hass: HomeAssistant, links: XrayLinks
) -> None:
    """Test the client cancelling what it asked, as its connection drops, is a problem.

    Not a cancelled read of every network: the client cancels every
    command it waits for when it disconnects.
    """
    house = await _house(hass)
    client = house.matter.client
    house.matter.connection.answers = False
    reading = hass.async_create_task(links.async_read())
    await house.matter.connection.asked.wait()

    for future in client._result_futures.values():  # noqa: SLF001 # pylint: disable=protected-access
        future.cancel()
    found = await reading

    assert [source.problem for source in found.sources] == [PROBLEM_COULD_NOT_READ]


async def test_a_push_after_a_failed_read_is_the_answer(
    hass: HomeAssistant, links: XrayLinks
) -> None:
    """Test a topology pushed after a read that failed is read, not asked again.

    The ask that failed opted the connection in all the same: what it
    sends is what the server knows, even while it answers nothing else.
    """
    house = await _house(hass)
    matter = house.matter
    matter.connection.answers = False
    reading = hass.async_create_task(links.async_read())
    await matter.connection.asked.wait()
    for future in matter.client._result_futures.values():  # noqa: SLF001 # pylint: disable=protected-access
        future.cancel()
    assert [source.problem for source in (await reading).sources] == [
        PROBLEM_COULD_NOT_READ
    ]

    matter.push()
    found = await links.async_read()

    assert [source.problem for source in found.sources] == [None]
    assert found.links
    assert matter.commands() == [_ASKED]


async def test_how_old_each_link_is(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a reading is as old as its last change, else as X-ray listening."""
    house = await _house(hass)
    listening = dt_util.utcnow()
    reader = MatterLinks(hass, house.matter.entry, lambda: None)
    reader.async_start()
    await reader.async_read()

    freezer.tick(timedelta(minutes=10))
    changed = dt_util.utcnow()
    house.matter.hears(HALLWAY_PLUG, BEDROOM_SENSOR, 3)
    house.matter.push()
    found = await reader.async_read()
    reader.async_stop()

    assert _between(found, BEDROOM_SENSOR, HALLWAY_PLUG).measured == Measured(
        changed, exact=False
    )
    assert _between(found, KITCHEN_LIGHT, BORDER_ROUTER).measured == Measured(
        listening, exact=False
    )


async def test_ticks_on_a_new_word_not_a_new_number(hass: HomeAssistant) -> None:
    """Test a word, a route or a link changing ticks. A wobbling number does not.

    The reader ticks for exactly what X-ray judges a change by: a push it
    lets through is never dropped there, and the other way round.
    """
    ticks: list[None] = []
    house = await _house(hass)
    matter = house.matter
    reader = MatterLinks(hass, matter.entry, lambda: ticks.append(None))
    reader.async_start()
    before = _judged(await reader.async_read())

    async def push() -> bool:
        """Push the topology, and return whether X-ray judges it a change."""
        nonlocal before
        matter.push()
        now = _judged(await reader.async_read())
        changed, before = now != before, now
        return changed

    # A new signal strength, the same word.
    matter.hears(KITCHEN_LIGHT, BORDER_ROUTER, 3, rssi=-60)
    assert not await push()
    assert not ticks

    matter.hears(HALLWAY_PLUG, BEDROOM_SENSOR, 1)
    assert await push()
    assert len(ticks) == 1

    # The same word, but measured by the sensor now: the parent forgot it.
    matter.forgets(HALLWAY_PLUG, BEDROOM_SENSOR)
    assert await push()
    assert len(ticks) == 2  # noqa: PLR2004

    # The Wi-Fi lamp hears its access point badly now.
    matter.joins_wifi(DESK_LAMP, "aa:bb:cc:dd:ee:ff", -90, WEAK)
    assert await push()
    assert len(ticks) == 3  # noqa: PLR2004

    # The border router's name came in later, from its own announcement.
    matter.nodes[0] = replace(matter.nodes[0], host_name="core-openthread")
    assert await push()
    assert len(ticks) == 4  # noqa: PLR2004

    # The sensor stays awake now, with the same parent.
    sensor = next(n for n, node in enumerate(matter.nodes) if node.id == BEDROOM_SENSOR)
    matter.nodes[sensor] = replace(matter.nodes[sensor], role="end_device")
    assert await push()
    reader.async_stop()

    assert len(ticks) == 5  # noqa: PLR2004


async def test_ticks_on_the_first_push_after_a_failed_read(
    hass: HomeAssistant,
) -> None:
    """Test a push after a read that failed ticks, even with the same words.

    What X-ray last said of the network is its problem: the topology the
    server sends next is news.
    """
    ticks: list[None] = []
    house = await _house(hass)
    matter = house.matter
    reader = MatterLinks(hass, matter.entry, lambda: ticks.append(None))
    reader.async_start()

    matter.connection.answers = False
    reading = hass.async_create_task(reader.async_read())
    await matter.connection.asked.wait()
    for future in matter.client._result_futures.values():  # noqa: SLF001 # pylint: disable=protected-access
        future.cancel()
    with pytest.raises(CouldNotReadError):
        await reading

    matter.push()
    reader.async_stop()

    assert len(ticks) == 1


async def test_two_servers_are_two_networks(
    hass: HomeAssistant, links: XrayLinks
) -> None:
    """Test two servers with the same node IDs are never one route.

    The sensor's parent is node 2 of its own server. Node 2 of the other
    hears a border router: that is no way home for the sensor.
    """
    first = Matter(hass, title="Upstairs")
    sensor = first.add(3, "sleepy_end_device", "Bedroom sensor")
    first.add(2, "router", "Hallway plug")
    first.hears(BEDROOM_SENSOR, HALLWAY_PLUG, 2)
    await first.async_load()

    second = Matter(hass, title="Garden", fabric=0x1234)
    second.add(2, "router", "Garden light")
    border_router = second.add_border_router("0000000000000CCC", "shed-hub")
    second.hears(HALLWAY_PLUG, border_router, 3)
    await second.async_load()

    found = await links.async_read()
    route = route_of(found.links, [sensor or ""])

    assert len(route) == 1
    assert route[0].entry_id == first.entry.entry_id
    assert not route_known(route)
    assert {source.title for source in found.sources} == {"Upstairs", "Garden"}


@pytest.mark.usefixtures("links")
async def test_follows_the_entry(hass: HomeAssistant) -> None:
    """Test listening starts and stops with Matter loading and going."""
    house = await _house(hass)
    client = house.matter.client

    def listening() -> int:
        return sum(len(found) for found in client._subscribers.values())  # noqa: SLF001 # pylint: disable=protected-access

    assert listening() == 1

    house.matter.entry.mock_state(hass, ConfigEntryState.NOT_LOADED)
    assert not listening()


def test_strength_in_words() -> None:
    """Test the tables say the server's words for its numbers."""
    assert [THREAD_LQI.word(lqi) for lqi in (3, 2, 1, 0)] == [
        STRONG,
        MEDIUM,
        WEAK,
        NONE,
    ]
    assert [WIFI_RSSI.word(rssi) for rssi in (-50, -70, -85, -100)] == [
        STRONG,
        MEDIUM,
        WEAK,
        WEAK,
    ]


@pytest.mark.parametrize(
    ("path", "premise"),
    [
        # The schema the topology came with.
        (("matter", "api.py"), "TOPOLOGY_SCHEMA_VERSION = 13\n"),
        # Where Matter keeps its client, and how its own command asks.
        (("matter", "helpers.py"), "    adapter: MatterAdapter\n"),
        (
            ("matter", "__init__.py"),
            "entry.runtime_data = MatterEntryData(matter, listen_task, ble_proxy)\n",
        ),
        (
            ("matter", "api.py"),
            'await matter.matter_client.get_network_topology(refresh=msg["refresh"])',
        ),
        # A connection that ends reloads the entry, and so starts the reader
        # anew: the new connection is asked again.
        (
            ("matter", "__init__.py"),
            (
                'LOGGER.debug("Disconnected from server. Reloading integration")\n'
                "        hass.async_create_task("
                "hass.config_entries.async_reload(entry.entry_id))\n"
            ),
        ),
        # How Matter names the device of a node.
        (("matter", "const.py"), 'ID_TYPE_DEVICE_ID = "deviceid"\n'),
        (
            ("matter", "helpers.py"),
            'fabric_id_hex = f"{server_info.compressed_fabric_id:016X}"\n',
        ),
        (("matter", "helpers.py"), 'node_id_hex = f"{node_id:016X}"\n'),
        (
            ("matter", "helpers.py"),
            'f"{ID_TYPE_DEVICE_ID}_{fabric_id_hex}-{node_id_hex}-MatterNodeDevice",\n',
        ),
    ],
)
def test_home_assistant_keeps_them_where_spook_reads(
    path: tuple[str, str], premise: str
) -> None:
    """Test the installed Home Assistant still has what the reader rests on."""
    assert premise in _COMPONENTS.joinpath(*path).read_text()


# The Matter clients the reader was checked against. 1.6.2 only adds and
# renames vendor clusters, which the reader does not read.
_MATTER_CLIENTS_CHECKED = ("1.6.1", "1.6.2")


def test_the_matter_client_is_the_one_home_assistant_runs() -> None:
    """Test the Matter client the tests build with is the one Home Assistant pins.

    When Home Assistant moves to another, check the reader against it, then
    add it to the ones checked. Move the pin in `pyproject.toml` with the
    Home Assistant Spook pins. On Home Assistant's development branch, the
    daily check fails here first.
    """
    manifest = json.loads(_COMPONENTS.joinpath("matter", "manifest.json").read_text())
    pinned = next(
        requirement.removeprefix("matter-python-client==")
        for requirement in manifest["requirements"]
        if requirement.startswith("matter-python-client==")
    )
    assert pinned in _MATTER_CLIENTS_CHECKED, (
        "Home Assistant moved to another Matter client: check X-ray's Matter "
        "reader against it, and add it to the ones checked."
    )
    assert version("matter-python-client") == pinned
    # Asked from memory by default.
    refresh = inspect.signature(MatterClient.get_network_topology).parameters["refresh"]
    assert refresh.default is False
