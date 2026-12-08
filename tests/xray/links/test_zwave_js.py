"""Tests for the Z-Wave links Z-Wave JS knows of.

Home Assistant's own Z-Wave JS integration, set up for real on a made-up
client, with the library's real models on top: see `zwave_network.py`.
Each route is what Z-Wave JS sends in a node's statistics, and changes the
way it does: by a `statistics updated` event through the driver.
"""

# The fixtures of the network are found by pytest where they are imported.
# pylint: disable=redefined-outer-name,unused-import
from __future__ import annotations

from datetime import UTC, datetime, timedelta
from importlib.metadata import version
import json
from pathlib import Path
from typing import TYPE_CHECKING, Any, get_type_hints

from pytest_homeassistant.common import async_fire_time_changed
from zwave_js_server.const import RssiError
from zwave_js_server.event import Event
from zwave_js_server.model.node.statistics import NodeStatisticsDataType
from zwave_js_server.model.statistics import RouteStatisticsDataType

from homeassistant import const as ha_const
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.util import dt as dt_util
import pytest

from custom_components.spook.xray.links import (
    SIGNAL_XRAY_LINKS_CHANGED,
    XrayLinks,
    async_setup_xray_links,
)
from custom_components.spook.xray.links.link import (
    KNOWN_HEARING,
    KNOWN_ROUTE_TABLE,
    KNOWN_TRIED,
    MEDIUM,
    NONE,
    PROBLEM_COULD_NOT_READ,
    STRONG,
    UNKNOWN,
    WEAK,
    Links,
    Measured,
    route_known,
    route_of,
)
from custom_components.spook.xray.links.zwave_js import _RSSI_MARKERS, ZWAVE_RSSI
from tests.xray.links.zwave_network import (  # noqa: F401
    ASLEEP,
    HOME_ID,
    QUIET_STATISTICS,
    FakeServer,
    device_id,
    make_network,
    node_state,
    server,
    set_node,
)

if TYPE_CHECKING:
    from collections.abc import AsyncIterator, Awaitable, Callable

    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.common import MockConfigEntry

    from homeassistant.core import HomeAssistant

STICK, LOCK, LIGHT, SENSOR = 1, 2, 3, 4

LAST_SEEN = datetime(2026, 12, 4, 8, 0, tzinfo=UTC)

# Past the wait before a change of links is compared.
_PAST_COMPARE = timedelta(seconds=31)

_COMPONENTS = Path(ha_const.__file__).parent / "components"


def route(
    *repeaters: int,
    rssi: int | None = None,
    heard: list[int] | None = None,
    failed: tuple[int, int] | None = None,
) -> dict[str, Any]:
    """Return a route the way Z-Wave JS sends it, at 100 kbit/s."""
    data: dict[str, Any] = {"protocolDataRate": 3, "repeaters": list(repeaters)}
    if rssi is not None:
        data["rssi"] = rssi
    if heard is not None:
        data["repeaterRSSI"] = heard
    if failed is not None:
        data["routeFailedBetween"] = list(failed)
    return data


def statistics(**more: Any) -> dict[str, Any]:
    """Return a node's statistics: quiet, and what the test adds."""
    return {**QUIET_STATISTICS, **more}


def send(entry: MockConfigEntry, node_id: int, **more: Any) -> None:
    """Have Z-Wave JS tell new statistics of a node, the way it does."""
    entry.runtime_data.client.driver.receive_event(
        Event(
            "statistics updated",
            {
                "source": "node",
                "event": "statistics updated",
                "nodeId": node_id,
                "statistics": statistics(**more),
            },
        )
    )


def add_node(entry: MockConfigEntry, node_id: int, **more: Any) -> None:
    """Have a node join the network, with the statistics Z-Wave JS gives it."""
    entry.runtime_data.client.driver.receive_event(
        Event(
            "node added",
            {
                "source": "controller",
                "event": "node added",
                "node": {**node_state(node_id), "statistics": statistics(**more)},
                "result": {},
            },
        )
    )


