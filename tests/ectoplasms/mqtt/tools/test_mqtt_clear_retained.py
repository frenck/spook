"""Tests for the spook__mqtt_clear_retained tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.core import Context
from homeassistant.helpers.llm import LLMContext, ToolInput

from custom_components.spook.llm_tools import base as llm_tools
from custom_components.spook.ectoplasms.mqtt.tools.mqtt_clear_retained import (
    SpookTool,
)
import pytest

from ..conftest import async_load_spook_translations, async_unload_mqtt

if TYPE_CHECKING:
    from collections.abc import AsyncGenerator

    from pytest_homeassistant.common import MockUser
    from pytest_homeassistant.typing import MqttMockHAClient

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import ToolResult

    from ..conftest import FakeBroker

# More topics than the tool lists at once.
MANY = 250

OLD_SENSOR = {
    "zigbee2mqtt/old_sensor": b'{"temperature": 20.5}',
    "zigbee2mqtt/old_sensor/availability": b"offline",
}


@pytest.fixture
async def tools(
    hass: HomeAssistant, broker: FakeBroker, mqtt_mock: MqttMockHAClient
) -> AsyncGenerator[None]:
    """Set MQTT up, and find Spook's tools."""
    _ = mqtt_mock
    await async_load_spook_translations(hass)
    await llm_tools.async_setup_spook_tools(hass)
    yield
    await async_unload_mqtt(hass, broker)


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
        ToolInput(
            tool_name=SpookTool.name, tool_args={"wait_seconds": 0.05, **tool_args}
        ),
        LLMContext(
            platform="test",
            context=None if user is None else Context(user_id=user.id),
            language="en",
            assistant="conversation",
            device_id=None,
        ),
    )


def test_destructive() -> None:
    """A model is told clearing changes what stays."""
    assert not SpookTool.annotations.read_only
    assert SpookTool.annotations.destructive


@pytest.mark.usefixtures("tools")
async def test_lists_only_by_default(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    broker: FakeBroker,
) -> None:
    """Without dry_run, it lists and clears nothing."""
    broker.retained.update(OLD_SENSOR)

    result = await _call(hass, hass_admin_user, topics=["zigbee2mqtt/old_sensor/#"])

    assert not result.error
    assert result.data["cleared"] is False
    assert result.data["count"] == len(OLD_SENSOR)
    assert result.data["topics"] == list(OLD_SENSOR)
    assert broker.published == []
    assert broker.retained == OLD_SENSOR


@pytest.mark.usefixtures("tools")
async def test_clears_when_asked(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    broker: FakeBroker,
) -> None:
    """With dry_run false, each topic is cleared, like the action does."""
    broker.retained.update(OLD_SENSOR)

    result = await _call(
        hass, hass_admin_user, topics=["zigbee2mqtt/old_sensor/#"], dry_run=False
    )

    assert result.data["cleared"] is True
    assert broker.published == [(topic, b"", 1, True) for topic in OLD_SENSOR]
    assert broker.retained == {}


@pytest.mark.usefixtures("tools")
async def test_many_topics_listed_up_to_a_limit(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    broker: FakeBroker,
) -> None:
    """A long list is cut short, and says how many more there are."""
    broker.retained.update(
        {f"zigbee2mqtt/device_{number:03}": b"{}" for number in range(MANY)}
    )

    result = await _call(hass, hass_admin_user, topics=["zigbee2mqtt/#"])

    assert result.data["count"] == MANY
    assert len(result.data["topics"]) == llm_tools.MAX_LIMIT
    assert result.data["more_topics"] == MANY - llm_tools.MAX_LIMIT


@pytest.mark.usefixtures("tools")
@pytest.mark.parametrize(
    ("topics", "says"),
    [
        (["#"], "only wildcards"),
        (["zigbee2mqtt/#/state"], "Not a valid MQTT topic filter"),
    ],
)
async def test_refused_filters(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    broker: FakeBroker,
    topics: list[str],
    says: str,
) -> None:
    """A filter of only wildcards, or one MQTT does not take, is refused."""
    broker.retained.update(OLD_SENSOR)

    result = await _call(hass, hass_admin_user, topics=topics, dry_run=False)

    assert result.error
    assert says in result.data["error"]
    assert broker.subscribed == []
    assert broker.published == []


@pytest.mark.usefixtures("tools")
async def test_refused_for_a_non_admin(
    hass: HomeAssistant,
    hass_read_only_user: MockUser,
    broker: FakeBroker,
) -> None:
    """Clearing what the broker keeps is for admins."""
    broker.retained.update(OLD_SENSOR)

    result = await _call(
        hass, hass_read_only_user, topics=["zigbee2mqtt/#"], dry_run=False
    )

    assert result.error
    assert broker.subscribed == []
    assert broker.retained == OLD_SENSOR


@pytest.mark.usefixtures("tools")
async def test_a_clear_the_broker_ignores(
    hass: HomeAssistant, hass_admin_user: MockUser, broker: FakeBroker
) -> None:
    """What the broker kept anyway is told, as a failure."""
    broker.retained.update(OLD_SENSOR)
    broker.ignores.add("zigbee2mqtt/old_sensor")

    result = await _call(
        hass, hass_admin_user, topics=["zigbee2mqtt/old_sensor/#"], dry_run=False
    )

    assert result.error
    assert result.data["cleared"] is False
    assert result.data["not_cleared"] == ["zigbee2mqtt/old_sensor"]
