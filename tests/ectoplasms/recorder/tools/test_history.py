"""Tests for the spook__history tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from datetime import datetime, timedelta
from typing import TYPE_CHECKING

from pytest_homeassistant.components.recorder.common import (
    async_wait_recording_done,
)

from homeassistant.util import dt as dt_util

import pytest

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.recorder.tools.conftest import CallTool

# A fixed time from before the recorder starts, so today is the same day
# all through a test, whenever it runs.
pytestmark = pytest.mark.freeze_time("2026-06-15 12:00:00+00:00")

_NAME = "spook__history"
TEN_MINUTES = 600
DOOR = "binary_sensor.front_door"


@pytest.fixture
async def door(hass: HomeAssistant, freezer: FrozenDateTimeFactory) -> datetime:
    """Give the front door history: open from 10 to 20 minutes, asked at 30."""
    began = dt_util.utcnow()
    for minutes, state in ((1, "off"), (10, "on"), (20, "off")):
        freezer.move_to(began + timedelta(minutes=minutes))
        hass.states.async_set(DOOR, state)
    await async_wait_recording_done(hass)
    freezer.move_to(began + timedelta(minutes=30))
    return began


async def test_answers_all_four(
    call: CallTool, hass_admin_user: MockUser, door: datetime
) -> None:
    """Test the tool answers every question about the window."""
    result = await call(
        _NAME, hass_admin_user, entity_id=DOOR, state="on", in_the_last="00:25:00"
    )

    assert not result.error
    assert result.data["window_start"].startswith("2026-06-15T12:")
    assert result.data["was"] is True
    assert result.data["time_spent_seconds"] == TEN_MINUTES
    assert result.data["how_often"] == 1
    assert result.data["last_time"] == (door + timedelta(minutes=20)).isoformat()
    assert result.data["window_start"] == (door + timedelta(minutes=5)).isoformat()


@pytest.mark.usefixtures("door", "spook_translations")
async def test_a_period(call: CallTool, hass_admin_user: MockUser) -> None:
    """Test a calendar period is a window too.

    Today started before this recorder did, so it cannot know, and says so.
    """
    result = await call(
        _NAME, hass_admin_user, entity_id=DOOR, state="on", period="today"
    )

    assert result.error
    assert "the recorder has history from" in result.data["error"]


@pytest.mark.usefixtures("door")
@pytest.mark.parametrize(
    "window",
    [
        {},
        {"in_the_last": "01:00:00", "period": "today"},
        {"in_the_last": "nonsense"},
        {"in_the_last": "00:00:00"},
    ],
)
async def test_a_window_is_needed(
    call: CallTool, hass_admin_user: MockUser, window: dict[str, str]
) -> None:
    """Test without exactly one good window, the tool says what to give."""
    result = await call(_NAME, hass_admin_user, entity_id=DOOR, state="on", **window)

    assert result.error


@pytest.mark.usefixtures("door", "spook_translations")
async def test_unknown_says_why(call: CallTool, hass_admin_user: MockUser) -> None:
    """Test a window older than the recorder keeps is refused, with the reason."""
    result = await call(
        _NAME,
        hass_admin_user,
        entity_id=DOOR,
        state="on",
        in_the_last="720:00:00",
    )

    assert result.error
    assert "keeps 10 days of history" in result.data["error"]


@pytest.mark.usefixtures("door")
async def test_without_a_user_it_tells_nothing(call: CallTool) -> None:
    """Test the history of a door tells where people are, so not to no one."""
    result = await call(_NAME, None, entity_id=DOOR, state="on", in_the_last="00:25:00")

    assert result.error
    assert "signed-in administrator" in result.data["error"]