@pytest.fixture
async def network(
    make_network: Callable[..., Awaitable[MockConfigEntry]],  # noqa: F811
) -> MockConfigEntry:
    """Set up a Z-Wave network with a house in it.

    The light hears the stick well, straight, and so does the lock. The
    garden sensor sleeps, and goes over the lock and the light, while the
    lock itself goes home straight: a route of its own.
    """
    entry = await make_network()
    set_node(
        entry,
        LIGHT,
        lastSeen=LAST_SEEN.isoformat(),
        statistics=statistics(lwr=route(rssi=-60), rssi=-61),
    )
    set_node(
        entry,
        LOCK,
        lastSeen=LAST_SEEN.isoformat(),
        statistics=statistics(lwr=route(rssi=-65)),
    )
    set_node(
        entry,
        SENSOR,
        canSleep=True,
        lastSeen=LAST_SEEN.isoformat(),
        statistics=statistics(lwr=route(LIGHT, LOCK, rssi=-62, heard=[-70, -95])),
    )
    return entry


@pytest.fixture
async def readers(
    hass: HomeAssistant, network: MockConfigEntry
) -> AsyncIterator[XrayLinks]:
    """Follow the links the way Spook does, and stop after."""
    _ = network
    readers = XrayLinks(hass)
    readers.async_start()
    yield readers
    readers.async_stop()


def _route(found: Links, hass: HomeAssistant, node_id: int) -> list[tuple[int, int]]:
    """Return the route of a node, as the node IDs of each hop."""
    return [
        (int(link.from_node), int(link.to_node))
        for link in route_of(found.links, [device_id(hass, node_id)])
    ]


async def test_each_route_is_its_own(
    hass: HomeAssistant, network: MockConfigEntry, readers: XrayLinks
) -> None:
    """Test a route is followed by its own hops, never the repeater's own route.

    The sensor goes over the lock and the light. The lock itself goes
    straight: two routes, each whole, never the sensor to the lock and the
    lock straight home.
    """
    found = await readers.async_read()

    assert _route(found, hass, SENSOR) == [
        (SENSOR, LOCK),
        (LOCK, LIGHT),
        (LIGHT, STICK),
    ]
    assert _route(found, hass, LOCK) == [(LOCK, STICK)]
    assert _route(found, hass, LIGHT) == [(LIGHT, STICK)]

    sensor = route_of(found.links, [device_id(hass, SENSOR)])
    assert [(link.strength, link.value, link.unit) for link in sensor] == [
        (WEAK, -95, "dBm"),
        (STRONG, -70, "dBm"),
        (STRONG, -62, "dBm"),
    ]
    assert [link.heard_by for link in sensor] == ["to", "to", "to"]
    assert {link.known_from for link in sensor} == {KNOWN_ROUTE_TABLE}
    assert {link.route_for for link in sensor} == {str(SENSOR)}
    assert {link.entry_id for link in sensor} == {network.entry_id}
    assert [link.sleeps for link in sensor] == [True, False, False]
    assert [link.to_home for link in sensor] == [False, False, True]
    assert [link.to_device for link in sensor] == [
        device_id(hass, LOCK),
        device_id(hass, LIGHT),
        device_id(hass, STICK),
    ]
    assert route_known(sensor)

    # The light to the stick, on two routes: two links, each its own number.
    light_to_stick = sorted(
        (link.route_for, link.value)
        for link in found.links
        if (link.from_node, link.to_node) == (str(LIGHT), str(STICK))
    )
    assert light_to_stick == [(str(LIGHT), -60), (str(SENSOR), -62)]


async def test_how_well_the_stick_hears_each_node(readers: XrayLinks) -> None:
    """Test a signal is the stick's running average, at least as old as its last word."""
    found = await readers.async_read()

    (signal,) = found.signals
    assert (signal.node, signal.strength, signal.value, signal.unit) == (
        str(LIGHT),
        STRONG,
        -61,
        "dBm",
    )
    assert signal.rssi == signal.value
    assert signal.measured == Measured(LAST_SEEN, exact=False)


@pytest.mark.parametrize("marker", sorted(_RSSI_MARKERS))
async def test_an_rssi_that_is_no_number(
    network: MockConfigEntry, readers: XrayLinks, marker: int
) -> None:
    """Test a marker for no number is never a number, nor a word."""
    set_node(
        network,
        LOCK,
        statistics=statistics(
            lwr=route(LIGHT, rssi=marker, heard=[marker]), rssi=marker
        ),
    )
    found = await readers.async_read()

    hops = [link for link in found.links if link.route_for == str(LOCK)]
    assert [(link.strength, link.value, link.unit, link.heard_by) for link in hops] == [
        (None, None, None, None),
        (None, None, None, None),
    ]
    assert str(LOCK) not in {signal.node for signal in found.signals}


