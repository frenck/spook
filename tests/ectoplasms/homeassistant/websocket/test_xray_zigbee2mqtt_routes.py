"""Tests for asking Zigbee2MQTT for its routes over the wire, and what it says.

What the request does is tested in `tests/xray/links/test_zigbee2mqtt_routes.py`:
these hold what the two commands and the tick add.
"""

from __future__ import annotations

import asyncio
from datetime import timedelta
import json
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import async_fire_mqtt_message, async_fire_time_changed

import pytest

from tests.bare_spook_helpers import bare_spook
from tests.xray.links.xray_zigbee2mqtt import (
    async_confirm_subscriptions,
    NetworkMap,
    Zigbee2Mqtt,
    async_unload_mqtt,
    error_answer,
)

if TYPE_CHECKING:
    from collections.abc import AsyncIterator

    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.typing import (
        MockHAClientWebSocket,
        MqttMockHAClient,
        MqttMockPahoClient,
        WebSocketGenerator,
    )

    from homeassistant.core import HomeAssistant

ROUTES = "spook/xray/zigbee2mqtt_routes"
ASK = "spook/xray/zigbee2mqtt_routes_ask"
LINKS = "spook/xray/links"
SUBSCRIBE = "spook/xray/subscribe"

COORDINATOR = "0x00124b0000000001"
PLUG = "0x00158d0000000a01"

# Past the wait before a tick.
_PAST_TICK = timedelta(seconds=2)


@pytest.fixture(name="set_up_spook")
def fixture_set_up_spook(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    skip_dependency_setup: None,
) -> Any:
    """Return what sets Spook up, without its repairs, actions and platforms."""
    _ = skip_dependency_setup
    return bare_spook(hass, monkeypatch)


@pytest.fixture(autouse=True)
async def mqtt_unloaded_at_the_end(
    hass: HomeAssistant,
    mqtt_mock: MqttMockHAClient,  # noqa: ARG001 # pylint: disable=unused-argument
    mqtt_client_mock: MqttMockPahoClient,
) -> AsyncIterator[None]:
    """Set MQTT up, and leave it not loaded once the test is done."""
    yield
    await async_unload_mqtt(hass, mqtt_client_mock)


async def _call(
    hass: HomeAssistant, client: MockHAClientWebSocket, **message: Any
) -> dict[str, Any]:
    """Send a command, and return its response.

    A request waits for the broker to confirm X-ray listens: see
    `async_confirm_subscriptions`.
    """
    await client.send_json_auto_id(message)
    response = asyncio.ensure_future(client.receive_json())
    if message["type"] == ASK:
        await async_confirm_subscriptions(hass, response)
    return await response


async def _home(hass: HomeAssistant) -> tuple[str, str]:
    """Announce a Zigbee2MQTT with one plug. Return the bridge and the plug."""
    zigbee2mqtt = Zigbee2Mqtt(hass)
    bridge = await zigbee2mqtt.async_bridge()
    plug = await zigbee2mqtt.async_device(PLUG, "Hallway plug")
    return bridge, plug


def _transaction(mqtt_mock: MqttMockHAClient) -> str:
    """Return the transaction of the one request sent."""
    (call,) = (
        call
        for call in mqtt_mock.async_publish.call_args_list
        if call.args[0] == "zigbee2mqtt/bridge/request/networkmap"
    )
    return json.loads(call.args[1])["transaction"]


async def test_admins_only(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
    mqtt_mock: MqttMockHAClient,
    set_up_spook: Any,
) -> None:
    """Test a person who is no administrator can neither ask nor look."""
    await set_up_spook()
    bridge, _ = await _home(hass)
    client = await hass_ws_client(hass, hass_read_only_access_token)

    for message in ({"type": ROUTES}, {"type": ASK, "bridge": bridge}):
        response = await _call(hass, client, **message)
        assert not response["success"]
        assert response["error"]["code"] == "unauthorized"
    assert not mqtt_mock.async_publish.call_args_list


