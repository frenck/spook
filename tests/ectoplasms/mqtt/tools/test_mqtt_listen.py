"""Tests for the spook__mqtt_listen tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import json

import asyncio
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import async_fire_mqtt_message

from homeassistant.core import Context
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.llm import LLMContext, ToolInput

from custom_components.spook.llm_tools import base as llm_tools
from custom_components.spook.ectoplasms.mqtt.tools import mqtt_listen
from custom_components.spook.ectoplasms.mqtt.tools.mqtt_listen import SpookTool
import pytest

from ..conftest import (
    async_confirm_late,
    async_load_spook_translations,
    async_unload_mqtt,
)

if TYPE_CHECKING:
    from collections.abc import AsyncGenerator

    from pytest_homeassistant.common import MockUser
    from pytest_homeassistant.typing import MqttMockHAClient

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import ToolResult

    from ..conftest import FakeBroker

# Short, so the tests do not wait; long enough to publish into.
WINDOW = 0.1

BRIDGE_STATE = b'{"state": "online"}'

# The most a call may take, scaled down, and a broker that takes a good
# part of it to confirm.
BUDGET = 1.0
SLOW_CONFIRM = 0.3

# More than the limit the test asks for: two kept, three only counted.
SENSORS = 5
LIMIT = 2


@pytest.fixture
async def client(
    hass: HomeAssistant, broker: FakeBroker, mqtt_mock: MqttMockHAClient
) -> AsyncGenerator[MqttMockHAClient]:
    """Set MQTT up, find Spook's tools, and return Home Assistant's client."""
    await async_load_spook_translations(hass)
    await llm_tools.async_setup_spook_tools(hass)
    yield mqtt_mock
    await async_unload_mqtt(hass, broker)


def _subscribed(client: MqttMockHAClient, topic_filters: list[str]) -> bool:
    """Return whether Home Assistant still holds any of these subscriptions."""
    return any(client.is_active_subscription(topic) for topic in topic_filters)


async def _call(
    hass: HomeAssistant, user: MockUser | None, **tool_args: Any
) -> ToolResult:
    """Call the tool the way Home Assistant would, quick to listen."""
    tool = next(
        tool
        for tool in llm_tools.async_get_spook_tools(hass)
        if tool.name == SpookTool.name
    )
    return await tool.async_call(
        hass,
        ToolInput(tool_name=SpookTool.name, tool_args={"seconds": WINDOW, **tool_args}),
        LLMContext(
            platform="test",
            context=None if user is None else Context(user_id=user.id),
            language="en",
            assistant="conversation",
            device_id=None,
        ),
    )


async def _listening(
    hass: HomeAssistant,
    client: MqttMockHAClient,
    user: MockUser,
    published: dict[str, bytes],
    **tool_args: Any,
) -> ToolResult:
    """Call the tool, publish while it listens, and return its answer.

    Published halfway the window, well after the broker confirmed.
    """
    for topic, payload in published.items():
        hass.loop.call_later(WINDOW / 2, async_fire_mqtt_message, hass, topic, payload)
    result = await _call(hass, user, **tool_args)

    # Every subscription it made is gone again.
    assert not _subscribed(client, tool_args["topics"])
    return result


def test_read_only() -> None:
    """A model is told listening changes nothing."""
    assert SpookTool.annotations.read_only
    assert not SpookTool.annotations.destructive


async def test_hears_what_is_published(
    hass: HomeAssistant,
    client: MqttMockHAClient,
    hass_admin_user: MockUser,
    broker: FakeBroker,
) -> None:
    """A message published in the window, JSON as what it holds."""
    result = await _listening(
        hass,
        client,
        hass_admin_user,
        {
            "zigbee2mqtt/bridge/event": b'{"type": "device_joined"}',
            "zigbee2mqtt/remote": b'{"action": "on"}',
        },
        topics=["zigbee2mqtt/bridge/#"],
    )

    assert not result.error, result.data
    assert result.data["subscribed"] is True
    assert result.data["topics"] == ["zigbee2mqtt/bridge/#"]
    [heard] = result.data["messages"]
    assert heard["topic"] == "zigbee2mqtt/bridge/event"
    assert heard["payload"] == {"type": "device_joined"}
    assert heard["retained"] is False
    assert heard["qos"] == 0
    assert heard["time"]
    assert broker.published == []


async def test_retained_left_out_unless_asked(
    hass: HomeAssistant,
    client: MqttMockHAClient,
    hass_admin_user: MockUser,
    broker: FakeBroker,
) -> None:
    """What the broker kept is counted, and only shown when asked for."""
    broker.retained["zigbee2mqtt/bridge/state"] = BRIDGE_STATE

    result = await _listening(
        hass, client, hass_admin_user, {}, topics=["zigbee2mqtt/bridge/#"]
    )

    assert result.data["messages"] == []
    assert result.data["skipped_retained"] == 1

    result = await _listening(
        hass,
        client,
        hass_admin_user,
        {},
        topics=["zigbee2mqtt/bridge/#"],
        retained=True,
    )

    [heard] = result.data["messages"]
    assert heard["topic"] == "zigbee2mqtt/bridge/state"
    assert heard["payload"] == {"state": "online"}
    assert heard["retained"] is True
    assert result.data["skipped_retained"] == 0


async def test_every_topic_capped_by_the_limit(
    hass: HomeAssistant, client: MqttMockHAClient, hass_admin_user: MockUser
) -> None:
    """A plain # works, and fills the limit; the rest is only counted."""
    result = await _listening(
        hass,
        client,
        hass_admin_user,
        {f"house/sensor_{number}": b"20.5" for number in range(SENSORS)},
        topics=["#"],
        limit=LIMIT,
    )

    assert [heard["topic"] for heard in result.data["messages"]] == [
        "house/sensor_0",
        "house/sensor_1",
    ]
    assert result.data["messages"][0]["payload"] == "20.5"
    assert result.data["more"] == SENSORS - LIMIT
    assert result.data["count"] == SENSORS