def _tried(found: Links) -> list[tuple[str, str, str | None]]:
    """Return the links a message was tried over, with whose message it was."""
    return [
        (link.from_node, link.to_node, link.route_for)
        for link in found.links
        if link.known_from == KNOWN_TRIED
    ]


async def test_arrived_after_a_try_that_failed(
    hass: HomeAssistant,
    network: MockConfigEntry,
    readers: XrayLinks,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a message that got through on a later try keeps its route whole.

    The stick tried over the light and the lock first, and that broke
    between the two. It got through over the light alone. The link it broke
    at is no hop of that route: a link of its own, tried, and failed there.
    """
    freezer.tick(timedelta(minutes=5))
    send(
        network,
        SENSOR,
        commandsTX=1,
        lwr=route(LIGHT, rssi=-62, heard=[-70], failed=(LIGHT, LOCK)),
    )
    found = await readers.async_read()

    sensor = route_of(found.links, [device_id(hass, SENSOR)])
    assert [(link.strength, link.value) for link in sensor] == [
        (STRONG, -70),
        (STRONG, -62),
    ]
    (tried,) = [link for link in found.links if link.known_from == KNOWN_TRIED]
    assert (tried.from_node, tried.to_node, tried.route_for) == (
        str(LOCK),
        str(LIGHT),
        str(SENSOR),
    )
    assert (tried.uses, tried.strength, tried.value, tried.heard_by) == (
        False,
        NONE,
        None,
        None,
    )
    assert tried.measured == Measured(dt_util.utcnow(), exact=True)


async def test_arrived_over_a_link_a_try_failed_at(
    hass: HomeAssistant, network: MockConfigEntry, readers: XrayLinks
) -> None:
    """Test a route that got through over the link an earlier try broke at.

    The route that worked over the same two nodes is the newer word: the
    failure goes, the number stays.
    """
    send(
        network,
        SENSOR,
        commandsTX=1,
        lwr=route(LIGHT, LOCK, rssi=-62, heard=[-70, -95], failed=(LOCK, SENSOR)),
    )
    found = await readers.async_read()

    sensor = route_of(found.links, [device_id(hass, SENSOR)])
    assert [(link.strength, link.value) for link in sensor] == [
        (WEAK, -95),
        (STRONG, -70),
        (STRONG, -62),
    ]
    assert _tried(found) == []


async def test_a_message_that_did_not_get_through(
    hass: HomeAssistant,
    network: MockConfigEntry,
    readers: XrayLinks,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a message that did not arrive leaves no route, only what was tried.

    The stick names the hop it broke at. Without an acknowledgement, Z-Wave
    JS keeps the stick's number of the route before: none of the tried
    route's. The counter comes a quarter of a second before the route, the
    way Z-Wave JS sends its statistics.
    """
    freezer.tick(timedelta(minutes=5))
    send(network, SENSOR, commandsDroppedTX=1, lwr=route(LIGHT, LOCK, rssi=-62))
    send(
        network,
        SENSOR,
        commandsDroppedTX=1,
        lwr=route(LIGHT, LOCK, rssi=-62, failed=(LOCK, SENSOR)),
    )
    found = await readers.async_read()

    sensor = route_of(found.links, [device_id(hass, SENSOR)])
    assert sensor == []
    assert not route_known(sensor)
    tried = [link for link in found.links if link.route_for == str(SENSOR)]
    assert {
        (link.from_node, link.to_node, link.strength, link.value) for link in tried
    } == {
        (str(SENSOR), str(LOCK), NONE, None),
        (str(LOCK), str(LIGHT), None, None),
        (str(LIGHT), str(STICK), None, None),
    }
    assert {(link.uses, link.known_from) for link in tried} == {(False, KNOWN_TRIED)}
    assert {link.measured for link in tried} == {Measured(dt_util.utcnow(), exact=True)}

    # Broke at a link that is no hop of the route it tried last: that one.
    send(
        network,
        SENSOR,
        commandsDroppedTX=2,
        lwr=route(LIGHT, rssi=-62, failed=(LIGHT, LOCK)),
    )
    found = await readers.async_read()
    assert {
        (link.from_node, link.to_node, link.strength)
        for link in found.links
        if link.route_for == str(SENSOR)
    } == {
        (str(SENSOR), str(LIGHT), None),
        (str(LIGHT), str(STICK), None),
        (str(LOCK), str(LIGHT), NONE),
    }

    # Over a repeater, and the stick says nothing: nobody knows where.
    send(network, SENSOR, commandsDroppedTX=3, lwr=route(LIGHT, rssi=-62))
    found = await readers.async_read()
    assert {link.strength for link in found.links if link.route_for == str(SENSOR)} == {
        None
    }


async def test_a_message_straight_to_the_stick_that_did_not_get_through(
    hass: HomeAssistant, network: MockConfigEntry, readers: XrayLinks
) -> None:
    """Test a try straight to the stick broke at its only hop."""
    send(network, LIGHT, commandsDroppedTX=1, lwr=route(rssi=-60))
    found = await readers.async_read()

    assert route_of(found.links, [device_id(hass, LIGHT)]) == []
    (tried,) = [link for link in found.links if link.route_for == str(LIGHT)]
    assert (tried.known_from, tried.strength, tried.value) == (KNOWN_TRIED, NONE, None)


async def test_a_dead_node_before_any_message(
    hass: HomeAssistant, network: MockConfigEntry, readers: XrayLinks
) -> None:
    """Test a node presumed dead: its last message did not arrive.

    Before X-ray saw a message, the status says. No route, the number is
    one kept from before, and what was tried is newer than its last word:
    nobody knows how old.
    """
    set_node(
        network,
        LIGHT,
        status=3,
        lastSeen=LAST_SEEN.isoformat(),
        statistics=statistics(lwr=route(rssi=-60)),
    )
    found = await readers.async_read()

    assert route_of(found.links, [device_id(hass, LIGHT)]) == []
    (tried,) = [link for link in found.links if link.route_for == str(LIGHT)]
    assert (tried.known_from, tried.strength, tried.value, tried.measured) == (
        KNOWN_TRIED,
        NONE,
        None,
        UNKNOWN,
    )


async def test_both_counters_moved(
    hass: HomeAssistant, network: MockConfigEntry, readers: XrayLinks
) -> None:
    """Test two messages in one go: the counters do not say, the status does."""
    send(network, LIGHT, commandsTX=1, commandsDroppedTX=1, lwr=route(rssi=-58))
    found = await readers.async_read()

    (light,) = route_of(found.links, [device_id(hass, LIGHT)])
    assert (light.strength, light.value) == (STRONG, -58)


async def test_a_long_range_node(
    hass: HomeAssistant, network: MockConfigEntry, readers: XrayLinks
) -> None:
    """Test a Long Range node talks straight to the stick: one hop, as given."""
    set_node(
        network,
        SENSOR,
        protocol=1,
        statistics=statistics(lwr={"protocolDataRate": 4, "repeaters": []}),
    )
    found = await readers.async_read()

    (hop,) = route_of(found.links, [device_id(hass, SENSOR)])
    assert (hop.from_node, hop.to_node, hop.to_home) == (str(SENSOR), str(STICK), True)
    assert (hop.strength, hop.value) == (None, None)


async def test_the_route_before_only_hears(
    hass: HomeAssistant, network: MockConfigEntry, readers: XrayLinks
) -> None:
    """Test the route before the last: a link only where a repeater heard it.

    Got through or not, nobody can say any more, and the stick's number may
    be one kept from a route before that. A hop a repeater heard the
    acknowledgement over carried one. Once per pair, and not a pair a route
    already has: the lock and the sensor are on the sensor's own route. At
    least as old as the last route.
    """
    set_node(
        network,
        LOCK,
        lastSeen=LAST_SEEN.isoformat(),
        statistics=statistics(
            lwr=route(LIGHT, rssi=-65, heard=[-80]),
            nlwr=route(LIGHT, SENSOR, rssi=-90, heard=[-85, -80]),
        ),
    )
    found = await readers.async_read()

    hearing = [link for link in found.links if not link.uses]
    assert [(link.from_node, link.to_node) for link in hearing] == [
        (str(SENSOR), str(LIGHT))
    ]
    assert {link.known_from for link in hearing} == {KNOWN_HEARING}
    assert {link.route_for for link in hearing} == {None}
    assert [(link.strength, link.value) for link in hearing] == [(WEAK, -85)]
    assert {link.measured for link in hearing} == {Measured(LAST_SEEN, exact=False)}
    assert _route(found, hass, LOCK) == [(LOCK, LIGHT), (LIGHT, STICK)]

    # Where a try broke, nobody hears anybody.
    set_node(
        network,
        LOCK,
        statistics=statistics(
            lwr=route(LIGHT, rssi=-65, heard=[-80]),
            nlwr=route(LIGHT, SENSOR, heard=[-85, -80], failed=(LIGHT, SENSOR)),
        ),
    )
    found = await readers.async_read()
    assert [link for link in found.links if not link.uses] == []


async def test_the_route_before_of_a_node_that_sleeps(
    network: MockConfigEntry, readers: XrayLinks
) -> None:
    """Test a hop the route before heard a sleeping node over says it sleeps."""
    set_node(
        network,
        SENSOR,
        canSleep=True,
        statistics=statistics(
            lwr=route(LIGHT, LOCK, rssi=-62, heard=[-70, -95]),
            nlwr=route(9, rssi=-60, heard=[-75]),
        ),
    )
    found = await readers.async_read()

    (heard,) = [link for link in found.links if link.to_node == "9"]
    assert (heard.from_node, heard.known_from, heard.sleeps) == (
        str(SENSOR),
        KNOWN_HEARING,
        True,
    )


async def test_how_old_a_route_is(
    network: MockConfigEntry, readers: XrayLinks, freezer: FrozenDateTimeFactory
) -> None:
    """Test a route is exact from a message out, at least its last word before.

    A message in moves no route: it stays as old as it was.
    """
    found = await readers.async_read()
    assert {link.measured for link in found.links} == {Measured(LAST_SEEN, exact=False)}

    freezer.tick(timedelta(minutes=5))
    sent = dt_util.utcnow()
    send(network, LIGHT, commandsTX=1, lwr=route(rssi=-60))

    freezer.tick(timedelta(minutes=5))
    send(network, LIGHT, commandsTX=1, commandsRX=1, lwr=route(rssi=-60))

    found = await readers.async_read()
    light = [link for link in found.links if link.route_for == str(LIGHT)]
    assert [link.measured for link in light] == [Measured(sent, exact=True)]
    lock = [link for link in found.links if link.route_for == str(LOCK)]
    assert {link.measured for link in lock} == {Measured(LAST_SEEN, exact=False)}


async def test_a_node_nobody_saw(network: MockConfigEntry, readers: XrayLinks) -> None:
    """Test a route of a node without a last word: nobody knows when."""
    add_node(network, 5, lwr=route(rssi=-60))
    found = await readers.async_read()

    (new,) = [link for link in found.links if link.route_for == "5"]
    assert new.measured == UNKNOWN


async def test_a_failure_the_route_did_not_move_with(
    network: MockConfigEntry,
    readers: XrayLinks,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a failure without a new route is no new measurement of the old one.

    The light's message got through straight, then one did not, and the
    route Z-Wave JS tells stayed the same: maybe never tried at all. It did
    not get through, and nobody knows since when its route is that.
    """
    send(network, LIGHT, commandsTX=1, lwr=route(rssi=-60))
    freezer.tick(timedelta(minutes=5))
    send(network, LIGHT, commandsTX=1, commandsDroppedTX=1, lwr=route(rssi=-60))
    found = await readers.async_read()

    (light,) = [link for link in found.links if link.route_for == str(LIGHT)]
    assert (light.uses, light.known_from) == (False, KNOWN_TRIED)
    assert light.measured == UNKNOWN


async def test_a_failure_keeps_who_sleeps(
    network: MockConfigEntry, readers: XrayLinks
) -> None:
    """Test a sleeping node's message that did not get through still sleeps."""
    send(
        network,
        SENSOR,
        commandsDroppedTX=1,
        lwr=route(LIGHT, LOCK, rssi=-62, failed=(LOCK, SENSOR)),
    )
    found = await readers.async_read()

    own = [link for link in found.links if link.route_for == str(SENSOR)]
    assert {(link.from_node, link.sleeps) for link in own} == {
        (str(SENSOR), True),
        (str(LOCK), False),
        (str(LIGHT), False),
    }


async def test_a_first_route_after_a_failure_told_apart(
    network: MockConfigEntry, readers: XrayLinks
) -> None:
    """Test a failure told before a node's first route still counts for it.

    Z-Wave JS counts the failed message and sets the route in two updates of
    the statistics. A node that sleeps is not marked dead by a failure, so
    only the counter says this one did not get through.
    """
    add_node(network, 5)
    set_node(network, 5, canSleep=True, status=ASLEEP)
    send(network, 5, commandsDroppedTX=1)
    send(network, 5, commandsDroppedTX=1, lwr=route(LIGHT, rssi=-60, failed=(LIGHT, 5)))
    found = await readers.async_read()

    own = [link for link in found.links if link.route_for == "5"]
    assert own
    assert not [link for link in own if link.uses]
    assert {link.known_from for link in own} == {KNOWN_TRIED}


async def test_a_node_that_says_little_or_odd_things(
    hass: HomeAssistant, network: MockConfigEntry, readers: XrayLinks
) -> None:
    """Test a node mid-interview, or a route that reads oddly, takes no one down.

    The odd route is left out. The rest of the network reads.
    """
    driver = network.runtime_data.client.driver
    driver.receive_event(
        Event(
            "node added",
            {
                "source": "controller",
                "event": "node added",
                "node": node_state(5),
                "result": {},
            },
        )
    )
    set_node(
        network,
        LOCK,
        statistics=statistics(
            lwr={"protocolDataRate": 3, "repeaters": ["three"], "rssi": -60},
            nlwr={"protocolDataRate": 3, "repeaters": [], "repeaterRSSI": 5},
        ),
    )
    found = await readers.async_read()

    assert [source.problem for source in found.sources] == [None]
    assert {link.route_for for link in found.links} == {str(LIGHT), str(SENSOR)}
    assert _route(found, hass, SENSOR) == [
        (SENSOR, LOCK),
        (LOCK, LIGHT),
        (LIGHT, STICK),
    ]


async def test_a_repeater_that_left(
    hass: HomeAssistant, network: MockConfigEntry, readers: XrayLinks
) -> None:
    """Test a repeater Home Assistant has no device for is there by its node ID."""
    set_node(
        network,
        LOCK,
        statistics=statistics(lwr=route(9, rssi=-65, heard=[-80])),
    )
    found = await readers.async_read()

    lock = route_of(found.links, [device_id(hass, LOCK)])
    assert [(link.from_node, link.to_node) for link in lock] == [("2", "9"), ("9", "1")]
    assert [(link.from_device, link.to_device) for link in lock] == [
        (device_id(hass, LOCK), None),
        (None, device_id(hass, STICK)),
    ]


async def test_ticks_on_a_new_route_not_a_new_number(
    hass: HomeAssistant, network: MockConfigEntry, freezer: FrozenDateTimeFactory
) -> None:
    """Test a new route, or a new word, ticks once. A number that wobbles does not."""
    ticks: list[set[str]] = []
    async_dispatcher_connect(hass, SIGNAL_XRAY_LINKS_CHANGED, ticks.append)
    stop = await async_setup_xray_links(hass)

    async def settle() -> None:
        freezer.tick(_PAST_COMPARE)
        async_fire_time_changed(hass)
        await hass.async_block_till_done()

    await settle()
    assert not ticks

    # Strong at -60, strong at -58, and its signal strong at -61, then -59.
    send(network, LIGHT, commandsTX=1, lwr=route(rssi=-58), rssi=-59)
    await settle()
    assert not ticks

    # The lock goes over the light now.
    send(network, LOCK, commandsTX=1, lwr=route(LIGHT, rssi=-60, heard=[-70]))
    await settle()
    stop()

    assert ticks == [
        {device_id(hass, LOCK), device_id(hass, LIGHT), device_id(hass, STICK)}
    ]


async def test_ticks_when_a_route_stops_and_starts_working(
    hass: HomeAssistant, network: MockConfigEntry, freezer: FrozenDateTimeFactory
) -> None:
    """Test a route that stops working ticks once, and once when it works again."""
    ticks: list[set[str]] = []
    async_dispatcher_connect(hass, SIGNAL_XRAY_LINKS_CHANGED, ticks.append)
    stop = await async_setup_xray_links(hass)

    async def settle() -> None:
        freezer.tick(_PAST_COMPARE)
        async_fire_time_changed(hass)
        await hass.async_block_till_done()

    await settle()

    send(network, LIGHT, commandsDroppedTX=1, lwr=route(rssi=-60))
    await settle()
    assert ticks == [{device_id(hass, LIGHT), device_id(hass, STICK)}]

    send(network, LIGHT, commandsTX=1, commandsDroppedTX=1, lwr=route(rssi=-60))
    await settle()
    stop()

    assert ticks == [{device_id(hass, LIGHT), device_id(hass, STICK)}] * 2


async def test_ticks_for_whose_route_a_hop_is_on(
    hass: HomeAssistant, network: MockConfigEntry, freezer: FrozenDateTimeFactory
) -> None:
    """Test a hop halfway a route that changes ticks for the node it is the route of.

    The light hears the lock badly now, on the garden sensor's route: the
    sensor's way home changed, not only the light's and the lock's.
    """
    ticks: list[set[str]] = []
    async_dispatcher_connect(hass, SIGNAL_XRAY_LINKS_CHANGED, ticks.append)
    stop = await async_setup_xray_links(hass)

    async def settle() -> None:
        freezer.tick(_PAST_COMPARE)
        async_fire_time_changed(hass)
        await hass.async_block_till_done()

    await settle()

    send(
        network,
        SENSOR,
        commandsTX=1,
        lwr=route(LIGHT, LOCK, rssi=-62, heard=[-90, -95]),
    )
    await settle()
    stop()

    assert ticks == [
        {device_id(hass, LIGHT), device_id(hass, LOCK), device_id(hass, SENSOR)}
    ]


async def test_ticks_on_a_new_word_of_the_route_before(
    hass: HomeAssistant, network: MockConfigEntry, freezer: FrozenDateTimeFactory
) -> None:
    """Test the route before the last ticks when what it heard changes.

    The lock's last route stays the same. The one before it, over a
    repeater no route goes over, is new: a link that repeater heard the
    lock over.
    """
    ticks: list[set[str]] = []
    async_dispatcher_connect(hass, SIGNAL_XRAY_LINKS_CHANGED, ticks.append)
    stop = await async_setup_xray_links(hass)

    async def settle() -> None:
        freezer.tick(_PAST_COMPARE)
        async_fire_time_changed(hass)
        await hass.async_block_till_done()

    await settle()

    send(
        network,
        LOCK,
        lwr=route(rssi=-65),
        nlwr=route(9, rssi=-60, heard=[-70]),
    )
    await settle()
    stop()

    assert ticks == [{device_id(hass, LOCK)}]


async def test_ticks_when_a_node_is_marked_dead(
    hass: HomeAssistant, network: MockConfigEntry, freezer: FrozenDateTimeFactory
) -> None:
    """Test a node Z-Wave JS marks dead ticks, with no new statistics.

    Before any message X-ray saw, the status says whether it got through.
    """
    ticks: list[set[str]] = []
    async_dispatcher_connect(hass, SIGNAL_XRAY_LINKS_CHANGED, ticks.append)
    stop = await async_setup_xray_links(hass)

    async def settle() -> None:
        freezer.tick(_PAST_COMPARE)
        async_fire_time_changed(hass)
        await hass.async_block_till_done()

    await settle()

    network.runtime_data.client.driver.receive_event(
        Event("dead", {"source": "node", "event": "dead", "nodeId": LIGHT})
    )
    await settle()
    stop()

    assert ticks == [{device_id(hass, LIGHT), device_id(hass, STICK)}]


async def test_follows_a_node_that_joins_and_one_that_leaves(
    network: MockConfigEntry, readers: XrayLinks, freezer: FrozenDateTimeFactory
) -> None:
    """Test a node added after the start is followed, and one removed is not."""
    driver = network.runtime_data.client.driver
    add_node(network, 5)
    freezer.tick(timedelta(minutes=1))
    send(network, 5, commandsTX=1, lwr=route(rssi=-60))

    found = await readers.async_read()
    (new,) = [link for link in found.links if link.route_for == "5"]
    assert new.measured == Measured(dt_util.utcnow(), exact=True)

    removed = driver.controller.nodes[LOCK]
    driver.receive_event(
        Event(
            "node removed",
            {
                "source": "controller",
                "event": "node removed",
                "node": node_state(LOCK),
                "reason": 0,
            },
        )
    )
    assert not removed._listeners.get("statistics updated")  # noqa: SLF001 # pylint: disable=protected-access
    found = await readers.async_read()
    assert str(LOCK) not in {link.route_for for link in found.links}


async def test_stops_following_everything(
    network: MockConfigEntry, readers: XrayLinks
) -> None:
    """Test no listener stays behind on a node or the controller."""
    controller = network.runtime_data.client.driver.controller

    def listening() -> int:
        return sum(
            len(node._listeners.get("statistics updated", ()))  # noqa: SLF001 # pylint: disable=protected-access
            for node in controller.nodes.values()
        ) + sum(
            len(controller._listeners.get(event, ()))  # noqa: SLF001 # pylint: disable=protected-access
            for event in ("node added", "node removed")
        )

    before = listening()
    readers.async_stop()

    assert before - listening() == len(controller.nodes) + 2


async def test_reading_sends_nothing(
    hass: HomeAssistant,
    server: FakeServer,  # noqa: F811
    network: MockConfigEntry,
) -> None:
    """Test starting, following, reading and stopping send no command."""
    sent = len(server.sent)
    readers = XrayLinks(hass)
    readers.async_start()
    send(network, LIGHT, commandsTX=1, lwr=route(rssi=-60))
    await readers.async_read()
    readers.async_stop()

    assert server.sent[sent:] == []


async def test_two_networks_are_never_one(
    hass: HomeAssistant,
    network: MockConfigEntry,
    make_network: Callable[..., Awaitable[MockConfigEntry]],  # noqa: F811
) -> None:
    """Test two sticks with the same node IDs keep their routes apart."""
    other = await make_network(
        title="Shed", home_id=HOME_ID + 1, network_server=FakeServer()
    )
    set_node(other, LOCK, statistics=statistics(lwr=route(rssi=-50)))
    readers = XrayLinks(hass)
    readers.async_start()
    found = await readers.async_read()
    readers.async_stop()

    shed_lock = route_of(found.links, [device_id(hass, LOCK, HOME_ID + 1)])
    assert [(link.from_node, link.to_node) for link in shed_lock] == [("2", "1")]
    assert {link.entry_id for link in shed_lock} == {other.entry_id}
    assert _route(found, hass, LOCK) == [(LOCK, STICK)]
    assert {
        link.entry_id for link in route_of(found.links, [device_id(hass, LOCK)])
    } == {network.entry_id}


async def test_a_network_without_its_driver(
    network: MockConfigEntry, readers: XrayLinks
) -> None:
    """Test a client without a driver says it could not be read."""
    network.runtime_data.client.driver = None

    found = await readers.async_read()
    assert [source.problem for source in found.sources] == [PROBLEM_COULD_NOT_READ]


def test_strength_in_words() -> None:
    """Test an RSSI turns into the words of its table."""
    rssis = (-40, -72, -73, -82, -83, -110, -128)
    assert [ZWAVE_RSSI.word(rssi) for rssi in rssis] == [
        STRONG,
        STRONG,
        MEDIUM,
        MEDIUM,
        WEAK,
        WEAK,
        # The lowest a radio reports: heard, if only just.
        WEAK,
    ]
    assert ZWAVE_RSSI.word(None) is None


@pytest.mark.parametrize(
    ("path", "premise"),
    [
        # Where Home Assistant keeps the client of a loaded entry.
        ("zwave_js/models.py", "    client: ZwaveClient\n"),
        ("zwave_js/__init__.py", "    entry.runtime_data = entry_runtime_data\n"),
        # How it names the device of a node.
        (
            "zwave_js/helpers.py",
            '    return (DOMAIN, f"{driver.controller.home_id}-{node.node_id}")\n',
        ),
    ],
)
def test_home_assistant_keeps_them_where_spook_reads(path: str, premise: str) -> None:
    """Test the installed Home Assistant still has what the reader rests on."""
    assert premise in (_COMPONENTS / path).read_text()


def test_the_statistics_say_what_spook_reads() -> None:
    """Test the library still sends the keys and markers the reader reads."""
    assert {"lwr", "nlwr", "commandsTX", "commandsDroppedTX", "rssi"} <= set(
        get_type_hints(NodeStatisticsDataType)
    )
    assert {"repeaters", "rssi", "repeaterRSSI", "routeFailedBetween"} <= set(
        get_type_hints(RouteStatisticsDataType)
    )
    assert {int(marker) for marker in RssiError} == _RSSI_MARKERS


def test_the_library_is_the_one_home_assistant_runs() -> None:
    """Test the library the tests build with is the one Home Assistant's Z-Wave JS uses.

    When Home Assistant moves to another, check the reader against it, then
    pin it here and in `pyproject.toml`. On Home Assistant's development
    branch, the daily check fails here first.
    """
    manifest = json.loads((_COMPONENTS / "zwave_js/manifest.json").read_text())
    assert "zwave-js-server-python==0.75.0" in manifest["requirements"], (
        "Home Assistant moved to another zwave-js-server-python: check X-ray's "
        "Z-Wave reader against it, and pin that one."
    )
    assert version("zwave-js-server-python") == "0.75.0"