async def test_ask_look_and_tick(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    mqtt_mock: MqttMockHAClient,
    freezer: FrozenDateTimeFactory,
    set_up_spook: Any,
) -> None:
    """Test asking, the network while it runs and after, and both ticks."""
    await set_up_spook()
    bridge, plug = await _home(hass)
    client = await hass_ws_client(hass)
    msg_id = (await _call(hass, client, type=SUBSCRIBE))["id"]

    response = await _call(hass, client, type=ROUTES)
    assert response["success"], response
    (network,) = response["result"]["networks"]
    assert network["bridge"] == bridge
    assert network["asking_since"] is None
    assert network["taken"] is None

    response = await _call(hass, client, type=ASK, bridge=bridge)
    assert response["success"], response
    assert response["result"]["asking_since"] is not None
    assert set(response["result"]) == {
        "bridge",
        "entry_id",
        "topic",
        "devices",
        "asking_since",
        "taken",
        "unanswered",
        "failure",
    }
    assert plug in response["result"]["devices"]

    freezer.tick(_PAST_TICK)
    async_fire_time_changed(hass)
    event = await client.receive_json()
    assert event["id"] == msg_id
    assert "zigbee2mqtt_routes" in event["event"]["changed"]

    network = (
        NetworkMap(COORDINATOR)
        .node(PLUG, 0x1A2B, "Router")
        .hears(COORDINATOR, PLUG, 230)
    )
    async_fire_mqtt_message(
        hass,
        "zigbee2mqtt/bridge/response/networkmap",
        network.answer(_transaction(mqtt_mock)),
    )
    await hass.async_block_till_done()
    freezer.tick(_PAST_TICK)
    async_fire_time_changed(hass)
    event = await client.receive_json()
    assert "zigbee2mqtt_routes" in event["event"]["changed"]

    (network_row,) = (await _call(hass, client, type=ROUTES))["result"]["networks"]
    assert network_row["asking_since"] is None
    assert network_row["taken"] is not None

    response = await _call(hass, client, type=LINKS)
    (link,) = response["result"]["links"]
    assert (link["from"], link["to"]) == (plug, bridge)
    assert link["measured"]["exact"] is False
    assert link["behind"] == [plug]


async def test_an_error_on_the_wire(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    mqtt_mock: MqttMockHAClient,
    set_up_spook: Any,
) -> None:
    """Test Zigbee2MQTT's error comes through as it gave it."""
    await set_up_spook()
    bridge, _ = await _home(hass)
    client = await hass_ws_client(hass)
    assert (await _call(hass, client, type=ASK, bridge=bridge))["success"]

    async_fire_mqtt_message(
        hass,
        "zigbee2mqtt/bridge/response/networkmap",
        error_answer(_transaction(mqtt_mock), "Network is busy"),
    )
    await hass.async_block_till_done()

    (network,) = (await _call(hass, client, type=ROUTES))["result"]["networks"]
    assert network["failure"]["reason"] == "error"
    assert network["failure"]["error"] == "Network is busy"


async def test_refused_with_its_code(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    mqtt_mock: MqttMockHAClient,
    set_up_spook: Any,
) -> None:
    """Test a refusal answers with the code of why, and sends nothing."""
    await set_up_spook()
    bridge, plug = await _home(hass)
    client = await hass_ws_client(hass)

    response = await _call(hass, client, type=ASK, bridge=plug)
    assert response["error"]["code"] == "not_found"

    mqtt_mock.connected = False
    response = await _call(hass, client, type=ASK, bridge=bridge)
    assert response["error"]["code"] == "not_connected"
    mqtt_mock.connected = True

    async_fire_mqtt_message(hass, "zigbee2mqtt/bridge/state", '{"state":"offline"}')
    await hass.async_block_till_done()
    response = await _call(hass, client, type=ASK, bridge=bridge)
    assert response["error"]["code"] == "offline"

    assert not [
        call
        for call in mqtt_mock.async_publish.call_args_list
        if call.args[0].endswith("/bridge/request/networkmap")
    ]
