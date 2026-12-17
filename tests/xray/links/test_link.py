"""Tests for X-ray's real links, and the Zigbee links ZHA knows of.

The network is zigpy's own topology, filled the way a scan fills it. See
`xray_zigbee.py` for what is real and what stands in for ZHA.
"""

# pylint: disable=redefined-outer-name
from __future__ import annotations

import asyncio
from dataclasses import replace
from datetime import timedelta
from importlib.metadata import requires, version
import json
from pathlib import Path
from typing import TYPE_CHECKING, Any, override

from pytest_homeassistant.common import MockConfigEntry, async_fire_time_changed
import zigpy.types as t

from homeassistant import const as ha_const
from homeassistant.config_entries import ConfigEntryState
from homeassistant.util import dt as dt_util
import pytest

from custom_components.spook.xray import links as xray_links
from custom_components.spook.xray.model import (
    CHANGED_LINKS,
    SIGNAL_XRAY_CHANGED,
    Xray,
    async_integration_names,
    async_read_model,
)
from custom_components.spook.xray.links import (
    DATA_XRAY_LINKS,
    SIGNAL_XRAY_LINKS_CHANGED,
    XrayLinks,
    async_get_links,
    async_setup_xray_links,
)
from custom_components.spook.xray.links.link import (
    KNOWN_CHILD,
    KNOWN_HEARING,
    KNOWN_ROUTE_TABLE,
    KNOWN_TRIED,
    MEDIUM,
    NONE,
    PROBLEM_COULD_NOT_READ,
    PROBLEM_NOT_LOADED,
    PROBLEMS,
    STRONG,
    UNKNOWN,
    WEAK,
    CouldNotReadError,
    Found,
    Link,
    LinkReader,
    Links,
    Measured,
    NothingHereError,
    identifiers_of,
    links_of,
    older,
    route_known,
    route_of,
    tried_route_of,
)
from custom_components.spook.xray.links.behind import links_answer
from custom_components.spook.xray.links.zha import ZIGBEE_LQI
from tests.dispatcher_helpers import listen
from tests.xray.links.xray_zigbee import COORDINATOR, Zigbee

if TYPE_CHECKING:
    from collections.abc import AsyncIterator, Iterator

    from freezegun.api import FrozenDateTimeFactory

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant


KITCHEN_PLUG = "00:12:4b:00:00:00:00:0a"
HALLWAY_PLUG = "00:12:4b:00:00:00:00:0b"
BEDROOM_SENSOR = "00:12:4b:00:00:00:00:05"
STRANGER = "00:12:4b:00:00:00:00:ee"

# Past the wait before a change of links is compared.
_PAST_COMPARE = timedelta(seconds=31)

# The links of the house: three routes, and the stranger only heard.
_HOUSE_LINKS = 4

_COMPONENTS = Path(ha_const.__file__).parent / "components"


class House:  # pylint: disable=too-few-public-methods
    """A small Zigbee home: two plugs that route, and a sensor that sleeps.

    The sensor sits in the bedroom, a child of the hallway plug, which
    routes over the kitchen plug, which hears the coordinator well. The
    kitchen plug also hears a router Home Assistant has no device for.
    """

    def __init__(self, hass: HomeAssistant) -> None:
        """Build it, with the tables of the last scan before the start."""
        zigbee = self.zigbee = Zigbee(hass)
        self.coordinator = zigbee.coordinator
        self.kitchen = zigbee.add(KITCHEN_PLUG, 0x1A1A, "router", "Kitchen plug")
        self.hallway = zigbee.add(HALLWAY_PLUG, 0x1B1B, "router", "Hallway plug")
        self.sensor = zigbee.add(
            BEDROOM_SENSOR,
            0x5555,
            "end_device",
            "Bedroom sensor",
            lqi=72,
            rssi=-81,
            last_seen=1_764_800_000.0,
        )
        zigbee.add(STRANGER, 0xEEEE, "router", None)

        zigbee.hears(COORDINATOR, KITCHEN_PLUG, 230)
        zigbee.hears(KITCHEN_PLUG, COORDINATOR, 220, kind="coordinator")
        zigbee.hears(KITCHEN_PLUG, HALLWAY_PLUG, 120)
        zigbee.hears(KITCHEN_PLUG, STRANGER, 60)
        zigbee.hears(HALLWAY_PLUG, KITCHEN_PLUG, 80)
        zigbee.hears(
            HALLWAY_PLUG,
            BEDROOM_SENSOR,
            40,
            kind="end_device",
            relationship="Child",
            sleeps=True,
        )
        zigbee.routes_home(KITCHEN_PLUG, 0x0000)
        zigbee.routes_home(HALLWAY_PLUG, 0x1A1A)


@pytest.fixture(autouse=True)
def fixture_unloaded_at_the_end(hass: HomeAssistant) -> Iterator[None]:
    """Leave the stand-in networks not loaded, once the test is done.

    Home Assistant unloads what is loaded when a test ends, which a
    stand-in cannot be.
    """
    yield
    for entry in hass.config_entries.async_entries():
        if entry.domain in ("zha", "broken", "slow"):
            entry.mock_state(hass, ConfigEntryState.NOT_LOADED)


@pytest.fixture
async def links(hass: HomeAssistant) -> AsyncIterator[XrayLinks]:
    """Follow the links the way Spook does from its setup, and stop after."""
    stop = await async_setup_xray_links(hass)
    yield hass.data[DATA_XRAY_LINKS]
    stop()


def _between(found: Links, from_node: str, to_node: str) -> Link:
    """Return the one link between two nodes."""
    (link,) = (
        link
        for link in found.links
        if (link.from_node, link.to_node) == (from_node, to_node)
    )
    return link


async def test_the_route_a_sensor_really_takes(hass: HomeAssistant) -> None:
    """Test the route goes over the plugs, not straight to the coordinator.

    Its registry says the sensor connects through the coordinator. Over
    the air it is a child of the hallway plug, which routes over the
    kitchen plug. Each hop says how well, measured by the end nearer home.
    """
    house = House(hass)
    readers = XrayLinks(hass)
    readers.async_start()

    found = await readers.async_read()
    route = route_of(found.links, [house.sensor])
    readers.async_stop()

    assert [(link.from_device, link.to_device) for link in route] == [
        (house.sensor, house.hallway),
        (house.hallway, house.kitchen),
        (house.kitchen, house.coordinator),
    ]
    assert [(link.strength, link.value, link.unit) for link in route] == [
        (WEAK, 40, "lqi"),
        (MEDIUM, 120, "lqi"),
        (STRONG, 230, "lqi"),
    ]
    assert [link.heard_by for link in route] == ["to", "to", "to"]
    assert [link.known_from for link in route] == [
        KNOWN_CHILD,
        KNOWN_ROUTE_TABLE,
        KNOWN_ROUTE_TABLE,
    ]
    assert {link.entry_id for link in route} == {house.zigbee.entry.entry_id}
    assert [link.sleeps for link in route] == [True, False, False]
    assert [link.to_home for link in route] == [False, False, True]
    assert route_known(route)