async def test_overlapping_filters_hear_a_message_once(
    hass: HomeAssistant, client: MqttMockHAClient, hass_admin_user: MockUser
) -> None:
    """Two filters that both match a topic, one message."""
    result = await _listening(
        hass,
        client,
        hass_admin_user,
        {"zigbee2mqtt/remote": b'{"action": "on"}'},
        topics=["zigbee2mqtt/#", "zigbee2mqtt/remote"],
    )

    assert result.data["count"] == 1


async def test_payloads_cleaned_and_cut(
    hass: HomeAssistant, client: MqttMockHAClient, hass_admin_user: MockUser
) -> None:
    """A secret in JSON is redacted, a long text cut, raw bytes only sized."""
    result = await _listening(
        hass,
        client,
        hass_admin_user,
        {
            "zigbee2mqtt/bridge/info": (
                b'{"config": {"mqtt": {"password": "hunter2", "user": "z2m"}}}'
            ),
            "house/log": b"y" * 500,
            "house/raw": b"\xff\xfe\x00",
            "house/lock": b"set user_code=1234 code_slot=3",
            # A text field that holds JSON encoded twice: its keys are
            # escaped, `\\"code\\"`.
            "house/keypad": json.dumps(
                {"event": json.dumps({"inner": json.dumps({"code": "5678"})})}
            ).encode(),
        },
        topics=["zigbee2mqtt/bridge/info", "house/+"],
    )

    payloads = {heard["topic"]: heard["payload"] for heard in result.data["messages"]}
    assert payloads["zigbee2mqtt/bridge/info"] == {
        "config": {"mqtt": {"password": "**REDACTED**", "user": "z2m"}}
    }
    assert payloads["house/log"].endswith("(500 characters)")
    assert payloads["house/raw"] == "<bytes of 3>"
    # A lock code in a text payload goes too; the slot it is for stays.
    assert payloads["house/lock"] == "set user_code=**REDACTED** code_slot=3"
    # An escaped key is judged without its backslash.
    assert payloads["house/keypad"] == {
        "event": json.dumps({"inner": json.dumps({"code": "**REDACTED**"})})
    }
    assert "hunter2" not in str(result.data)
    assert "1234" not in str(result.data)
    assert "5678" not in str(result.data)


