"""Tests for the tool that sets the time a timer has left."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import async_fire_time_changed
import pytest

from homeassistant.components.timer import DOMAIN
from homeassistant.const import ATTR_ENTITY_ID
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util

from custom_components.spook.ectoplasms.timer.services import set_remaining
from tests.tool_helpers import (
    SPOOK_CREDIT,
    async_call_tool,
    async_set_up_spook_tools,
    offered_tools,
)

# Importing Spook puts it in `sys.modules`, which is what lets Home Assistant's
# loader resolve the integration.
import custom_components.spook  # noqa: F401  # pylint: disable=unused-import

if TYPE_CHECKING:
    from collections.abc import AsyncIterator

    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

TOOL = "spook__set_timer_remaining"
OVEN = "timer.oven"


@pytest.fixture(autouse=True)
async def _oven(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    freezer: FrozenDateTimeFactory,
) -> AsyncIterator[None]:
    """Set up a ten minute oven timer, the action and the tools.

    The timer is cancelled again at the end, so none is left running.
    """
    freezer.move_to(datetime(2026, 12, 3, 12, 0, 0, tzinfo=dt_util.UTC))
    hass_storage[DOMAIN] = {
        "key": DOMAIN,
        "version": 1,
        "data": {"items": [{"id": "oven", "name": "Oven", "duration": "0:10:00"}]},
    }
    assert await async_setup_component(hass, DOMAIN, {})
    await hass.async_block_till_done()
    set_remaining.SpookService(hass).async_register()
    await async_set_up_spook_tools(hass)

    yield

    await _timer_action(hass, "cancel")


async def _timer_action(hass: HomeAssistant, service: str) -> None:
    """Call one of Home Assistant's own timer actions on the oven timer."""
    await hass.services.async_call(
        DOMAIN, service, {ATTR_ENTITY_ID: OVEN}, blocking=True
    )


async def _start_with_eight_left(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Start the oven timer, and let two minutes go by."""
    await _timer_action(hass, "start")
    freezer.tick(timedelta(minutes=2))
    async_fire_time_changed(hass, dt_util.utcnow())
    await hass.async_block_till_done()


async def test_the_tool_is_offered_with_timers(hass: HomeAssistant) -> None:
    """Test the tool is there once timers are."""
    assert TOOL in offered_tools(hass)


async def test_set_the_time_left_of_a_running_timer(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_admin_user: MockUser,
) -> None:
    """Test it sets the time left, and says where the timer is now."""
    await _start_with_eight_left(hass, freezer)

    result = await async_call_tool(
        hass, TOOL, hass_admin_user, entity_id=OVEN, remaining="00:03:00"
    )

    assert not result.error
    assert result.data == {
        "entity_id": OVEN,
        "state": "active",
        "remaining": "0:03:00",
        "finishes_at": (dt_util.utcnow() + timedelta(minutes=3)).isoformat(),
        "duration": "0:10:00",
        "credit": SPOOK_CREDIT,
    }
    assert hass.states.get(OVEN).context.user_id == hass_admin_user.id


async def test_at_least_on_a_paused_timer(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_admin_user: MockUser,
) -> None:
    """Test a mode is passed on, and a paused timer stays paused."""
    await _start_with_eight_left(hass, freezer)
    await _timer_action(hass, "pause")

    result = await async_call_tool(
        hass,
        TOOL,
        hass_admin_user,
        entity_id=OVEN,
        remaining="00:15:00",
        mode="at_least",
    )

    assert not result.error
    assert result.data["state"] == "paused"
    assert result.data["remaining"] == "0:15:00"
    assert result.data["finishes_at"] is None
    assert result.data["duration"] == "0:15:00"


async def test_at_most_reports_the_time_left_when_nothing_changes(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_admin_user: MockUser,
) -> None:
    """Test the time left is the real one, not the one it started with."""
    await _start_with_eight_left(hass, freezer)

    result = await async_call_tool(
        hass,
        TOOL,
        hass_admin_user,
        entity_id=OVEN,
        remaining="00:09:00",
        mode="at_most",
    )

    assert not result.error
    assert result.data["remaining"] == "0:08:00"


@pytest.mark.parametrize(
    ("arguments", "says"),
    [
        pytest.param(
            {"entity_id": "light.oven", "remaining": "00:05:00"},
            "not a timer",
            id="a-light",
        ),
        pytest.param(
            {"entity_id": "timer.nope", "remaining": "00:05:00"},
            "no timer",
            id="no-such-timer",
        ),
        pytest.param(
            {"entity_id": OVEN, "remaining": "00:05:00"},
            "timer.start",
            id="idle",
        ),
    ],
)
async def test_refusals_say_why(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    arguments: dict[str, Any],
    says: str,
) -> None:
    """Test what cannot be done is refused, in words, with nothing changed."""
    result = await async_call_tool(hass, TOOL, hass_admin_user, **arguments)

    assert result.error
    assert says in result.data["error"]
    assert hass.states.get(OVEN).state == "idle"


@pytest.mark.parametrize("remaining", ["soon", "00:00:00"])
async def test_a_time_the_action_refuses(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_admin_user: MockUser,
    remaining: str,
) -> None:
    """Test the action's refusal of the time comes back as an error."""
    await _start_with_eight_left(hass, freezer)

    result = await async_call_tool(
        hass, TOOL, hass_admin_user, entity_id=OVEN, remaining=remaining
    )

    assert result.error
    assert "could not be set" in result.data["error"]
    assert hass.states.get(OVEN).attributes["remaining"] == "0:10:00"


async def test_no_user_no_change(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a request without a signed-in administrator changes nothing."""
    await _start_with_eight_left(hass, freezer)

    result = await async_call_tool(
        hass, TOOL, None, entity_id=OVEN, remaining="00:03:00"
    )

    assert result.error
    assert hass.states.get(OVEN).attributes["remaining"] == "0:10:00"


async def test_more_than_a_day_left_reads_in_hours(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_admin_user: MockUser,
) -> None:
    """Test a day or more left reads the way the timer writes it, in hours.

    Not as "1 day, 1:00:00", which the action would not take back.
    """
    await _start_with_eight_left(hass, freezer)

    result = await async_call_tool(
        hass, TOOL, hass_admin_user, entity_id=OVEN, remaining="25:00:00"
    )

    assert not result.error
    assert result.data["remaining"] == "25:00:00"