async def test_what_only_hears_is_no_route(hass: HomeAssistant) -> None:
    """Test a node that is only heard is a link, never a route, and once.

    The kitchen plug hears a router Home Assistant has no device for: it
    is there by its address, with no device made up for it.
    """
    house = House(hass)
    readers = XrayLinks(hass)
    readers.async_start()
    found = await readers.async_read()
    readers.async_stop()

    stranger = _between(found, STRANGER, KITCHEN_PLUG)
    assert not stranger.uses
    assert (stranger.from_device, stranger.to_device) == (None, house.kitchen)
    assert (stranger.strength, stranger.value) == (WEAK, 60)
    assert stranger.known_from == KNOWN_HEARING

    # Each pair once, and the routes first.
    pairs = [frozenset((link.from_node, link.to_node)) for link in found.links]
    assert len(pairs) == len(set(pairs)) == _HOUSE_LINKS
    assert [link.uses for link in found.links] == [True, True, True, False]


async def test_how_old_each_link_is(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a link is as old as the tables it rests on, and says so.

    Before a scan, the tables are from before X-ray listened: at least that
    old. Once zigpy read a router's tables, they are exactly that old.
    """
    started = dt_util.utcnow()
    house = House(hass)
    readers = XrayLinks(hass)
    readers.async_start()

    found = await readers.async_read()
    assert {link.measured for link in found.links} == {Measured(started, exact=False)}

    # A read of the kitchen plug that failed: zigpy tells all the same, with
    # the tables it had.
    freezer.tick(timedelta(hours=2))
    house.zigbee.scanned(KITCHEN_PLUG, failed=True)

    freezer.tick(timedelta(hours=2))
    house.zigbee.scanned(HALLWAY_PLUG)
    scanned = dt_util.utcnow()
    found = await readers.async_read()
    readers.async_stop()

    # Read from the hallway plug's own table.
    sensor = _between(found, BEDROOM_SENSOR, HALLWAY_PLUG)
    assert sensor.measured == Measured(scanned, exact=True)
    # Its route from its table, how well from the kitchen plug's.
    hallway = _between(found, HALLWAY_PLUG, KITCHEN_PLUG)
    assert hallway.measured == Measured(started, exact=False)
    # The kitchen plug was not read again: its read failed.
    kitchen = _between(found, KITCHEN_PLUG, COORDINATOR)
    assert kitchen.measured == Measured(started, exact=False)


async def test_tables_never_grow(hass: HomeAssistant) -> None:
    """Test reading leaves zigpy's tables as they were.

    Both are defaultdicts: a lookup of a node zigpy never scanned would
    leave an empty table behind.
    """
    house = House(hass)
    neighbours = set(house.zigbee.topology.neighbors)
    routes = set(house.zigbee.topology.routes)
    readers = XrayLinks(hass)
    readers.async_start()
    await readers.async_read()
    readers.async_stop()

    assert set(house.zigbee.topology.neighbors) == neighbours
    assert set(house.zigbee.topology.routes) == routes


async def test_a_router_next_to_the_coordinator(hass: HomeAssistant) -> None:
    """Test a router without a route that hears the coordinator sends to it.

    A router sends to a neighbour directly. Its age is that of the table
    that says they hear each other.
    """
    zigbee = Zigbee(hass)
    plug = zigbee.add(KITCHEN_PLUG, 0x1A1A, "router", "Kitchen plug")
    zigbee.hears(COORDINATOR, KITCHEN_PLUG, 150)
    readers = XrayLinks(hass)
    readers.async_start()

    route = route_of((await readers.async_read()).links, [plug or ""])
    readers.async_stop()

    assert [(link.to_device, link.strength) for link in route] == [
        (zigbee.coordinator, MEDIUM)
    ]
    assert route[0].heard_by == "to"
    # Worked out from who hears whom, and said so: the likely way.
    assert route[0].known_from == KNOWN_HEARING
    assert route_known(route)


async def test_a_route_over_a_node_nobody_knows(hass: HomeAssistant) -> None:
    """Test a route whose next hop is unknown ends there, honestly.

    Its address is all that is known, nothing about how well it hears.
    """
    zigbee = Zigbee(hass)
    plug = zigbee.add(KITCHEN_PLUG, 0x1A1A, "router", "Kitchen plug")
    # A route still being found is no route, even when it comes first.
    zigbee.routes_home(KITCHEN_PLUG, 0x1234, status="Discovery_Underway")
    zigbee.routes_home(KITCHEN_PLUG, 0x7777)
    readers = XrayLinks(hass)
    readers.async_start()

    route = route_of((await readers.async_read()).links, [plug or ""])
    readers.async_stop()

    assert [(link.to_node, link.to_device) for link in route] == [("0x7777", None)]
    assert (route[0].strength, route[0].value, route[0].heard_by) == (None, None, None)
    assert not route_known(route)


async def test_an_end_device_is_never_a_router(hass: HomeAssistant) -> None:
    """Test an end device without a parent gets no route made up for it.

    ZHA looks up every device in zigpy's tables, which leaves an empty one
    behind for an end device too. The coordinator still lists the sensor as
    a child it had. That is no route straight home.
    """
    zigbee = Zigbee(hass)
    sensor = zigbee.add(BEDROOM_SENSOR, 0x5555, "end_device", "Bedroom sensor")
    zigbee.hears(
        COORDINATOR,
        BEDROOM_SENSOR,
        200,
        kind="end_device",
        relationship="PreviousChild",
        sleeps=True,
    )
    zigbee.topology.neighbors[zigbee.devices[BEDROOM_SENSOR].ieee] = []
    zigbee.topology.routes[zigbee.devices[BEDROOM_SENSOR].ieee] = []
    readers = XrayLinks(hass)
    readers.async_start()

    found = await readers.async_read()
    readers.async_stop()

    assert route_of(found.links, [sensor or ""]) == []
    assert found.links == ()


async def test_a_green_power_switch_among_them(hass: HomeAssistant) -> None:
    """Test a Green Power switch leaves the rest of the network readable.

    ZHA knows nothing of it being a router or not: it has no such thing.
    """
    house = House(hass)
    switch = house.zigbee.add_green_power(
        "00:12:4b:00:00:00:00:99", 0x9999, "Green switch", lqi=210
    )
    readers = XrayLinks(hass)
    readers.async_start()
    found = await readers.async_read()
    readers.async_stop()

    assert [source.problem for source in found.sources] == [None]
    assert route_known(route_of(found.links, [house.sensor or ""]))
    assert {signal.device: signal.strength for signal in found.signals}[
        switch
    ] == STRONG


async def test_a_green_power_address_is_no_router(hass: HomeAssistant) -> None:
    """Test a Green Power switch whose address is a router's takes no route.

    zigpy makes a Green Power device's address up from its own, and says
    it may be one a router has too.
    """
    house = House(hass)
    house.zigbee.add_green_power(
        "00:12:4b:00:00:00:00:98", 0x1A1A, "Green switch", lqi=210
    )
    readers = XrayLinks(hass)
    readers.async_start()
    found = await readers.async_read()
    readers.async_stop()

    route = route_of(found.links, [house.hallway or ""])
    assert [link.to_device for link in route] == [house.kitchen, house.coordinator]


async def test_an_unknown_kind_with_an_empty_table(hass: HomeAssistant) -> None:
    """Test a device ZHA cannot tell the kind of is no router by an empty table.

    Its table is empty because ZHA looked it up, not because it was read.
    The coordinator hears it as an end device.
    """
    zigbee = Zigbee(hass)
    sensor = zigbee.add(BEDROOM_SENSOR, 0x5555, "end_device", "Bedroom sensor")
    zigbee.devices[BEDROOM_SENSOR].is_router = None
    zigbee.hears(COORDINATOR, BEDROOM_SENSOR, 200, kind="end_device")
    zigbee.topology.neighbors[zigbee.devices[BEDROOM_SENSOR].ieee] = []
    readers = XrayLinks(hass)
    readers.async_start()
    found = await readers.async_read()
    readers.async_stop()

    assert route_of(found.links, [sensor or ""]) == []


async def test_a_former_child_says_nothing_of_how_well(hass: HomeAssistant) -> None:
    """Test a router's route home is measured by its own row, not an old one.

    The coordinator still has the plug as a former child, weakly. The plug
    hears the coordinator well, right now.
    """
    zigbee = Zigbee(hass)
    plug = zigbee.add(KITCHEN_PLUG, 0x1A1A, "router", "Kitchen plug")
    zigbee.hears(COORDINATOR, KITCHEN_PLUG, 30, relationship="PreviousChild")
    zigbee.hears(KITCHEN_PLUG, COORDINATOR, 150, kind="coordinator")
    readers = XrayLinks(hass)
    readers.async_start()
    found = await readers.async_read()
    readers.async_stop()

    (route,) = route_of(found.links, [plug or ""])
    assert (route.heard_by, route.strength, route.value) == ("from", MEDIUM, 150)


async def test_a_router_that_left_the_coordinator(hass: HomeAssistant) -> None:
    """Test a router the coordinator lists as a former child is no neighbour.

    It left. Without a route of its own, nobody knows its way home.
    """
    zigbee = Zigbee(hass)
    plug = zigbee.add(KITCHEN_PLUG, 0x1A1A, "router", "Kitchen plug")
    zigbee.hears(COORDINATOR, KITCHEN_PLUG, 200, relationship="PreviousChild")
    readers = XrayLinks(hass)
    readers.async_start()

    found = await readers.async_read()
    readers.async_stop()

    assert route_of(found.links, [plug or ""]) == []


async def test_a_loop_in_the_routes_ends(hass: HomeAssistant) -> None:
    """Test two routers that each say the other is their way home.

    A routing table can say so for a moment. The route ends where it would
    pass a node twice, with the hops up to there, and is not known.
    """
    zigbee = Zigbee(hass)
    kitchen = zigbee.add(KITCHEN_PLUG, 0x1A1A, "router", "Kitchen plug")
    hallway = zigbee.add(HALLWAY_PLUG, 0x1B1B, "router", "Hallway plug")
    zigbee.routes_home(KITCHEN_PLUG, 0x1B1B)
    zigbee.routes_home(HALLWAY_PLUG, 0x1A1A)
    readers = XrayLinks(hass)
    readers.async_start()

    route = route_of((await readers.async_read()).links, [kitchen or ""])
    readers.async_stop()

    assert [(link.from_device, link.to_device) for link in route] == [
        (kitchen, hallway),
        (hallway, kitchen),
    ]
    assert not route_known(route)


def _hop(  # noqa: PLR0913 # pylint: disable=too-many-arguments
    network: str,
    from_node: str,
    to_node: str,
    *,
    from_device: str | None = None,
    to_device: str | None = None,
    to_home: bool = False,
    route_for: str | None = None,
) -> Link:
    """Return a route hop of a network, the rest of it of no matter here."""
    return Link(
        protocol="zigbee",
        source="zha",
        entry_id=network,
        from_node=from_node,
        to_node=to_node,
        from_device=from_device,
        to_device=to_device,
        uses=True,
        known_from=KNOWN_ROUTE_TABLE,
        strength=None,
        value=None,
        unit=None,
        heard_by=None,
        measured=UNKNOWN,
        to_home=to_home,
        route_for=route_for,
    )


def test_an_address_is_only_one_in_its_network() -> None:
    """Test a route never goes on in another network over a shared address.

    Two Zigbee networks, like ZHA and Zigbee2MQTT, each with a node 0x2222.
    The plug's route goes to the one in its own network, which has no route
    known: the other network's route home is not its.
    """
    links = [
        _hop("first", "0x1111", "0x2222", from_device="plug"),
        _hop("second", "0x2222", "0x0000", to_home=True),
    ]

    route = route_of(links, ["plug"])

    assert route == [links[0]]
    assert not route_known(route)


def test_one_thing_in_two_networks_gets_the_route_of_one() -> None:
    """Test a device two networks know is never given a route stitched from both.

    The plug, and its twin in a second network. Each network knows part of
    a route; only the second's reaches home, and it wins whole.
    """
    first = [
        _hop("first", "0x1111", "0x2222", from_device="plug", to_device="router"),
    ]
    second = [
        _hop("second", "0xaaaa", "0xbbbb", from_device="twin", to_device="router"),
        _hop("second", "0xbbbb", "0x0000", from_device="router", to_home=True),
    ]

    route = route_of([*first, *second], ["plug", "twin"])

    assert route == second
    assert {link.entry_id for link in route} == {"second"}
    assert route_known(route)


def test_a_route_of_its_own_is_never_stitched() -> None:
    """Test a route by source is followed by its own hops, never a repeater's.

    The garden sensor goes over the lock and the light. The lock itself
    goes straight home. The sensor's route is never the sensor to the lock
    and the lock straight home, and the lock's never over the light.
    """
    lock = _hop("zwave", "2", "1", from_device="lock", to_home=True, route_for="2")
    sensor = [
        _hop("zwave", "4", "2", from_device="sensor", to_device="lock", route_for="4"),
        _hop("zwave", "2", "3", from_device="lock", to_device="light", route_for="4"),
        _hop("zwave", "3", "1", from_device="light", to_home=True, route_for="4"),
    ]

    assert route_of([lock, *sensor], ["sensor"]) == sensor
    assert route_of([*sensor, lock], ["lock"]) == [lock]
    # The light has no route of its own: being on the sensor's is not one.
    assert route_of([lock, *sensor], ["light"]) == []


def test_the_route_last_tried() -> None:
    """Test a message that did not get through leaves the way it was tried.

    The garden sensor's last message went over the light and broke there.
    It is no route: nothing arrived by it. The way it was tried is, hop by
    hop, with the hop that broke, and only its own hops: never the light's.
    """
    tried = [
        replace(
            _hop(
                "zwave",
                "4",
                "3",
                from_device="sensor",
                to_device="light",
                route_for="4",
            ),
            uses=False,
            known_from=KNOWN_TRIED,
        ),
        replace(
            _hop("zwave", "3", "1", from_device="light", to_home=True, route_for="4"),
            uses=False,
            known_from=KNOWN_TRIED,
            strength=NONE,
        ),
    ]
    light = _hop("zwave", "3", "1", from_device="light", to_home=True, route_for="3")

    assert route_of([*tried, light], ["sensor"]) == []
    assert tried_route_of([light, *tried], ["sensor"]) == tried
    # A way that arrived is no try, and a repeater on a try has none.
    assert not tried_route_of([light, *tried], ["light"])


def test_the_route_last_tried_past_a_failure_off_it() -> None:
    """Test a failure off the way tried never takes its place.

    Z-Wave gives a link the stick says broke, off the hops of the try, the
    same node it was for. Before the try, straight to the stick, and on
    from the light to the hallway plug: in whatever order the reader sorts
    them, the way tried is still over the light, all the way home.
    """

    def tried(from_node: str, to_node: str, **kwargs: Any) -> Link:
        return replace(
            _hop("zwave", from_node, to_node, route_for="4", **kwargs),
            uses=False,
            known_from=KNOWN_TRIED,
        )

    way = [
        tried("4", "3", from_device="sensor", to_device="light"),
        tried("3", "1", from_device="light", to_home=True),
    ]
    straight = replace(
        tried("4", "1", from_device="sensor", to_home=True), strength=NONE
    )
    sideways = replace(
        tried("3", "2", from_device="light", to_device="hallway"), strength=NONE
    )

    for links in (
        [straight, sideways, *way],
        [*way, sideways, straight],
        [sideways, way[1], straight, way[0]],
    ):
        assert tried_route_of(links, ["sensor"]) == way


def test_a_shared_next_hop_never_goes_on_by_a_route_of_its_own() -> None:
    """Test the next hops all nodes share stay apart from a node's own route.

    A Zigbee route goes on by the next hops all its nodes share, the same
    as before routes of their own: never over the hop of a node's own.
    """
    shared = [
        _hop("zigbee", "0x5555", "0x1b1b", from_device="sensor", to_device="plug"),
        _hop("zigbee", "0x1b1b", "0x0000", from_device="plug", to_home=True),
    ]
    own = _hop("zigbee", "0x1b1b", "0x2222", from_device="plug", route_for="0x1b1b")

    assert route_of([own, *shared], ["sensor"]) == shared
    assert route_of([shared[0], own], ["sensor"]) == [shared[0]]


def test_a_route_that_reaches_home_beats_a_longer_one() -> None:
    """Test of two routes of one thing, the one that reaches home wins."""
    unknown = [
        _hop("first", "0x1111", "0x2222", from_device="plug"),
        _hop("first", "0x2222", "0x3333"),
    ]
    known = [_hop("second", "0xaaaa", "0x0000", from_device="twin", to_home=True)]

    assert route_of([*unknown, *known], ["plug", "twin"]) == known
    assert route_of(unknown, ["plug"]) == unknown


async def test_a_sensor_that_moved(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a sensor in two routers' tables has the parent read last.

    Its old parent keeps it as a child until its table is read again.
    """
    zigbee = Zigbee(hass)
    kitchen = zigbee.add(KITCHEN_PLUG, 0x1A1A, "router", "Kitchen plug")
    hallway = zigbee.add(HALLWAY_PLUG, 0x1B1B, "router", "Hallway plug")
    sensor = zigbee.add(BEDROOM_SENSOR, 0x5555, "end_device", "Bedroom sensor")
    for router, lqi in ((KITCHEN_PLUG, 200), (HALLWAY_PLUG, 90)):
        zigbee.hears(
            router, BEDROOM_SENSOR, lqi, kind="end_device", relationship="Child"
        )
    readers = XrayLinks(hass)
    readers.async_start()

    # Neither read since: the one that hears it better.
    route = route_of((await readers.async_read()).links, [sensor or ""])
    assert route[0].to_device == kitchen

    freezer.tick(timedelta(hours=1))
    zigbee.scanned(HALLWAY_PLUG)
    found = await readers.async_read()
    readers.async_stop()

    assert route_of(found.links, [sensor or ""])[0].to_device == hallway
    # The old parent's claim is no route, and no hearing either.
    assert not [link for link in found.links if link.to_node == KITCHEN_PLUG]


async def test_how_well_the_last_message_arrived(hass: HomeAssistant) -> None:
    """Test a device's last message is a signal, never a route."""
    house = House(hass)
    readers = XrayLinks(hass)
    readers.async_start()
    found = await readers.async_read()
    readers.async_stop()

    (signal,) = found.signals
    assert signal.as_dict() == {
        "device": house.sensor,
        "node": BEDROOM_SENSOR,
        "protocol": "zigbee",
        "source": "zha",
        "entry_id": house.zigbee.entry.entry_id,
        "strength": WEAK,
        "value": 72,
        "unit": "lqi",
        "rssi": -81,
        "measured": {"at": "2025-12-03T22:13:20+00:00", "exact": True},
        "status": None,
    }


async def test_a_network_not_loaded(hass: HomeAssistant, links: XrayLinks) -> None:
    """Test a network set up but not loaded says so, and has no links."""
    Zigbee(hass, loaded=False)

    found = await links.async_read()

    assert found.links == found.signals == ()
    assert [source.problem for source in found.sources] == [PROBLEM_NOT_LOADED]


async def test_a_reader_that_breaks_leaves_the_rest(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Test a reader that raises is said to be unreadable, alone, logged once."""

    class Broken(LinkReader):
        """A network whose integration changed under Spook."""

        domain = "broken"
        protocol = "zwave"

        @override
        def async_start(self) -> None:
            """Fail to follow."""
            msg = "start"
            raise KeyError(msg)

        @override
        async def async_read(self) -> Found:
            """Fail to read."""
            msg = "read"
            raise AttributeError(msg)

    monkeypatch.setitem(xray_links.READERS, "broken", Broken)
    House(hass)
    broken = MockConfigEntry(domain="broken", title="Broken")
    broken.add_to_hass(hass)
    broken.mock_state(hass, ConfigEntryState.LOADED)

    readers = XrayLinks(hass)
    readers.async_start()
    caplog.clear()
    first = await readers.async_read()
    second = await readers.async_read()
    readers.async_stop()

    assert first == second
    assert {source.integration: source.problem for source in first.sources} == {
        "zha": None,
        "broken": PROBLEM_COULD_NOT_READ,
    }
    assert len(first.links) == _HOUSE_LINKS
    assert caplog.text.count("X-ray could not read the zwave links of Broken") == 1


async def test_follows_without_the_gateway(hass: HomeAssistant) -> None:
    """Test a reader that could not listen still reads, of unknown age."""
    house = House(hass)
    gateway_proxy = house.zigbee.gateway_proxy
    hass.data["zha"].gateway_proxy = None
    readers = XrayLinks(hass)
    readers.async_start()
    hass.data["zha"].gateway_proxy = gateway_proxy

    found = await readers.async_read()
    readers.async_stop()

    assert len(found.links) == _HOUSE_LINKS
    assert {link.measured for link in found.links} == {UNKNOWN}


def _listening(topology: Any) -> int:
    """Return how many listen to zigpy's topology: zigpy keeps no other count."""
    return len(topology._listeners)  # noqa: SLF001 # pylint: disable=protected-access


async def test_follows_the_entry(hass: HomeAssistant, links: XrayLinks) -> None:
    """Test listening starts and stops with ZHA loading and going."""
    house = House(hass)
    topology = house.zigbee.topology
    entry = house.zigbee.entry
    # Loaded after X-ray started following.
    assert _listening(topology) == 1

    entry.mock_state(hass, ConfigEntryState.NOT_LOADED)
    assert not _listening(topology)
    found = await links.async_read()
    assert [source.problem for source in found.sources] == [PROBLEM_NOT_LOADED]

    entry.mock_state(hass, ConfigEntryState.LOADED)
    assert _listening(topology) == 1


async def test_ticks_on_a_new_word_not_a_new_number(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a route changing ticks, a number that wobbles does not.

    A whole scan is one change: it waits a while for the next router.
    """
    ticks: list[set[str]] = []
    listen(hass, SIGNAL_XRAY_LINKS_CHANGED, ticks.append)
    house = House(hass)
    zigbee = house.zigbee
    # Loaded before X-ray started following, like at Home Assistant's start.
    stop = await async_setup_xray_links(hass)

    async def settle() -> None:
        freezer.tick(_PAST_COMPARE)
        async_fire_time_changed(hass)
        await hass.async_block_till_done()

    # What it knows when it starts is no change.
    await settle()
    assert not ticks

    # Weak at 40, weak at 42.
    sensor_row = zigbee.topology.neighbors[zigbee.devices[HALLWAY_PLUG].ieee][-1]
    sensor_row.lqi = 42
    zigbee.scanned(HALLWAY_PLUG)
    await settle()
    assert not ticks

    # Medium at 140: the sensor and its parent.
    sensor_row.lqi = 140
    zigbee.scanned(HALLWAY_PLUG)
    zigbee.scanned(KITCHEN_PLUG)
    await settle()
    assert ticks == [{house.sensor, house.hallway}]

    # A link only heard counts too: weak at 60, medium at 150.
    stranger_row = zigbee.topology.neighbors[zigbee.devices[KITCHEN_PLUG].ieee][-1]
    stranger_row.lqi = 150
    zigbee.scanned(KITCHEN_PLUG)
    await settle()
    assert ticks[1:] == [{house.kitchen}]
    stop()


async def test_ticks_when_who_leans_on_a_route_changes(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a route that carries less ticks, though nothing of it changed.

    The hallway plug finds its own way to the coordinator. The kitchen
    plug's route is the same, but nobody leans on it any more: a page
    counts that on its line, so it has to ask again.
    """
    ticks: list[set[str]] = []
    listen(hass, SIGNAL_XRAY_LINKS_CHANGED, ticks.append)
    house = House(hass)
    zigbee = house.zigbee
    stop = await async_setup_xray_links(hass)

    async def settle() -> None:
        freezer.tick(_PAST_COMPARE)
        async_fire_time_changed(hass)
        await hass.async_block_till_done()

    async def leaning() -> dict[tuple[str, str], list[str]]:
        readers = async_get_links(hass)
        assert readers is not None
        model = async_read_model(hass, await async_integration_names(hass))
        answer = links_answer(model, await readers.async_read())
        return {
            (link["from_node"], link["to_node"]): link["behind"]
            for link in answer["links"]
            if link["uses"]
        }

    await settle()
    assert (await leaning())[KITCHEN_PLUG, COORDINATOR] == [
        house.kitchen,
        house.sensor,
        house.hallway,
    ]

    zigbee.topology.routes[t.EUI64.convert(HALLWAY_PLUG)].clear()
    zigbee.hears(HALLWAY_PLUG, COORDINATOR, 200, kind="coordinator")
    zigbee.routes_home(HALLWAY_PLUG, 0x0000)
    zigbee.scanned(HALLWAY_PLUG)
    await settle()

    assert ticks
    assert (await leaning())[KITCHEN_PLUG, COORDINATOR] == [house.kitchen]
    stop()


async def test_ticks_when_a_route_turns_out_sure(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a route worked out from hearing that a table then confirms ticks.

    Same ends, same strength: only how it is known changed, and a page
    says "probably" for the one and not the other.
    """
    ticks: list[set[str]] = []
    listen(hass, SIGNAL_XRAY_LINKS_CHANGED, ticks.append)
    zigbee = Zigbee(hass)
    plug = zigbee.add(KITCHEN_PLUG, 0x1A1A, "router", "Kitchen plug")
    zigbee.hears(COORDINATOR, KITCHEN_PLUG, 230)
    stop = await async_setup_xray_links(hass)

    zigbee.routes_home(KITCHEN_PLUG, 0x0000)
    zigbee.scanned(KITCHEN_PLUG)
    freezer.tick(_PAST_COMPARE)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()
    stop()

    assert ticks == [{plug, zigbee.coordinator}]


async def test_a_change_right_after_the_start_ticks(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test what changes before the first comparison is a change too.

    What is loaded at the start is what a page reads right away: that is
    the baseline, not what is there a while later.
    """
    ticks: list[set[str]] = []
    listen(hass, SIGNAL_XRAY_LINKS_CHANGED, ticks.append)
    house = House(hass)
    zigbee = house.zigbee
    stop = await async_setup_xray_links(hass)

    sensor_row = zigbee.topology.neighbors[zigbee.devices[HALLWAY_PLUG].ieee][-1]
    sensor_row.lqi = 140
    zigbee.scanned(HALLWAY_PLUG)
    freezer.tick(_PAST_COMPARE)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()
    stop()

    assert ticks == [{house.sensor, house.hallway}]


async def test_ticks_when_a_network_comes_back_the_same(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a quick reload ticks, even with the same routes as before.

    In between, a page may have read it as not loaded.
    """
    ticks: list[set[str]] = []
    listen(hass, SIGNAL_XRAY_LINKS_CHANGED, ticks.append)
    house = House(hass)
    entry = house.zigbee.entry
    stop = await async_setup_xray_links(hass)

    entry.mock_state(hass, ConfigEntryState.NOT_LOADED)
    entry.mock_state(hass, ConfigEntryState.LOADED)
    freezer.tick(_PAST_COMPARE)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()
    stop()

    assert ticks == [{house.sensor, house.hallway, house.kitchen, house.coordinator}]


async def test_ticks_when_a_network_without_links_loads(
    hass: HomeAssistant,
    links: XrayLinks,  # noqa: ARG001 # pylint: disable=unused-argument
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a network that loads with no links yet still ticks.

    It is no longer "not loaded": a page says so.
    """
    ticks: list[set[str]] = []
    listen(hass, SIGNAL_XRAY_LINKS_CHANGED, ticks.append)
    zigbee = Zigbee(hass, loaded=False)

    zigbee.entry.mock_state(hass, ConfigEntryState.LOADED)
    freezer.tick(_PAST_COMPARE)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()

    assert ticks == [set()]


async def test_ticks_on_what_else_an_answer_says(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test every word an answer carries ticks when it changes, not only routes.

    Which end measured a route, how well a device's last message arrived,
    and a link between two nodes Home Assistant has no device for.
    """
    ticks: list[set[str]] = []
    listen(hass, SIGNAL_XRAY_LINKS_CHANGED, ticks.append)
    zigbee = Zigbee(hass)
    plug = zigbee.add(KITCHEN_PLUG, 0x1A1A, "router", "Kitchen plug", lqi=150)
    zigbee.add(STRANGER, 0xEEEE, "router", None)
    zigbee.add("00:12:4b:00:00:00:00:ef", 0xEFEF, "router", None)
    zigbee.hears(KITCHEN_PLUG, COORDINATOR, 150, kind="coordinator")
    zigbee.hears(STRANGER, "00:12:4b:00:00:00:00:ef", 60)
    stop = await async_setup_xray_links(hass)

    async def settle() -> None:
        freezer.tick(_PAST_COMPARE)
        async_fire_time_changed(hass)
        await hass.async_block_till_done()

    # Now the coordinator hears the plug too, as well: the same word.
    zigbee.hears(COORDINATOR, KITCHEN_PLUG, 160)
    zigbee.scanned(COORDINATOR)
    await settle()
    assert ticks == [{plug, zigbee.coordinator}]

    # Its last message arrived weakly.
    zigbee.devices[KITCHEN_PLUG].lqi = 40
    zigbee.scanned(KITCHEN_PLUG)
    await settle()
    assert ticks[1:] == [{plug}]

    # Two nodes without a device hear each other better.
    zigbee.topology.neighbors[t.EUI64.convert(STRANGER)][-1].lqi = 150
    zigbee.scanned(STRANGER)
    await settle()
    assert ticks[2:] == [set()]
    stop()


async def test_ticks_when_a_network_not_loaded_is_removed(
    hass: HomeAssistant,
    links: XrayLinks,  # noqa: ARG001 # pylint: disable=unused-argument
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a network that goes away for good ticks, also when not loaded.

    A page may show it as not loaded: it is not there at all any more.
    """
    ticks: list[set[str]] = []
    listen(hass, SIGNAL_XRAY_LINKS_CHANGED, ticks.append)
    zigbee = Zigbee(hass, loaded=False)

    await hass.config_entries.async_remove(zigbee.entry.entry_id)
    freezer.tick(_PAST_COMPARE)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()

    assert ticks == [set()]


async def test_a_change_while_a_read_waits_is_not_lost(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a change heard while a comparison waits on a slow read still ticks.

    The debouncer drops a call that comes due while one runs. A network
    whose read takes longer than the wait must not swallow the next change.
    """
    held = asyncio.Event()
    readers: list[LinkReader] = []

    class Slow(LinkReader):
        """A network that takes its time to answer."""

        domain = "slow"
        protocol = "thread"

        @override
        def async_start(self) -> None:
            """Be there to be told about a change."""
            readers.append(self)

        @override
        async def async_read(self) -> Found:
            """Answer, once let go."""
            await held.wait()
            return Found()

    monkeypatch.setitem(xray_links.READERS, "slow", Slow)
    ticks: list[set[str]] = []
    listen(hass, SIGNAL_XRAY_LINKS_CHANGED, ticks.append)
    house = House(hass)
    zigbee = house.zigbee
    slow = MockConfigEntry(domain="slow", title="Slow")
    slow.add_to_hass(hass)
    slow.mock_state(hass, ConfigEntryState.LOADED)
    held.set()
    stop = await async_setup_xray_links(hass)

    async def wait() -> None:
        freezer.tick(_PAST_COMPARE)
        async_fire_time_changed(hass)
        for _ in range(5):
            await asyncio.sleep(0)

    # The slow network changes, and its comparison waits on the read.
    held.clear()
    readers[-1].changed()
    await wait()

    # Meanwhile, the sensor is heard better, and that comes due too.
    sensor_row = zigbee.topology.neighbors[zigbee.devices[HALLWAY_PLUG].ieee][-1]
    sensor_row.lqi = 140
    zigbee.scanned(HALLWAY_PLUG)
    await wait()
    await wait()
    assert not ticks

    # The read answers; the sensor's change gets its comparison after all.
    held.set()
    await hass.async_block_till_done()
    freezer.tick(_PAST_COMPARE)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()
    stop()

    assert ticks == [{house.sensor, house.hallway}]


async def test_the_first_check_runs_alone(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a check that comes due while the first one waits runs after it.

    The first check at the start runs outside the debouncer's own timer. A
    change heard while it waits must not start a second one next to it.
    """
    held = asyncio.Event()
    readers: list[LinkReader] = []
    reading = 0
    most = 0

    class Slow(LinkReader):
        """A network that takes its time to answer."""

        domain = "slow"
        protocol = "thread"

        @override
        def async_start(self) -> None:
            """Be there to be told about a change."""
            readers.append(self)

        @override
        async def async_read(self) -> Found:
            """Answer, once let go, counting who reads at once."""
            nonlocal reading, most
            reading += 1
            most = max(most, reading)
            await held.wait()
            reading -= 1
            return Found()

    monkeypatch.setitem(xray_links.READERS, "slow", Slow)
    slow = MockConfigEntry(domain="slow", title="Slow")
    slow.add_to_hass(hass)
    slow.mock_state(hass, ConfigEntryState.LOADED)
    setup = hass.async_create_task(async_setup_xray_links(hass))
    for _ in range(5):
        await asyncio.sleep(0)

    # The first check waits on the read. A change comes due meanwhile.
    readers[-1].changed()
    freezer.tick(_PAST_COMPARE)
    async_fire_time_changed(hass)
    for _ in range(5):
        await asyncio.sleep(0)

    held.set()
    stop = await setup
    await hass.async_block_till_done()
    stop()

    assert most == 1


async def test_ticks_when_a_network_loads_later(
    hass: HomeAssistant,
    links: XrayLinks,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a network that loads after X-ray started ticks its links.

    A page may have drawn it as not loaded by then.
    """
    ticks: list[set[str]] = []
    listen(hass, SIGNAL_XRAY_LINKS_CHANGED, ticks.append)
    zigbee = Zigbee(hass, loaded=False)
    plug = zigbee.add(KITCHEN_PLUG, 0x1A1A, "router", "Kitchen plug")
    zigbee.hears(COORDINATOR, KITCHEN_PLUG, 230)
    found = await links.async_read()
    assert [source.problem for source in found.sources] == [PROBLEM_NOT_LOADED]

    zigbee.entry.mock_state(hass, ConfigEntryState.LOADED)
    freezer.tick(_PAST_COMPARE)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()

    assert ticks == [{plug, zigbee.coordinator}]


async def test_ticks_when_a_network_comes_back(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a network that goes and comes back ticks both times.

    Going takes its routes off the page. Coming back puts them on again,
    which is a change to what the page drew by then.
    """
    ticks: list[set[str]] = []
    listen(hass, SIGNAL_XRAY_LINKS_CHANGED, ticks.append)
    house = House(hass)
    entry = house.zigbee.entry
    stop = await async_setup_xray_links(hass)
    routed = {house.sensor, house.hallway, house.kitchen, house.coordinator}

    async def settle() -> None:
        freezer.tick(_PAST_COMPARE)
        async_fire_time_changed(hass)
        await hass.async_block_till_done()

    await settle()
    assert not ticks

    entry.mock_state(hass, ConfigEntryState.NOT_LOADED)
    await settle()
    assert ticks == [routed]

    entry.mock_state(hass, ConfigEntryState.LOADED)
    await settle()
    assert ticks == [routed, routed]
    stop()


async def test_a_signal_ticks_on_a_new_word(
    hass: HomeAssistant,
    links: XrayLinks,  # noqa: ARG001 # pylint: disable=unused-argument
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test how well a device's last message arrived ticks on a new word too."""
    ticks: list[set[str]] = []
    listen(hass, SIGNAL_XRAY_LINKS_CHANGED, ticks.append)
    house = House(hass)
    zigbee = house.zigbee

    async def settle() -> None:
        freezer.tick(_PAST_COMPARE)
        async_fire_time_changed(hass)
        await hass.async_block_till_done()

    # Loaded while X-ray follows: that ticks, and is not this test.
    await settle()
    ticks.clear()

    # Weak at 72, weak at 80.
    zigbee.devices[BEDROOM_SENSOR].lqi = 80
    zigbee.scanned(HALLWAY_PLUG)
    await settle()
    assert not ticks

    # Medium at 150: the sensor alone, its route did not change.
    zigbee.devices[BEDROOM_SENSOR].lqi = 150
    zigbee.scanned(HALLWAY_PLUG)
    await settle()
    assert ticks == [{house.sensor}]


# How a read can go, for a reader that answers what a test tells it.
_READ = "read"
_PROBLEM = "problem"
_ABSENT = "absent"


@pytest.mark.parametrize(
    "change",
    [
        (_READ, _PROBLEM, [set()]),
        (_PROBLEM, _READ, [set()]),
        (_ABSENT, _READ, [set()]),
        (_READ, _READ, []),
    ],
)
async def test_how_a_read_went_ticks_when_it_changes(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    freezer: FrozenDateTimeFactory,
    change: tuple[str, str, list[set[str]]],
) -> None:
    """Test a problem that comes or goes, or a network that comes, ticks alone.

    Nothing found either way: no link or signal changed, only how the read
    went. With no devices, for a page that says so.
    """
    outcome, after, ticks = change

    class Told(LinkReader):
        """A network that reads the way the test says."""

        domain = "told"
        protocol = "zigbee"

        @override
        async def async_read(self) -> Found:
            """Find nothing, have a problem, or have no network."""
            if outcome == _PROBLEM:
                raise CouldNotReadError(PROBLEM_COULD_NOT_READ)
            if outcome == _ABSENT:
                raise NothingHereError
            return Found()

    monkeypatch.setitem(xray_links.READERS, "told", Told)
    told = MockConfigEntry(domain="told", title="Told")
    told.add_to_hass(hass)
    told.mock_state(hass, ConfigEntryState.LOADED)
    heard: list[set[str]] = []
    listen(hass, SIGNAL_XRAY_LINKS_CHANGED, heard.append)

    readers = XrayLinks(hass)
    readers.async_start()
    await readers.async_note_start()
    outcome = after
    readers._async_note(told.entry_id)  # noqa: SLF001 # pylint: disable=protected-access
    freezer.tick(_PAST_COMPARE)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()
    readers.async_stop()
    told.mock_state(hass, ConfigEntryState.NOT_LOADED)

    assert heard == ticks


async def test_an_entry_without_a_network_is_left_out(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test a reader with no network in its entry is no network at all, unlogged."""

    class Empty(LinkReader):
        """A broker with nothing of its network on it."""

        domain = "empty"
        protocol = "zigbee"

        @override
        async def async_read(self) -> Found:
            """Find nothing of the network."""
            raise NothingHereError

    monkeypatch.setitem(xray_links.READERS, "empty", Empty)
    House(hass)
    empty = MockConfigEntry(domain="empty", title="Broker")
    empty.add_to_hass(hass)
    empty.mock_state(hass, ConfigEntryState.LOADED)

    readers = XrayLinks(hass)
    readers.async_start()
    found = await readers.async_read()
    readers.async_stop()
    empty.mock_state(hass, ConfigEntryState.NOT_LOADED)

    assert [source.integration for source in found.sources] == ["zha"]
    assert len(found.links) == _HOUSE_LINKS


async def test_an_entry_not_loaded_without_a_network_is_left_out(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test an entry not loaded is said so only when it holds the network."""

    class Sometimes(LinkReader):
        """A network some entries of its integration hold, and some do not."""

        domain = "sometimes"
        protocol = "zigbee"

        @override
        @classmethod
        def has_network(cls, hass: HomeAssistant, entry: ConfigEntry) -> bool:
            """Hold one by the entry's title, standing in for its registry."""
            return entry.title == "With"

    monkeypatch.setitem(xray_links.READERS, "sometimes", Sometimes)
    for title in ("With", "Without"):
        MockConfigEntry(domain="sometimes", title=title).add_to_hass(hass)

    readers = XrayLinks(hass)
    readers.async_start()
    found = await readers.async_read()
    readers.async_stop()

    assert [(source.title, source.problem) for source in found.sources] == [
        ("With", PROBLEM_NOT_LOADED)
    ]


async def test_a_reader_names_its_network(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test a reader's own title goes ahead of its entry's, problem or not."""

    class Named(LinkReader):
        """A network on an entry whose title is the broker's."""

        domain = "named"
        protocol = "zigbee"
        title = "Zigbee network"

        @override
        async def async_read(self) -> Found:
            """Find nothing in it yet."""
            return Found()

    monkeypatch.setitem(xray_links.READERS, "named", Named)
    named = MockConfigEntry(domain="named", title="Broker")
    named.add_to_hass(hass)
    unloaded = MockConfigEntry(domain="named", title="Broker")
    unloaded.add_to_hass(hass)
    named.mock_state(hass, ConfigEntryState.LOADED)

    readers = XrayLinks(hass)
    readers.async_start()
    found = await readers.async_read()
    readers.async_stop()
    named.mock_state(hass, ConfigEntryState.NOT_LOADED)

    assert [(source.title, source.problem) for source in found.sources] == [
        ("Zigbee network", None),
        ("Zigbee network", PROBLEM_NOT_LOADED),
    ]


async def test_xray_ticks_about_links(hass: HomeAssistant) -> None:
    """Test X-ray ticks `links` for a link that changed, keeping its model."""
    heard: list[list[str]] = []
    listen(hass, SIGNAL_XRAY_CHANGED, lambda changed, _areas: heard.append(changed))
    xray = Xray(hass)

    xray.async_links_changed({"device"})
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=2))
    await hass.async_block_till_done()
    xray.async_stop()

    assert heard == [[CHANGED_LINKS]]


def test_strength_in_words() -> None:
    """Test Zigbee's link quality turns into the words of its table."""
    assert [ZIGBEE_LQI.word(lqi) for lqi in (255, 201, 200, 101, 100, 1, 0)] == [
        STRONG,
        STRONG,
        MEDIUM,
        MEDIUM,
        WEAK,
        WEAK,
        NONE,
    ]
    assert ZIGBEE_LQI.word(None) is None


def test_older() -> None:
    """Test what rests on two measurements is as old as the oldest."""
    now = dt_util.utcnow()
    before = now - timedelta(hours=1)
    assert older(Measured(now, exact=True), Measured(before, exact=False)) == Measured(
        before, exact=False
    )
    assert older(Measured(now, exact=True), Measured(now, exact=False)) == Measured(
        now, exact=False
    )
    assert older(Measured(now, exact=True), Measured(None, exact=False)).at is None


def test_older_is_exact_only_when_both_are() -> None:
    """Test a later "at least" makes the older moment "at least" too.

    Measured at some moment or before may be older than an exact one: what
    rests on both is at least as old as the earlier moment, no more exact.
    """
    now = dt_util.utcnow()
    before = now - timedelta(hours=2)
    exact_before = Measured(before, exact=True)
    at_most_now = Measured(now, exact=False)

    assert older(exact_before, at_most_now) == Measured(before, exact=False)
    assert older(at_most_now, exact_before) == Measured(before, exact=False)
    assert older(exact_before, Measured(now, exact=True)) == exact_before
    assert older(Measured(now, exact=True), exact_before) == exact_before


async def test_links_of_a_thing(hass: HomeAssistant) -> None:
    """Test the links of a device, and its route through a twin."""
    house = House(hass)
    readers = XrayLinks(hass)
    readers.async_start()
    found = await readers.async_read()
    readers.async_stop()

    assert {
        (link.from_device, link.to_device)
        for link in links_of(found.links, [house.kitchen or ""])
    } == {
        (house.hallway, house.kitchen),
        (house.kitchen, house.coordinator),
        (None, house.kitchen),
    }
    # A twin without a route of its own goes through the one with.
    route = route_of(found.links, ["twin", house.sensor or ""])
    assert route[0].from_device == house.sensor


def test_every_problem_has_its_sentence() -> None:
    """Test the panel has a sentence for every reason a network could not be read."""
    translations = json.loads(
        (
            Path(__file__).parents[3] / "custom_components/spook/translations/en.json"
        ).read_text()
    )
    problems = translations["config_panel"]["xray"]["links"]["problems"]
    assert set(problems) == set(PROBLEMS)


@pytest.mark.parametrize(
    ("path", "premise"),
    [
        # Where ZHA keeps its gateway proxy, and what is on it.
        (
            ("zha", "helpers.py"),
            "    gateway_proxy: ZHAGatewayProxy | None = dataclasses.field(default=None)\n",
        ),
        (
            ("zha", "helpers.py"),
            "        self.device_proxies: dict[EUI64, ZHADeviceProxy] = {}\n",
        ),
        # Where ZHA's own command reads the topology, and how it names a device.
        (
            ("zha", "helpers.py"),
            "topology = self.gateway_proxy.gateway.application_controller.topology\n",
        ),
        (
            ("zha", "helpers.py"),
            "for neighbor in topology.neighbors[self.device.ieee]\n",
        ),
        (("zha", "helpers.py"), "for route in topology.routes[self.device.ieee]\n"),
        (("zha", "helpers.py"), "identifiers={(DOMAIN, str(zha_device.ieee))},\n"),
        (("zha", "helpers.py"), "ATTR_LAST_SEEN: info.last_seen,\n"),
    ],
)
def test_home_assistant_keeps_them_where_spook_reads(
    path: tuple[str, str], premise: str
) -> None:
    """Test the installed Home Assistant still has what the reader rests on."""
    assert premise in _COMPONENTS.joinpath(*path).read_text()


def test_zigpy_is_the_one_home_assistant_runs() -> None:
    """Test the zigpy the tests build with is the one Home Assistant's ZHA uses.

    Home Assistant pins `zha`, and `zha` pins `zigpy`. When Home Assistant
    moves to another `zha`, check the reader against its zigpy, then pin
    `zha` in `pyproject.toml`. The daily check against Home Assistant's
    development branch installs the one that branch pins, so the reader is
    tested against it before it ships.
    """
    manifest = json.loads(_COMPONENTS.joinpath("zha", "manifest.json").read_text())
    assert f"zha=={version('zha')}" in manifest["requirements"], (
        "Home Assistant moved to another zha: check X-ray's Zigbee reader "
        "against the zigpy it pins, and pin that one."
    )
    assert f"zigpy=={version('zigpy')}" in (requires("zha") or [])


def test_measured_as_an_answer() -> None:
    """Test a moment reads the same as since when a device is not reachable."""
    now = dt_util.utcnow()
    assert Measured(now, exact=True).as_dict() == {
        "at": now.isoformat(),
        "exact": True,
    }


def test_identifiers_of_reads_two_parts_of_any_shape() -> None:
    """Test the identifiers of one part are left out, of three cut to two."""
    assert sorted(
        identifiers_of(
            [
                ("hue", "kitchen-lamp"),
                ("homekit", "entry", "homekit.bridge"),
                ("weatherflow_forecast",),
                ["mqtt", "zigbee2mqtt_bridge_0x00124b0012345678"],
            ]
        )
    ) == [
        ("homekit", "entry"),
        ("hue", "kitchen-lamp"),
        ("mqtt", "zigbee2mqtt_bridge_0x00124b0012345678"),
    ]