async def test_a_broker_that_does_not_confirm(
    hass: HomeAssistant,
    client: MqttMockHAClient,
    hass_admin_user: MockUser,
    broker: FakeBroker,
) -> None:
    """No confirmation in time: an error, and nothing left subscribed."""
    broker.unconfirmed = []

    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(mqtt_listen, "_CONFIRM_TIMEOUT", 0.01)
        result = await _call(hass, hass_admin_user, topics=["zigbee2mqtt/#"])

    assert result.error
    assert result.data["subscribed"] is False
    assert result.data["topics"] == ["zigbee2mqtt/#"]
    assert "did not confirm" in result.data["error"]
    assert not _subscribed(client, ["zigbee2mqtt/#"])
    await async_confirm_late(hass, broker)


async def test_a_subscription_home_assistant_refuses(
    hass: HomeAssistant,
    client: MqttMockHAClient,  # noqa: ARG001 # pylint: disable=unused-argument
    hass_admin_user: MockUser,
) -> None:
    """Home Assistant refusing to subscribe: said, never an empty window."""
    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(
            "homeassistant.components.mqtt.async_subscribe",
            _refuse_to_subscribe,
        )
        result = await _call(hass, hass_admin_user, topics=["zigbee2mqtt/#"])

    assert result.error
    assert result.data["subscribed"] is False
    assert "could not subscribe" in result.data["error"]
    assert "messages" not in result.data


async def _refuse_to_subscribe(*_args: Any, **_kwargs: Any) -> None:
    """Refuse a subscription, the way Home Assistant's MQTT does."""
    msg = "Cannot subscribe to topic, MQTT is not connected"
    raise HomeAssistantError(msg)


async def test_a_slow_confirmation_comes_off_the_window(
    hass: HomeAssistant,
    client: MqttMockHAClient,  # noqa: ARG001 # pylint: disable=unused-argument
    hass_admin_user: MockUser,
    broker: FakeBroker,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Subscribing and listening together stay within the most a call takes.

    Scaled down: a call of at most a second, a broker that takes a good
    part of it to confirm. The whole window asked for no longer fits after.
    """
    monkeypatch.setattr(mqtt_listen, "MAX_SECONDS", BUDGET)
    monkeypatch.setattr(mqtt_listen, "_CONFIRM_TIMEOUT", BUDGET)
    broker.confirm_delay = SLOW_CONFIRM

    started = hass.loop.time()
    result = await _call(
        hass, hass_admin_user, topics=["zigbee2mqtt/#"], seconds=BUDGET
    )
    took = hass.loop.time() - started

    assert not result.error, result.data
    assert result.data["seconds"] <= BUDGET - SLOW_CONFIRM
    assert took < BUDGET + WINDOW


async def test_stops_listening_when_cancelled(
    hass: HomeAssistant, client: MqttMockHAClient, hass_admin_user: MockUser
) -> None:
    """A conversation that gives up leaves no subscription behind."""
    answer = asyncio.create_task(
        _call(hass, hass_admin_user, topics=["zigbee2mqtt/#"], seconds=30)
    )
    await asyncio.sleep(WINDOW)
    assert _subscribed(client, ["zigbee2mqtt/#"])

    answer.cancel()
    await asyncio.gather(answer, return_exceptions=True)

    assert not _subscribed(client, ["zigbee2mqtt/#"])


@pytest.mark.usefixtures("client")
async def test_refused_without_an_administrator(
    hass: HomeAssistant, hass_read_only_user: MockUser, broker: FakeBroker
) -> None:
    """Payloads can tell about people: a signed-in administrator only."""
    for user in (None, hass_read_only_user):
        result = await _call(hass, user, topics=["zigbee2mqtt/#"])
        assert result.error

    assert broker.subscribed == []


async def test_an_invalid_filter_is_refused(
    hass: HomeAssistant,
    client: MqttMockHAClient,  # noqa: ARG001 # pylint: disable=unused-argument
    hass_admin_user: MockUser,
    broker: FakeBroker,
) -> None:
    """A filter MQTT does not take is refused before subscribing."""
    result = await _call(hass, hass_admin_user, topics=["zigbee2mqtt/#/state"])

    assert result.error
    assert "Not a valid MQTT topic filter" in result.data["error"]
    assert broker.subscribed == []
