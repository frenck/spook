"""Tests for the routes X-ray asks Zigbee2MQTT for, when a person says so.

Home Assistant's MQTT integration is real, discovery and all: see
`xray_zigbee2mqtt.py`. Only the broker underneath is made up, so each
answer of Zigbee2MQTT is fired in by hand, the way it would arrive.
"""

# pylint: disable=redefined-outer-name
from __future__ import annotations

import asyncio
from datetime import UTC, datetime, timedelta
import json
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import (
    MockConfigEntry,
    async_fire_mqtt_message,
    async_fire_time_changed,
)

from homeassistant.core import callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers.dispatcher import async_dispatcher_connect
import pytest

from custom_components.spook.xray.links import (
    SIGNAL_XRAY_LINKS_CHANGED,
    async_read_links,
    async_setup_xray_links,
)
from custom_components.spook.xray.links.link import (
    KNOWN_CHILD,
    KNOWN_HEARING,
    KNOWN_ROUTE_TABLE,
    MEDIUM,
    STRONG,
    WEAK,
    Link,
    Measured,
    route_of,
)
from custom_components.spook.xray.links.zigbee2mqtt_routes import (
    FAILED_ERROR,
    FAILED_TIMEOUT,
    FAILED_UNREADABLE,
    REFUSED_NO_TOPIC,
    REFUSED_NOT_CONNECTED,
    REFUSED_NOT_FOUND,
    REFUSED_OFFLINE,
    SIGNAL_XRAY_ZIGBEE2MQTT_ROUTES_CHANGED,
    STORAGE_KEY,
    RefusedError,
    XrayZigbee2MqttRoutes,
    DATA_XRAY_ZIGBEE2MQTT_ROUTES_MEMORY,
    async_get_zigbee2mqtt_routes,
    async_remove_xray_zigbee2mqtt_routes,
    async_setup_zigbee2mqtt_routes,
)
from tests.xray.links.xray_zigbee2mqtt import (
    async_ask,
    async_confirm_subscriptions,
    NetworkMap,
    Zigbee2Mqtt,
    async_unload_mqtt,
    error_answer,
)

if TYPE_CHECKING:
    from collections.abc import AsyncIterator, Callable

    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.typing import MqttMockHAClient, MqttMockPahoClient

    from homeassistant.core import HomeAssistant

COORDINATOR = "0x00124b0000000001"
HALLWAY = "0x00158d0000000a01"
KITCHEN = "0x00158d0000000a02"
BEDROOM = "0x00158d0000000a03"

ASKED = datetime(2026, 12, 10, 14, 30, tzinfo=UTC)
ANSWERED = ASKED + timedelta(minutes=2)

REQUEST = "zigbee2mqtt/bridge/request/networkmap"
RESPONSE = "zigbee2mqtt/bridge/response/networkmap"

# How long a request is waited for: 10 minutes, and one per device of the
# worked example. And at most.
WAITED = 13
AT_MOST = 60
# Two of something.
BOTH = 2
# The three routes of the worked example.
ROUTES = 3

# Past the wait before a change of links is compared.
_PAST_COMPARE = timedelta(seconds=31)


def _node(ieee: str) -> str:
    """Return a node the way X-ray names it."""
    digits = ieee.removeprefix("0x")
    return ":".join(digits[index : index + 2] for index in range(0, 16, 2))


def _chain() -> NetworkMap:
    """Return the network of the worked example: a sensor, two routers.

    The bedroom sensor sleeps, and is a child of the kitchen plug. The
    kitchen plug routes home over the hallway plug, the hallway plug
    straight to the coordinator. Each router's own row of the next hop is
    left out: the end nearer home measured it.
    """
    return (
        NetworkMap(COORDINATOR)
        .node(HALLWAY, 0x1A2B, "Router")
        .node(KITCHEN, 0x3C4D, "Router")
        .node(BEDROOM, 0x5E6F, "EndDevice")
        .hears(COORDINATOR, HALLWAY, 180)
        .hears(HALLWAY, COORDINATOR, 170, relationship="parent", routes_home="ACTIVE")
        .hears(HALLWAY, KITCHEN, 150)
        .hears(KITCHEN, HALLWAY, 140, routes_home="ACTIVE")
        .hears(KITCHEN, BEDROOM, 90, relationship="child", sleeps=True)
    )


@pytest.fixture(autouse=True)
async def mqtt_unloaded_at_the_end(
    hass: HomeAssistant,
    mqtt_mock: MqttMockHAClient,  # noqa: ARG001 # pylint: disable=unused-argument
    mqtt_client_mock: MqttMockPahoClient,
) -> AsyncIterator[None]:
    """Set MQTT up, and leave it not loaded once the test is done."""
    yield
    await async_unload_mqtt(hass, mqtt_client_mock)


