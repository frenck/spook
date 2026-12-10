"""Tests for Zigbee's own rule: one rule, whichever reader has the tables.

ZHA's tests pin the rule itself, unchanged since it moved here. This pins
that Zigbee2MQTT's network map goes through the very same one: the same
tables, read by both, give the same links.
"""

# pylint: disable=redefined-outer-name
from __future__ import annotations

import json
from typing import TYPE_CHECKING

from pytest_homeassistant.common import async_fire_mqtt_message

from homeassistant.config_entries import ConfigEntryState
import pytest

from custom_components.spook.xray.links import async_setup_xray_links
from custom_components.spook.xray.links.zha import ZhaLinks
from custom_components.spook.xray.links.zigbee2mqtt_routes import (
    async_get_zigbee2mqtt_routes,
)
from tests.xray.links.xray_zigbee import COORDINATOR, Zigbee
from tests.xray.links.xray_zigbee2mqtt import (
    async_ask,
    NetworkMap,
    Zigbee2Mqtt,
    async_unload_mqtt,
)

if TYPE_CHECKING:
    from collections.abc import AsyncIterator

    from pytest_homeassistant.typing import MqttMockHAClient, MqttMockPahoClient

    from homeassistant.core import HomeAssistant

    from custom_components.spook.xray.links.link import Link

# The nodes, as ZHA writes them and as Zigbee2MQTT does.
NODES = {
    "hallway": ("00:15:8d:00:00:00:0a:01", 0x1A2B, "router"),
    "kitchen": ("00:15:8d:00:00:00:0a:02", 0x3C4D, "router"),
    "attic": ("00:15:8d:00:00:00:0a:04", 0x7A7B, "router"),
    "bedroom": ("00:15:8d:00:00:00:0a:03", 0x5E6F, "end_device"),
    "stranger": ("00:15:8d:00:00:00:0a:09", 0x0909, "router"),
}
# Who hears whom: router, node, link quality, relationship, sleeps.
HEARING = (
    ("coordinator", "hallway", 180, "Sibling", False),
    ("hallway", "coordinator", 170, "Parent", False),
    ("hallway", "kitchen", 150, "Sibling", False),
    ("kitchen", "hallway", 140, "Sibling", False),
    ("kitchen", "bedroom", 90, "Child", True),
    ("attic", "kitchen", 40, "Sibling", False),
    ("kitchen", "attic", 35, "Sibling", False),
    ("coordinator", "stranger", 70, "Sibling", False),
)
# Whose route home goes through whom, by its own table.
ROUTES = (("hallway", "coordinator"), ("kitchen", "hallway"))


def _ieee(name: str) -> str:
    """Return a node by its name, as ZHA writes it."""
    return COORDINATOR if name == "coordinator" else NODES[name][0]


def _z2m(name: str) -> str:
    """Return a node by its name, as Zigbee2MQTT writes it."""
    return "0x" + _ieee(name).replace(":", "")


def _nwk(name: str) -> int:
    """Return a node's network address by its name."""
    return 0x0000 if name == "coordinator" else NODES[name][1]


@pytest.fixture(autouse=True)
async def unloaded_at_the_end(
    hass: HomeAssistant,
    mqtt_mock: MqttMockHAClient,  # noqa: ARG001 # pylint: disable=unused-argument
    mqtt_client_mock: MqttMockPahoClient,
) -> AsyncIterator[None]:
    """Set MQTT up, and leave it and ZHA not loaded once the test is done."""
    yield
    for entry in hass.config_entries.async_entries("zha"):
        entry.mock_state(hass, ConfigEntryState.NOT_LOADED)
    await async_unload_mqtt(hass, mqtt_client_mock)


def _said(links: list[Link] | tuple[Link, ...]) -> set[tuple[object, ...]]:
    """Return what each link says, without where and when it was read."""
    return {
        (
            link.from_node,
            link.to_node,
            link.uses,
            link.known_from,
            link.value,
            link.strength,
            link.heard_by,
            link.to_home,
            link.sleeps,
        )
        for link in links
    }


async def _from_zha(hass: HomeAssistant) -> tuple[Link, ...]:
    """Return the links ZHA reads from the tables, as zigpy keeps them."""
    zigbee = Zigbee(hass)
    for name, (ieee, nwk, kind) in NODES.items():
        zigbee.add(ieee, nwk, kind, name)
    for router, node, lqi, relationship, sleeps in HEARING:
        zigbee.hears(
            _ieee(router),
            _ieee(node),
            lqi,
            kind="coordinator" if node == "coordinator" else NODES[node][2],
            relationship=relationship,
            sleeps=sleeps,
        )
    for router, next_hop in ROUTES:
        zigbee.routes_home(_ieee(router), _nwk(next_hop))
    return (await ZhaLinks(hass, zigbee.entry, lambda: None).async_read()).links


def _network_map() -> NetworkMap:
    """Return the same tables, as Zigbee2MQTT's network map gives them."""
    network = NetworkMap(_z2m("coordinator"))
    for name, (_, nwk, kind) in NODES.items():
        network.node(
            _z2m(name), nwk, {"router": "Router", "end_device": "EndDevice"}[kind]
        )
    relationships = {"Sibling": "sibling", "Parent": "parent", "Child": "child"}
    for router, node, lqi, relationship, sleeps in HEARING:
        network.hears(
            _z2m(router),
            _z2m(node),
            lqi,
            relationship=relationships[relationship],
            sleeps=sleeps,
            routes_home="ACTIVE" if (router, node) in ROUTES else None,
        )
    return network


async def _from_zigbee2mqtt(
    hass: HomeAssistant, mqtt_mock: MqttMockHAClient
) -> list[Link]:
    """Return the links of the same tables, asked of Zigbee2MQTT."""
    stop = await async_setup_xray_links(hass)
    routes = async_get_zigbee2mqtt_routes(hass)
    assert routes is not None
    zigbee2mqtt = Zigbee2Mqtt(hass)
    bridge = await zigbee2mqtt.async_bridge()
    for name in NODES:
        if name != "stranger":
            await zigbee2mqtt.async_device(_z2m(name), name)

    await async_ask(hass, routes, bridge)
    (call,) = (
        call
        for call in mqtt_mock.async_publish.call_args_list
        if call.args[0].endswith("/bridge/request/networkmap")
    )
    transaction = json.loads(call.args[1])["transaction"]
    async_fire_mqtt_message(
        hass,
        "zigbee2mqtt/bridge/response/networkmap",
        _network_map().answer(transaction),
    )
    await hass.async_block_till_done()

    (entry,) = hass.config_entries.async_entries("mqtt")
    links = routes.async_links(entry)
    stop()
    return links


async def test_zha_and_zigbee2mqtt_give_the_same_links(
    hass: HomeAssistant, mqtt_mock: MqttMockHAClient
) -> None:
    """Test the same tables give the same links, read by ZHA or from a map.

    With a route by a table, one worked out from hearing, a sleeping child,
    and two routers that only hear each other. The stranger is a router
    Home Assistant has no device for on Zigbee2MQTT's side, like one set
    to `homeassistant: false`: known by its address only.
    """
    from_zha = await _from_zha(hass)
    from_zigbee2mqtt = await _from_zigbee2mqtt(hass, mqtt_mock)

    assert _said(from_zigbee2mqtt) == _said(from_zha)
    # And it is not empty by accident: every kind of link is in it.
    assert {link.known_from for link in from_zha} == {
        "child",
        "route_table",
        "hearing",
    }
    assert any(not link.uses for link in from_zha)
    assert any(link.from_device is None for link in from_zigbee2mqtt)