@pytest.fixture
async def routes(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> AsyncIterator[XrayZigbee2MqttRoutes]:
    """Follow every network's links and keep the routes, and stop after."""
    freezer.move_to(ASKED)
    stop = await async_setup_xray_links(hass)
    found = async_get_zigbee2mqtt_routes(hass)
    assert found is not None
    yield found
    stop()


# A stand-in for a home, with one thing to do.
# pylint: disable-next=too-few-public-methods
class Home:
    """A Zigbee2MQTT with the devices of the worked example."""

    def __init__(self, hass: HomeAssistant, base_topic: str = "zigbee2mqtt") -> None:
        """Get ready."""
        self.hass = hass
        self.zigbee2mqtt = Zigbee2Mqtt(hass, base_topic=base_topic)
        self.bridge = ""
        self.devices: dict[str, str] = {}

    async def async_set_up(self) -> Home:
        """Announce the bridge and its three devices."""
        self.bridge = await self.zigbee2mqtt.async_bridge()
        for ieee, name in (
            (HALLWAY, "Hallway plug"),
            (KITCHEN, "Kitchen plug"),
            (BEDROOM, "Bedroom sensor"),
        ):
            self.devices[ieee] = await self.zigbee2mqtt.async_device(ieee, name)
        return self


def _asked(mqtt_mock: MqttMockHAClient) -> list[dict[str, Any]]:
    """Return every request for a network map sent, as its payload."""
    return [
        json.loads(call.args[1])
        for call in mqtt_mock.async_publish.call_args_list
        if call.args[0].endswith("/bridge/request/networkmap")
    ]


def _listening(hass: HomeAssistant, topic: str = RESPONSE) -> bool:
    """Return whether anything in Home Assistant listens for the answer.

    The client is wrapped in a mock: its subscriptions are the real one's.
    """
    client = hass.data["mqtt"].client
    client = getattr(client, "_mock_wraps", None) or client
    return any(subscription.topic == topic for subscription in client.subscriptions)


async def _answer(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    payload: str,
    topic: str = RESPONSE,
) -> None:
    """Let Zigbee2MQTT answer, two minutes after it was asked."""
    freezer.move_to(ANSWERED)
    async_fire_mqtt_message(hass, topic, payload)
    await hass.async_block_till_done()


def _by_ends(links: list[Link]) -> dict[tuple[str, str], Link]:
    """Return links by the nodes they are between."""
    return {(link.from_node, link.to_node): link for link in links}


async def test_asks_once_with_routes_and_its_own_transaction(
    hass: HomeAssistant,
    mqtt_mock: MqttMockHAClient,
    routes: XrayZigbee2MqttRoutes,
) -> None:
    """Test the request: raw, with routes, a transaction, on the base topic."""
    home = await Home(hass).async_set_up()
    assert not _listening(hass)

    network = await async_ask(hass, routes, home.bridge)

    (asked,) = _asked(mqtt_mock)
    assert asked["type"] == "raw"
    assert asked["routes"] is True
    assert asked["transaction"].startswith("spook_xray_")
    (call,) = (
        call
        for call in mqtt_mock.async_publish.call_args_list
        if call.args[0] == REQUEST
    )
    # Now or never: a request a broker queued, sent after a reconnect, is
    # not what a person pressed for.
    assert call.args[2] == 0
    assert call.args[3] is False
    assert _listening(hass)
    assert network == {
        "bridge": home.bridge,
        "entry_id": hass.config_entries.async_entries("mqtt")[0].entry_id,
        "topic": "zigbee2mqtt",
        "devices": sorted(home.devices.values()),
        "asking_since": ASKED.isoformat(),
        "taken": None,
        "unanswered": None,
        "failure": None,
    }


async def test_the_worked_example(
    hass: HomeAssistant,
    mqtt_mock: MqttMockHAClient,
    freezer: FrozenDateTimeFactory,
    routes: XrayZigbee2MqttRoutes,
) -> None:
    """Test a router chain becomes the route ZHA's rule would give."""
    home = await Home(hass).async_set_up()
    await async_ask(hass, routes, home.bridge)
    (asked,) = _asked(mqtt_mock)

    await _answer(hass, freezer, _chain().answer(asked["transaction"]))

    assert not _listening(hass)
    found = await async_read_links(hass)
    assert found is not None
    links = _by_ends(list(found.links))
    at_most = Measured(ANSWERED, exact=False)

    sensor = links[_node(BEDROOM), _node(KITCHEN)]
    assert (sensor.uses, sensor.known_from, sensor.value) == (True, KNOWN_CHILD, 90)
    assert (sensor.strength, sensor.heard_by, sensor.sleeps) == (WEAK, "to", True)
    assert sensor.from_device == home.devices[BEDROOM]
    assert sensor.measured == at_most

    kitchen = links[_node(KITCHEN), _node(HALLWAY)]
    assert (kitchen.uses, kitchen.known_from) == (True, KNOWN_ROUTE_TABLE)
    assert (kitchen.value, kitchen.strength, kitchen.heard_by) == (150, MEDIUM, "to")
    assert kitchen.measured == at_most

    hallway = links[_node(HALLWAY), _node(COORDINATOR)]
    assert (hallway.uses, hallway.known_from) == (True, KNOWN_ROUTE_TABLE)
    assert (hallway.value, hallway.strength, hallway.to_home) == (180, MEDIUM, True)
    assert hallway.to_device == home.bridge

    assert all(
        (link.source, link.entry_id, link.route_for)
        == ("mqtt", hass.config_entries.async_entries("mqtt")[0].entry_id, None)
        for link in found.links
    )
    assert [
        (link.from_node, link.to_node)
        for link in route_of(found.links, [home.devices[BEDROOM]])
    ] == [
        (_node(BEDROOM), _node(KITCHEN)),
        (_node(KITCHEN), _node(HALLWAY)),
        (_node(HALLWAY), _node(COORDINATOR)),
    ]
    # Only the three routes: each pair said once, the end nearer home first.
    assert len(found.links) == ROUTES

    (network,) = routes.async_networks()
    assert network["taken"] == ANSWERED.isoformat()
    assert network["asking_since"] is None
    assert network["unanswered"] == 0


async def test_the_older_shape_gives_the_same_links(
    hass: HomeAssistant,
    mqtt_mock: MqttMockHAClient,
    freezer: FrozenDateTimeFactory,
    routes: XrayZigbee2MqttRoutes,
) -> None:
    """Test an answer of Zigbee2MQTT before 2.7.0 gives the same routes.

    Without `deviceType` and `rxOnWhenIdle`: what a node is comes from the
    nodes, and whether it sleeps is not said.
    """
    home = await Home(hass).async_set_up()
    await async_ask(hass, routes, home.bridge)
    (asked,) = _asked(mqtt_mock)

    await _answer(hass, freezer, _chain().answer(asked["transaction"], shape="old"))

    found = await async_read_links(hass)
    assert found is not None
    links = _by_ends(list(found.links))
    assert set(links) == {
        (_node(BEDROOM), _node(KITCHEN)),
        (_node(KITCHEN), _node(HALLWAY)),
        (_node(HALLWAY), _node(COORDINATOR)),
    }
    assert links[_node(BEDROOM), _node(KITCHEN)].known_from == KNOWN_CHILD
    assert links[_node(BEDROOM), _node(KITCHEN)].sleeps is False
    assert links[_node(KITCHEN), _node(HALLWAY)].known_from == KNOWN_ROUTE_TABLE


async def test_a_route_not_in_use_is_no_route(
    hass: HomeAssistant,
    mqtt_mock: MqttMockHAClient,
    freezer: FrozenDateTimeFactory,
    routes: XrayZigbee2MqttRoutes,
) -> None:
    """Test a routing row that is not active is left out, from 2.7.0 on.

    Zigbee2MQTT gives every row since then. The kitchen plug's way home
    is then not known by its table: it hears the coordinator, so probably
    straight there.
    """
    home = await Home(hass).async_set_up()
    await async_ask(hass, routes, home.bridge)
    (asked,) = _asked(mqtt_mock)
    network = (
        NetworkMap(COORDINATOR)
        .node(KITCHEN, 0x3C4D, "Router")
        .node(HALLWAY, 0x1A2B, "Router")
        .hears(KITCHEN, HALLWAY, 140, routes_home="DISCOVERY_FAILED")
        .hears(COORDINATOR, KITCHEN, 60)
    )

    await _answer(hass, freezer, network.answer(asked["transaction"]))

    found = await async_read_links(hass)
    assert found is not None
    kitchen = _by_ends(list(found.links))[_node(KITCHEN), _node(COORDINATOR)]
    assert (kitchen.uses, kitchen.known_from) == (True, KNOWN_HEARING)


async def test_an_answer_to_anyone_else_is_never_kept(
    hass: HomeAssistant,
    mqtt_mock: MqttMockHAClient,
    freezer: FrozenDateTimeFactory,
    routes: XrayZigbee2MqttRoutes,
) -> None:
    """Test a good answer to another transaction, or to none, is ignored.

    Like one Zigbee2MQTT's own frontend asked for: X-ray keeps only what a
    person asked X-ray for, and keeps waiting for its own.
    """
    home = await Home(hass).async_set_up()
    await async_ask(hass, routes, home.bridge)

    await _answer(hass, freezer, _chain().answer("frontend_1"))
    await _answer(hass, freezer, _chain().answer(None))
    async_fire_mqtt_message(hass, RESPONSE, "not json at all")
    await hass.async_block_till_done()

    found = await async_read_links(hass)
    assert found is not None
    assert not found.links
    assert _listening(hass)
    (network,) = routes.async_networks()
    assert network["asking_since"] == ASKED.isoformat()
    assert network["taken"] is None
    assert len(_asked(mqtt_mock)) == 1


async def test_an_answer_when_nobody_asked_is_never_kept(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    routes: XrayZigbee2MqttRoutes,
) -> None:
    """Test X-ray does not listen at all while no request of its own runs."""
    await Home(hass).async_set_up()

    await _answer(hass, freezer, _chain().answer("frontend_1"))

    assert not _listening(hass)
    found = await async_read_links(hass)
    assert found is not None
    assert not found.links
    (network,) = routes.async_networks()
    assert network["taken"] is None


async def test_another_network_on_the_same_topic_is_ignored(
    hass: HomeAssistant,
    mqtt_mock: MqttMockHAClient,
    freezer: FrozenDateTimeFactory,
    routes: XrayZigbee2MqttRoutes,
) -> None:
    """Test an answer of another coordinator, with X-ray's transaction.

    Two Zigbee2MQTT on one base topic both hear the request. Only the one
    of this bridge is this network.
    """
    home = await Home(hass).async_set_up()
    await async_ask(hass, routes, home.bridge)
    (asked,) = _asked(mqtt_mock)

    other = NetworkMap("0x00124b00000000ff").node(KITCHEN, 0x3C4D, "Router")
    await _answer(hass, freezer, other.answer(asked["transaction"]))

    assert _listening(hass)
    (network,) = routes.async_networks()
    assert network["asking_since"] is not None

    await _answer(hass, freezer, _chain().answer(asked["transaction"]))
    (network,) = routes.async_networks()
    assert network["taken"] == ANSWERED.isoformat()


async def test_an_error_is_said_in_zigbee2mqtts_own_words(
    hass: HomeAssistant,
    mqtt_mock: MqttMockHAClient,
    freezer: FrozenDateTimeFactory,
    routes: XrayZigbee2MqttRoutes,
) -> None:
    """Test an error answer ends the request, its text as Zigbee2MQTT gave it."""
    home = await Home(hass).async_set_up()
    await async_ask(hass, routes, home.bridge)
    (asked,) = _asked(mqtt_mock)
    error = "Type 'raw' not supported, allowed are: graphviz,plantuml"

    await _answer(hass, freezer, error_answer(asked["transaction"], error))

    assert not _listening(hass)
    (network,) = routes.async_networks()
    assert network["asking_since"] is None
    assert network["failure"] == {
        "reason": FAILED_ERROR,
        "at": ANSWERED.isoformat(),
        "error": error,
        "minutes": None,
    }


async def test_an_answer_that_is_no_network_map(
    hass: HomeAssistant,
    mqtt_mock: MqttMockHAClient,
    freezer: FrozenDateTimeFactory,
    routes: XrayZigbee2MqttRoutes,
) -> None:
    """Test an ok answer without a map in it ends as unreadable."""
    home = await Home(hass).async_set_up()
    await async_ask(hass, routes, home.bridge)
    (asked,) = _asked(mqtt_mock)
    answer = json.loads(_chain().answer(asked["transaction"]))
    answer["data"]["value"]["links"][0]["source"] = "nobody"

    await _answer(hass, freezer, json.dumps(answer))

    assert not _listening(hass)
    (network,) = routes.async_networks()
    assert network["failure"]["reason"] == FAILED_UNREADABLE
    assert network["taken"] is None


async def test_no_answer_in_time(
    hass: HomeAssistant,
    mqtt_mock: MqttMockHAClient,
    freezer: FrozenDateTimeFactory,
    routes: XrayZigbee2MqttRoutes,
) -> None:
    """Test waiting ends after 10 minutes and one per device, and a late answer."""
    home = await Home(hass).async_set_up()
    await async_ask(hass, routes, home.bridge)
    (asked,) = _asked(mqtt_mock)

    # Three devices: 13 minutes.
    freezer.move_to(ASKED + timedelta(minutes=WAITED - 1, seconds=59))
    async_fire_time_changed(hass)
    await hass.async_block_till_done()
    assert _listening(hass)

    freezer.move_to(ASKED + timedelta(minutes=WAITED, seconds=1))
    async_fire_time_changed(hass)
    await hass.async_block_till_done()

    assert not _listening(hass)
    (network,) = routes.async_networks()
    assert network["asking_since"] is None
    assert network["failure"]["reason"] == FAILED_TIMEOUT
    assert network["failure"]["minutes"] == WAITED

    async_fire_mqtt_message(hass, RESPONSE, _chain().answer(asked["transaction"]))
    await hass.async_block_till_done()
    (network,) = routes.async_networks()
    assert network["taken"] is None


async def test_waiting_has_a_most(
    hass: HomeAssistant,
    mqtt_mock: MqttMockHAClient,
    freezer: FrozenDateTimeFactory,
    routes: XrayZigbee2MqttRoutes,
) -> None:
    """Test a large network is waited for an hour, never longer."""
    home = await Home(hass).async_set_up()
    for index in range(60):
        await home.zigbee2mqtt.async_device(f"0x00158d00000b{index:04x}", f"S {index}")
    await async_ask(hass, routes, home.bridge)
    assert _asked(mqtt_mock)

    freezer.move_to(ASKED + timedelta(minutes=AT_MOST, seconds=1))
    async_fire_time_changed(hass)
    await hass.async_block_till_done()

    (network,) = routes.async_networks()
    assert network["failure"]["minutes"] == AT_MOST


async def test_a_second_press_sends_nothing(
    hass: HomeAssistant,
    mqtt_mock: MqttMockHAClient,
    freezer: FrozenDateTimeFactory,
    routes: XrayZigbee2MqttRoutes,
) -> None:
    """Test one request per network at a time: a second press joins the first."""
    home = await Home(hass).async_set_up()
    first = await async_ask(hass, routes, home.bridge)
    freezer.tick(timedelta(seconds=20))

    second = await async_ask(hass, routes, home.bridge)

    assert second == first
    assert len(_asked(mqtt_mock)) == 1


async def test_two_zigbee2mqtt_on_one_broker(
    hass: HomeAssistant,
    mqtt_mock: MqttMockHAClient,
    freezer: FrozenDateTimeFactory,
    routes: XrayZigbee2MqttRoutes,
) -> None:
    """Test two networks are asked each on their own topic, and kept apart.

    The second base topic has a slash and an underscore: it is cut off the
    unique ID by the known prefix, never split.
    """
    first = await Home(hass).async_set_up()
    second = Zigbee2Mqtt(
        hass, base_topic="house/zigbee_2", coordinator="0x00124b0000000002"
    )
    second_bridge = await second.async_bridge()
    attic = await second.async_device("0x00158d0000000b01", "Attic sensor")

    await async_ask(hass, routes, first.bridge)
    await async_ask(hass, routes, second_bridge)

    asked = {
        call.args[0]: json.loads(call.args[1])["transaction"]
        for call in mqtt_mock.async_publish.call_args_list
        if call.args[0].endswith("/bridge/request/networkmap")
    }
    assert set(asked) == {REQUEST, "house/zigbee_2/bridge/request/networkmap"}

    second_map = (
        NetworkMap("0x00124b0000000002")
        .node("0x00158d0000000b01", 0x0101, "EndDevice")
        .hears("0x00124b0000000002", "0x00158d0000000b01", 230, relationship="child")
    )
    await _answer(
        hass,
        freezer,
        second_map.answer(asked["house/zigbee_2/bridge/request/networkmap"]),
        topic="house/zigbee_2/bridge/response/networkmap",
    )

    by_bridge = {network["bridge"]: network for network in routes.async_networks()}
    assert by_bridge[second_bridge]["taken"] == ANSWERED.isoformat()
    assert by_bridge[second_bridge]["topic"] == "house/zigbee_2"
    assert by_bridge[first.bridge]["taken"] is None
    assert by_bridge[first.bridge]["asking_since"] is not None

    found = await async_read_links(hass)
    assert found is not None
    (link,) = found.links
    assert (link.from_device, link.to_device) == (attic, second_bridge)
    assert (link.strength, link.to_home) == (STRONG, True)


async def test_refused_before_anything_is_sent(
    hass: HomeAssistant,
    mqtt_mock: MqttMockHAClient,
    routes: XrayZigbee2MqttRoutes,
) -> None:
    """Test each reason a request is not sent, and that nothing was."""
    home = await Home(hass).async_set_up()

    with pytest.raises(RefusedError) as refused:
        await async_ask(hass, routes, "no_such_device")
    assert refused.value.reason == REFUSED_NOT_FOUND
    with pytest.raises(RefusedError) as refused:
        await async_ask(hass, routes, home.devices[KITCHEN])
    assert refused.value.reason == REFUSED_NOT_FOUND

    async_fire_mqtt_message(hass, "zigbee2mqtt/bridge/state", '{"state":"offline"}')
    await hass.async_block_till_done()
    with pytest.raises(RefusedError) as refused:
        await async_ask(hass, routes, home.bridge)
    assert refused.value.reason == REFUSED_OFFLINE

    async_fire_mqtt_message(hass, "zigbee2mqtt/bridge/state", '{"state":"online"}')
    await hass.async_block_till_done()
    mqtt_mock.connected = False
    with pytest.raises(RefusedError) as refused:
        await async_ask(hass, routes, home.bridge)
    assert refused.value.reason == REFUSED_NOT_CONNECTED
    mqtt_mock.connected = True

    assert not _asked(mqtt_mock)
    assert not _listening(hass)
    (network,) = routes.async_networks()
    assert network["asking_since"] is None
    assert network["failure"] is None


async def test_no_topic_without_a_bridge_entity(
    hass: HomeAssistant,
    mqtt_mock: MqttMockHAClient,
    routes: XrayZigbee2MqttRoutes,
) -> None:
    """Test a bridge with none of the entities that tell its base topic."""
    (entry,) = hass.config_entries.async_entries("mqtt")
    bridge = dr.async_get(hass).async_get_or_create(
        config_entry_id=entry.entry_id,
        identifiers={("mqtt", f"zigbee2mqtt_bridge_{COORDINATOR}")},
        name="Zigbee2MQTT Bridge",
    )

    with pytest.raises(RefusedError) as refused:
        await async_ask(hass, routes, bridge.id)

    assert refused.value.reason == REFUSED_NO_TOPIC
    assert not _asked(mqtt_mock)
    (network,) = routes.async_networks()
    assert network["topic"] is None


async def test_a_device_that_left_takes_its_links_along(
    hass: HomeAssistant,
    mqtt_mock: MqttMockHAClient,
    freezer: FrozenDateTimeFactory,
    routes: XrayZigbee2MqttRoutes,
) -> None:
    """Test a device removed since the map, and one that moved network.

    The kitchen plug left: the sensor's route ends at it, unknown beyond.
    A device now on another bridge is no longer of this map either.
    """
    home = await Home(hass).async_set_up()
    await async_ask(hass, routes, home.bridge)
    (asked,) = _asked(mqtt_mock)
    await _answer(hass, freezer, _chain().answer(asked["transaction"]))

    registry = dr.async_get(hass)
    registry.async_remove_device(home.devices[KITCHEN])
    await hass.async_block_till_done()

    found = await async_read_links(hass)
    assert found is not None
    assert set(_by_ends(list(found.links))) == {
        (_node(HALLWAY), _node(COORDINATOR)),
    }
    assert not route_of(found.links, [home.devices[BEDROOM]])

    other = Zigbee2Mqtt(hass, base_topic="other", coordinator="0x00124b0000000002")
    other_bridge = await other.async_bridge()
    registry.async_update_device(home.devices[HALLWAY], via_device_id=other_bridge)
    await hass.async_block_till_done()

    found = await async_read_links(hass)
    assert found is not None
    assert not found.links


async def test_link_quality_off_is_no_problem_with_routes(
    hass: HomeAssistant,
    mqtt_mock: MqttMockHAClient,
    freezer: FrozenDateTimeFactory,
    routes: XrayZigbee2MqttRoutes,
) -> None:
    """Test the routes are read when no link quality entity is on.

    Off is Home Assistant's default for it: the routes are all there is.
    """
    zigbee2mqtt = Zigbee2Mqtt(hass)
    bridge = await zigbee2mqtt.async_bridge()
    await zigbee2mqtt.async_device(HALLWAY, "Hallway plug", link_quality=False)
    found = await async_read_links(hass)
    assert found is not None
    assert [source.problem for source in found.sources] == ["link_quality_off"]

    await async_ask(hass, routes, bridge)
    (asked,) = _asked(mqtt_mock)
    network = (
        NetworkMap(COORDINATOR)
        .node(HALLWAY, 0x1A2B, "Router")
        .hears(COORDINATOR, HALLWAY, 210)
    )
    await _answer(hass, freezer, network.answer(asked["transaction"]))

    found = await async_read_links(hass)
    assert found is not None
    assert [source.problem for source in found.sources] == [None]
    (link,) = found.links
    assert (link.uses, link.known_from, link.strength) == (True, KNOWN_HEARING, STRONG)
    assert not found.signals


async def test_routers_that_did_not_answer(
    hass: HomeAssistant,
    mqtt_mock: MqttMockHAClient,
    freezer: FrozenDateTimeFactory,
    routes: XrayZigbee2MqttRoutes,
) -> None:
    """Test the routers that did not answer are counted, and give no route."""
    home = await Home(hass).async_set_up()
    await async_ask(hass, routes, home.bridge)
    (asked,) = _asked(mqtt_mock)
    network = (
        NetworkMap(COORDINATOR)
        .node(HALLWAY, 0x1A2B, "Router", failed=["lqi", "routingTable"])
        .node(KITCHEN, 0x3C4D, "Router", failed=["routingTable"])
        .hears(KITCHEN, COORDINATOR, 120)
    )

    await _answer(hass, freezer, network.answer(asked["transaction"]))

    (network_row,) = routes.async_networks()
    # Both routers: neither said all it was asked.
    assert network_row["unanswered"] == BOTH
    found = await async_read_links(hass)
    assert found is not None
    (link,) = found.links
    assert (link.from_node, link.known_from) == (_node(KITCHEN), KNOWN_HEARING)


async def test_ticks_on_the_request_and_on_the_routes(
    hass: HomeAssistant,
    mqtt_mock: MqttMockHAClient,
    freezer: FrozenDateTimeFactory,
    routes: XrayZigbee2MqttRoutes,
) -> None:
    """Test a request ticks when it starts and ends, and its routes as links."""
    home = await Home(hass).async_set_up()
    # Callbacks, so they run in the loop as the signal is sent. A plain
    # function goes to the executor, and an assert can beat it there.
    ticks: list[str] = []
    links_ticks: list[set[str]] = []

    @callback
    def links_tick(changed: set[str]) -> None:
        links_ticks.append(changed)

    stops: list[Callable[[], None]] = [
        async_dispatcher_connect(
            hass,
            SIGNAL_XRAY_ZIGBEE2MQTT_ROUTES_CHANGED,
            callback(lambda: ticks.append("tick")),
        ),
        async_dispatcher_connect(hass, SIGNAL_XRAY_LINKS_CHANGED, links_tick),
    ]
    freezer.tick(_PAST_COMPARE)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()
    links_ticks.clear()

    await async_ask(hass, routes, home.bridge)
    assert ticks == ["tick"]
    (asked,) = _asked(mqtt_mock)
    await _answer(hass, freezer, _chain().answer(asked["transaction"]))
    assert ticks == ["tick", "tick"]

    freezer.tick(_PAST_COMPARE)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()
    assert len(links_ticks) == 1
    assert set(home.devices.values()) <= links_ticks[0]
    for stop in stops:
        stop()


async def test_kept_over_a_restart(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    mqtt_mock: MqttMockHAClient,
    freezer: FrozenDateTimeFactory,
    routes: XrayZigbee2MqttRoutes,
) -> None:
    """Test the routes come back after a restart, trimmed, and as old."""
    home = await Home(hass).async_set_up()
    await async_ask(hass, routes, home.bridge)
    (asked,) = _asked(mqtt_mock)
    await _answer(hass, freezer, _chain().answer(asked["transaction"]))
    before = await async_read_links(hass)
    assert before is not None

    freezer.tick(timedelta(seconds=11))
    async_fire_time_changed(hass)
    await hass.async_block_till_done()
    kept = hass_storage[STORAGE_KEY]["data"]["maps"][COORDINATOR]
    # Trimmed: no names or models of the devices.
    assert "Made up" not in json.dumps(kept)

    # A restart: nothing held in memory, all read from disk again.
    del hass.data[DATA_XRAY_ZIGBEE2MQTT_ROUTES_MEMORY]
    stop_again = await async_setup_zigbee2mqtt_routes(hass)
    again = async_get_zigbee2mqtt_routes(hass)
    assert again is not None
    assert again is not routes
    entry = hass.config_entries.async_entries("mqtt")[0]
    assert sorted(again.async_links(entry), key=str) == sorted(before.links, key=str)
    (network,) = again.async_networks()
    assert network["taken"] == ANSWERED.isoformat()
    stop_again()


async def test_a_removed_bridge_takes_its_routes_along(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    mqtt_mock: MqttMockHAClient,
    freezer: FrozenDateTimeFactory,
    routes: XrayZigbee2MqttRoutes,
) -> None:
    """Test the routes of a bridge that is removed are forgotten, kept ones too."""
    home = await Home(hass).async_set_up()
    await async_ask(hass, routes, home.bridge)
    (asked,) = _asked(mqtt_mock)
    await _answer(hass, freezer, _chain().answer(asked["transaction"]))

    dr.async_get(hass).async_remove_device(home.bridge)
    await hass.async_block_till_done()
    freezer.tick(timedelta(seconds=11))
    async_fire_time_changed(hass)
    await hass.async_block_till_done()

    entry = hass.config_entries.async_entries("mqtt")[0]
    assert routes.async_links(entry) == []
    assert hass_storage[STORAGE_KEY]["data"]["maps"] == {}


def _async_homekit_bridge(hass: HomeAssistant) -> dr.DeviceEntry:
    """Add a HomeKit bridge, with the three parts Home Assistant gives it."""
    homekit = MockConfigEntry(domain="homekit")
    homekit.add_to_hass(hass)
    return dr.async_get(hass).async_get_or_create(
        config_entry_id=homekit.entry_id,
        identifiers={("homekit", homekit.entry_id, "homekit.bridge")},  # type: ignore[arg-type]
    )


async def test_a_homekit_bridge_in_the_registry(
    hass: HomeAssistant, mqtt_mock: MqttMockHAClient
) -> None:
    """Test a device with an identifier of three parts does not stop Spook.

    Home Assistant asks for two, and its own HomeKit bridge writes three.
    """
    home = await Home(hass).async_set_up()
    _async_homekit_bridge(hass)

    stop = await async_setup_xray_links(hass)

    routes = async_get_zigbee2mqtt_routes(hass)
    assert routes is not None
    await async_ask(hass, routes, home.bridge)
    assert len(_asked(mqtt_mock)) == 1
    stop()


@pytest.mark.usefixtures("routes")
async def test_a_removed_homekit_bridge(
    hass: HomeAssistant, caplog: pytest.LogCaptureFixture
) -> None:
    """Test removing a device with an identifier of three parts raises nothing.

    On its own, and as a part of a Zigbee2MQTT bridge.
    """
    home = await Home(hass).async_set_up()
    homekit = _async_homekit_bridge(hass)
    registry = dr.async_get(hass)
    bridge = registry.async_get(home.bridge)
    assert bridge is not None
    registry.async_remove_device(homekit.id)
    registry.async_update_device(
        home.bridge, new_identifiers=bridge.identifiers | homekit.identifiers
    )
    registry.async_remove_device(home.bridge)
    await hass.async_block_till_done()

    assert "too many values to unpack" not in caplog.text


def _async_domain_only_device(hass: HomeAssistant) -> dr.DeviceEntry:
    """Add a device whose identifier is only its domain, of one part."""
    forecast = MockConfigEntry(domain="weatherflow_forecast")
    forecast.add_to_hass(hass)
    return dr.async_get(hass).async_get_or_create(
        config_entry_id=forecast.entry_id,
        identifiers={("weatherflow_forecast",)},  # type: ignore[arg-type]
    )


async def test_a_device_with_an_identifier_of_one_part(
    hass: HomeAssistant, mqtt_mock: MqttMockHAClient
) -> None:
    """Test a device with an identifier of one part does not stop Spook.

    Home Assistant asks for two, and does not check: some integrations write
    only their domain.
    """
    home = await Home(hass).async_set_up()
    _async_domain_only_device(hass)

    stop = await async_setup_xray_links(hass)

    routes = async_get_zigbee2mqtt_routes(hass)
    assert routes is not None
    await async_ask(hass, routes, home.bridge)
    assert len(_asked(mqtt_mock)) == 1
    stop()


@pytest.mark.usefixtures("routes")
async def test_a_removed_device_with_an_identifier_of_one_part(
    hass: HomeAssistant, caplog: pytest.LogCaptureFixture
) -> None:
    """Test removing a device with an identifier of one part raises nothing."""
    await Home(hass).async_set_up()
    device = _async_domain_only_device(hass)
    dr.async_get(hass).async_remove_device(device.id)
    await hass.async_block_till_done()

    assert "not enough values to unpack" not in caplog.text


async def test_unloading_stops_listening(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a request that runs when Spook goes listens no more, nor waits."""
    freezer.move_to(ASKED)
    stop = await async_setup_xray_links(hass)
    routes = async_get_zigbee2mqtt_routes(hass)
    assert routes is not None
    home = await Home(hass).async_set_up()
    await async_ask(hass, routes, home.bridge)
    assert _listening(hass)

    stop()

    assert not _listening(hass)
    assert async_get_zigbee2mqtt_routes(hass) is None
    freezer.tick(timedelta(hours=2))
    async_fire_time_changed(hass)
    await hass.async_block_till_done()


async def test_kept_over_a_reload_before_it_was_written(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    mqtt_mock: MqttMockHAClient,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a reload of Spook inside the save delay keeps the routes."""
    freezer.move_to(ASKED)
    stop = await async_setup_xray_links(hass)
    routes = async_get_zigbee2mqtt_routes(hass)
    assert routes is not None
    home = await Home(hass).async_set_up()
    await async_ask(hass, routes, home.bridge)
    (asked,) = _asked(mqtt_mock)
    await _answer(hass, freezer, _chain().answer(asked["transaction"]))
    entry = hass.config_entries.async_entries("mqtt")[0]
    before = routes.async_links(entry)
    assert before

    stop()
    stop = await async_setup_xray_links(hass)
    again = async_get_zigbee2mqtt_routes(hass)
    assert again is not None
    assert sorted(again.async_links(entry), key=str) == sorted(before, key=str)

    freezer.tick(timedelta(seconds=11))
    async_fire_time_changed(hass)
    await hass.async_block_till_done()
    assert COORDINATOR in hass_storage[STORAGE_KEY]["data"]["maps"]
    stop()


async def test_removing_spook_takes_the_routes_along(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    mqtt_mock: MqttMockHAClient,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test removing Spook removes what it kept, a write still waiting too."""
    freezer.move_to(ASKED)
    stop = await async_setup_xray_links(hass)
    routes = async_get_zigbee2mqtt_routes(hass)
    assert routes is not None
    home = await Home(hass).async_set_up()
    await async_ask(hass, routes, home.bridge)
    (asked,) = _asked(mqtt_mock)
    await _answer(hass, freezer, _chain().answer(asked["transaction"]))
    stop()

    await async_remove_xray_zigbee2mqtt_routes(hass)
    freezer.tick(timedelta(seconds=11))
    async_fire_time_changed(hass)
    await hass.async_block_till_done()
    assert STORAGE_KEY not in hass_storage

    # Not loaded in this run, like Spook disabled before the restart.
    hass_storage[STORAGE_KEY] = {"version": 1, "key": STORAGE_KEY, "data": {}}
    await async_remove_xray_zigbee2mqtt_routes(hass)
    assert STORAGE_KEY not in hass_storage


async def test_a_failed_send_ticks(
    hass: HomeAssistant,
    mqtt_mock: MqttMockHAClient,
    routes: XrayZigbee2MqttRoutes,
) -> None:
    """Test a request that could not be sent says it runs no more."""
    home = await Home(hass).async_set_up()
    ticks: list[str] = []
    stop = async_dispatcher_connect(
        hass,
        SIGNAL_XRAY_ZIGBEE2MQTT_ROUTES_CHANGED,
        callback(lambda: ticks.append("tick")),
    )
    mqtt_mock.async_publish.side_effect = HomeAssistantError("Broker went away")

    with pytest.raises(RefusedError) as refused:
        await async_ask(hass, routes, home.bridge)
    await hass.async_block_till_done()

    assert refused.value.reason == REFUSED_NOT_CONNECTED
    assert ticks == ["tick"]
    assert not _listening(hass)
    (network,) = routes.async_networks()
    assert network["asking_since"] is None
    stop()


async def test_a_bridge_removed_while_asking_ticks(
    hass: HomeAssistant,
    routes: XrayZigbee2MqttRoutes,
) -> None:
    """Test a request of a bridge that is removed says it runs no more."""
    home = await Home(hass).async_set_up()
    await async_ask(hass, routes, home.bridge)
    ticks: list[str] = []
    stop = async_dispatcher_connect(
        hass,
        SIGNAL_XRAY_ZIGBEE2MQTT_ROUTES_CHANGED,
        callback(lambda: ticks.append("tick")),
    )

    dr.async_get(hass).async_remove_device(home.bridge)
    await hass.async_block_till_done()

    assert ticks == ["tick"]
    assert not _listening(hass)
    stop()


async def test_a_bridge_removed_while_spook_was_away(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    mqtt_mock: MqttMockHAClient,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test the routes of a bridge removed while Spook did not run stay gone."""
    freezer.move_to(ASKED)
    stop = await async_setup_xray_links(hass)
    routes = async_get_zigbee2mqtt_routes(hass)
    assert routes is not None
    home = await Home(hass).async_set_up()
    await async_ask(hass, routes, home.bridge)
    (asked,) = _asked(mqtt_mock)
    await _answer(hass, freezer, _chain().answer(asked["transaction"]))
    freezer.tick(timedelta(seconds=11))
    async_fire_time_changed(hass)
    await hass.async_block_till_done()
    assert COORDINATOR in hass_storage[STORAGE_KEY]["data"]["maps"]
    stop()

    dr.async_get(hass).async_remove_device(home.bridge)
    await hass.async_block_till_done()
    # A restart: nothing held in memory, all read from disk again.
    del hass.data[DATA_XRAY_ZIGBEE2MQTT_ROUTES_MEMORY]
    stop = await async_setup_xray_links(hass)
    freezer.tick(timedelta(seconds=11))
    async_fire_time_changed(hass)
    await hass.async_block_till_done()

    assert hass_storage[STORAGE_KEY]["data"]["maps"] == {}
    stop()


async def test_asked_only_once_the_broker_has_the_subscription(
    hass: HomeAssistant,
    mqtt_mock: MqttMockHAClient,
    routes: XrayZigbee2MqttRoutes,
) -> None:
    """Test the request waits for the broker to confirm, for a fast answer."""
    home = await Home(hass).async_set_up()

    asking = asyncio.ensure_future(routes.async_ask(home.bridge))
    for _ in range(10):
        await asyncio.sleep(0)
    assert _listening(hass)
    assert not _asked(mqtt_mock)

    await async_confirm_subscriptions(hass, asking)
    await asking
    assert len(_asked(mqtt_mock)) == 1


async def test_asked_all_the_same_when_the_broker_does_not_confirm(
    hass: HomeAssistant,
    mqtt_mock: MqttMockHAClient,
    routes: XrayZigbee2MqttRoutes,
) -> None:
    """Test a confirmation that does not come only puts the request off."""
    home = await Home(hass).async_set_up()

    network = await async_ask(hass, routes, home.bridge, confirmed=False)

    assert len(_asked(mqtt_mock)) == 1
    assert network["asking_since"] == ASKED.isoformat()


async def test_a_neighbour_only_heard_that_joined_another_network(
    hass: HomeAssistant,
    mqtt_mock: MqttMockHAClient,
    freezer: FrozenDateTimeFactory,
    routes: XrayZigbee2MqttRoutes,
) -> None:
    """Test a node only in a router's table, now of another bridge, is gone.

    Zigbee2MQTT lists in `nodes` only what is in its database: a neighbour
    of another network, heard by a router, is in `links` alone.
    """
    home = await Home(hass).async_set_up()
    await async_ask(hass, routes, home.bridge)
    (asked,) = _asked(mqtt_mock)
    stranger = "0x00158d0000000b01"
    await _answer(
        hass,
        freezer,
        _chain()
        .stranger(stranger, 0x7A7A)
        .hears(HALLWAY, stranger, 60)
        .answer(asked["transaction"]),
    )
    found = await async_read_links(hass)
    assert found is not None
    assert (_node(stranger), _node(HALLWAY)) in _by_ends(list(found.links))

    other = Zigbee2Mqtt(hass, base_topic="other", coordinator="0x00124b0000000002")
    await other.async_bridge()
    await other.async_device(stranger, "Neighbour's plug")

    found = await async_read_links(hass)
    assert found is not None
    assert (_node(stranger), _node(HALLWAY)) not in _by_ends(list(found.links))


async def test_a_node_in_two_maps_is_of_the_newer_one(
    hass: HomeAssistant,
    mqtt_mock: MqttMockHAClient,
    freezer: FrozenDateTimeFactory,
    routes: XrayZigbee2MqttRoutes,
) -> None:
    """Test a router without a device that moved networks is only in its new one.

    A node is in one network at a time. Without a device in Home Assistant,
    like one kept out of discovery, only the maps say where it is: the
    newer one does.
    """
    first = await Home(hass).async_set_up()
    second = Zigbee2Mqtt(hass, base_topic="other", coordinator="0x00124b0000000002")
    second_bridge = await second.async_bridge()
    hidden = "0x00158d0000000c01"

    await async_ask(hass, routes, first.bridge)
    (asked,) = _asked(mqtt_mock)
    await _answer(
        hass,
        freezer,
        _chain()
        .stranger(hidden, 0x0C01)
        .hears(HALLWAY, hidden, 120)
        .answer(asked["transaction"]),
    )

    freezer.tick(timedelta(hours=1))
    await async_ask(hass, routes, second_bridge)
    transaction = _asked(mqtt_mock)[-1]["transaction"]
    freezer.tick(timedelta(minutes=2))
    async_fire_mqtt_message(
        hass,
        "other/bridge/response/networkmap",
        NetworkMap("0x00124b0000000002")
        .node(hidden, 0x0C02, "Router")
        .hears("0x00124b0000000002", hidden, 200, routes_home="ACTIVE")
        .answer(transaction),
    )
    await hass.async_block_till_done()

    found = await async_read_links(hass)
    assert found is not None
    ends = _by_ends(list(found.links))
    assert (_node(hidden), _node("0x00124b0000000002")) in ends
    assert (_node(hidden), _node(HALLWAY)) not in ends


async def test_a_bridge_that_went_offline_while_waiting(
    hass: HomeAssistant,
    mqtt_mock: MqttMockHAClient,
    routes: XrayZigbee2MqttRoutes,
) -> None:
    """Test a bridge offline by the time the broker confirmed is not asked."""
    home = await Home(hass).async_set_up()

    asking = asyncio.ensure_future(routes.async_ask(home.bridge))
    for _ in range(10):
        await asyncio.sleep(0)
    async_fire_mqtt_message(hass, "zigbee2mqtt/bridge/state", '{"state":"offline"}')
    await async_confirm_subscriptions(hass, asking)

    with pytest.raises(RefusedError) as refused:
        await asking
    assert refused.value.reason == REFUSED_OFFLINE
    assert not _asked(mqtt_mock)
    assert not _listening(hass)


async def test_a_node_with_a_device_is_of_its_bridge_whatever_maps_say(
    hass: HomeAssistant,
    mqtt_mock: MqttMockHAClient,
    freezer: FrozenDateTimeFactory,
    routes: XrayZigbee2MqttRoutes,
) -> None:
    """Test a newer map of another network that hears a router leaves its routes."""
    first = await Home(hass).async_set_up()
    second = Zigbee2Mqtt(hass, base_topic="other", coordinator="0x00124b0000000002")
    second_bridge = await second.async_bridge()

    await async_ask(hass, routes, first.bridge)
    (asked,) = _asked(mqtt_mock)
    await _answer(hass, freezer, _chain().answer(asked["transaction"]))
    before = await async_read_links(hass)
    assert before is not None

    freezer.tick(timedelta(hours=1))
    await async_ask(hass, routes, second_bridge)
    transaction = _asked(mqtt_mock)[-1]["transaction"]
    async_fire_mqtt_message(
        hass,
        "other/bridge/response/networkmap",
        NetworkMap("0x00124b0000000002")
        .stranger(HALLWAY, 0x1A2B)
        .hears("0x00124b0000000002", HALLWAY, 20)
        .answer(transaction),
    )
    await hass.async_block_till_done()

    found = await async_read_links(hass)
    assert found is not None
    assert set(_by_ends(list(found.links))) == set(_by_ends(list(before.links)))


async def test_a_coordinator_is_of_its_own_bridge_whatever_maps_say(
    hass: HomeAssistant,
    mqtt_mock: MqttMockHAClient,
    freezer: FrozenDateTimeFactory,
    routes: XrayZigbee2MqttRoutes,
) -> None:
    """Test a newer map of another network that hears a coordinator leaves its map."""
    first = await Home(hass).async_set_up()
    second = Zigbee2Mqtt(hass, base_topic="other", coordinator="0x00124b0000000002")
    second_bridge = await second.async_bridge()

    await async_ask(hass, routes, first.bridge)
    (asked,) = _asked(mqtt_mock)
    await _answer(hass, freezer, _chain().answer(asked["transaction"]))
    before = await async_read_links(hass)
    assert before is not None

    freezer.tick(timedelta(hours=1))
    await async_ask(hass, routes, second_bridge)
    transaction = _asked(mqtt_mock)[-1]["transaction"]
    async_fire_mqtt_message(
        hass,
        "other/bridge/response/networkmap",
        NetworkMap("0x00124b0000000002")
        .stranger(COORDINATOR, 0x0000)
        .hears("0x00124b0000000002", COORDINATOR, 20)
        .answer(transaction),
    )
    await hass.async_block_till_done()

    found = await async_read_links(hass)
    assert found is not None
    assert set(_by_ends(list(found.links))) == set(_by_ends(list(before.links)))


async def test_link_quality_off_is_no_problem_with_a_map_without_links(
    hass: HomeAssistant,
    mqtt_mock: MqttMockHAClient,
    freezer: FrozenDateTimeFactory,
    routes: XrayZigbee2MqttRoutes,
) -> None:
    """Test a kept map that has no links still says what there is: nothing."""
    zigbee2mqtt = Zigbee2Mqtt(hass)
    bridge = await zigbee2mqtt.async_bridge()
    await zigbee2mqtt.async_device(HALLWAY, "Hallway plug", link_quality=False)

    await async_ask(hass, routes, bridge)
    (asked,) = _asked(mqtt_mock)
    await _answer(hass, freezer, NetworkMap(COORDINATOR).answer(asked["transaction"]))

    found = await async_read_links(hass)
    assert found is not None
    assert [source.problem for source in found.sources] == [None]
    assert not found.links
