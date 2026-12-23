"""Tests for the numbers of a sensor's window, kept in memory for conditions.

A real recorder with hourly statistics imported, see `conftest.py`. The
recorder's "5 minutes worked out" is played by adding its run and firing
its event, the way it does both.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import asyncio
from datetime import date, timedelta
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from pytest_homeassistant.common import async_fire_time_changed
from pytest_homeassistant.components.recorder.common import (
    async_wait_recording_done,
    do_adhoc_statistics,
)

from homeassistant.const import EVENT_RECORDER_5MIN_STATISTICS_GENERATED
from homeassistant.helpers import translation
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util

from custom_components.spook.const import DOMAIN
from custom_components.spook.recorder_database import (
    value_history,
    value_history_cache,
)
from custom_components.spook.recorder_database.history import HistoryNotKnownError
from custom_components.spook.recorder_database.questions import RecorderDidNotAnswer
from custom_components.spook.recorder_database.value_history_cache import (
    DATA_VALUE_HISTORY,
    async_use_value_history,
)
import pytest
from tests.recorder_database.conftest import (
    LAST_BLOCK,
    TEMPERATURE,
    TEMPERATURES,
    async_add_temperature,
    local,
)

if TYPE_CHECKING:
    from datetime import datetime

    from freezegun.api import FrozenDateTimeFactory

    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.freeze_time("2026-06-17 10:03:20+00:00")

TODAY = {"period": "today"}


@pytest.fixture(autouse=True)
def auto_enable_custom_integrations(
    recorder_db_url: str,
    enable_custom_integrations: None,
) -> None:
    """Prepare the recorder's database before Home Assistant starts."""
    _ = recorder_db_url, enable_custom_integrations


@pytest.fixture(autouse=True)
async def recorder(recorder_mock: Any, hass: HomeAssistant) -> None:
    """Start Home Assistant in Amsterdam, with a recorder and statistics."""
    _ = recorder_mock
    await hass.config.async_set_time_zone("Europe/Amsterdam")
    assert await async_setup_component(hass, "homeassistant", {})
    hass.config.components.add(DOMAIN)
    await translation.async_load_integrations(hass, {DOMAIN})
    await async_add_temperature(hass)


async def _five_minutes_worked_out(hass: HomeAssistant) -> None:
    """Have the recorder work out the 5 minutes that just ended, and say so."""
    do_adhoc_statistics(hass)
    await async_wait_recording_done(hass)
    hass.bus.async_fire(EVENT_RECORDER_5MIN_STATISTICS_GENERATED)
    await hass.async_block_till_done(wait_background_tasks=True)
    await async_wait_recording_done(hass)
    await hass.async_block_till_done(wait_background_tasks=True)


def _listening(hass: HomeAssistant) -> int:
    """Return how many listen for the recorder's statistics being worked out."""
    return hass.bus.async_listeners().get(EVENT_RECORDER_5MIN_STATISTICS_GENERATED, 0)


async def test_the_numbers_are_there_after_setup(hass: HomeAssistant) -> None:
    """Test the setup waits for the first read."""
    entry, release = await async_use_value_history(hass, TEMPERATURE, TODAY, None)

    values = entry.async_answer(LAST_BLOCK + timedelta(minutes=3))

    assert values.now.start == local(date(2026, 6, 17))
    assert values.now.end == LAST_BLOCK
    assert values.now.highest == TEMPERATURES[date(2026, 6, 17)][0]
    release()


async def test_the_same_question_is_shared(hass: HomeAssistant) -> None:
    """Test two conditions asking the same thing share one entry."""
    listening = _listening(hass)

    first, release_first = await async_use_value_history(hass, TEMPERATURE, TODAY, None)
    second, release_second = await async_use_value_history(
        hass, TEMPERATURE, {"period": "today"}, None
    )
    other, release_other = await async_use_value_history(
        hass, TEMPERATURE, TODAY, "day_before"
    )

    assert first is second
    assert other is not first
    assert _listening(hass) == listening + 1

    release_first()
    release_other()
    assert hass.data[DATA_VALUE_HISTORY].entries

    release_second()
    assert DATA_VALUE_HISTORY not in hass.data
    assert _listening(hass) == listening


async def test_a_whole_5_minutes_is_answered_until_the_recorder_is_done(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test right after a whole 5 minutes, the window ends where the recorder is.

    A time trigger at 08:00 checks the condition before the recorder has
    worked out the 5 minutes that just ended. It gets the numbers up to
    5 minutes earlier, not an error, and those 5 minutes once they are done.
    """
    entry, release = await async_use_value_history(hass, TEMPERATURE, TODAY, None)
    freezer.move_to(LAST_BLOCK + timedelta(minutes=5, seconds=3))

    values = entry.async_answer(LAST_BLOCK + timedelta(minutes=5, seconds=3))
    assert values.now.end == LAST_BLOCK

    await _five_minutes_worked_out(hass)

    values = entry.async_answer(LAST_BLOCK + timedelta(minutes=5, seconds=10))
    assert values.now.end == LAST_BLOCK + timedelta(minutes=5)
    release()


async def test_a_recorder_further_behind_is_not_answered_for(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test numbers more than the last 5 minutes behind are not an answer.

    The recorder is stuck or stopped: the window of now is not known, and
    the check never answers from an old window.
    """
    entry, release = await async_use_value_history(hass, TEMPERATURE, TODAY, None)
    freezer.move_to(LAST_BLOCK + timedelta(minutes=10, seconds=3))

    with pytest.raises(HistoryNotKnownError) as caught:
        entry.async_answer(LAST_BLOCK + timedelta(minutes=10, seconds=3))
    assert caught.value.translation_key == "value_history_not_yet"

    # The read it started is in, but the recorder is not done yet.
    await hass.async_block_till_done(wait_background_tasks=True)
    with pytest.raises(HistoryNotKnownError):
        entry.async_answer(LAST_BLOCK + timedelta(minutes=10, seconds=3))
    release()


async def test_read_again_when_the_recorder_has_new_statistics(
    hass: HomeAssistant,
) -> None:
    """Test the recorder's event reads again, so late statistics come along."""
    entry, release = await async_use_value_history(
        hass, TEMPERATURE, {"period": "yesterday"}, None
    )
    reads = 0
    original = value_history.read_statistics

    def _counting(*args: Any) -> Any:
        nonlocal reads
        reads += 1
        return original(*args)

    with patch.object(value_history, "read_statistics", _counting):
        hass.bus.async_fire(EVENT_RECORDER_5MIN_STATISTICS_GENERATED)
        await hass.async_block_till_done(wait_background_tasks=True)
        await async_wait_recording_done(hass)
        await hass.async_block_till_done(wait_background_tasks=True)

    assert reads == 1
    assert entry.async_answer(LAST_BLOCK).now.highest is not None
    release()


@pytest.mark.parametrize(
    "end",
    [
        pytest.param(LAST_BLOCK + timedelta(minutes=10), id="short"),
        # The first 5 minutes of today: without them there is nothing at all.
        pytest.param(local(date(2026, 6, 18)) + timedelta(minutes=5), id="empty"),
    ],
)
async def test_statistics_that_come_in_during_a_read(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, end: datetime
) -> None:
    """Test a read that missed the new statistics by a moment is done again.

    It asked just before the recorder was done, and is still on its way when
    the recorder says so. Nothing else would read again for 5 minutes.
    """
    entry, release = await async_use_value_history(hass, TEMPERATURE, TODAY, None)
    assert await async_setup_component(hass, "sensor", {})
    freezer.move_to(end - timedelta(minutes=4))
    hass.states.async_set(
        TEMPERATURE,
        "19",
        {
            "device_class": "temperature",
            "state_class": "measurement",
            "unit_of_measurement": "°C",
        },
    )
    await async_wait_recording_done(hass)

    now = end + timedelta(seconds=3)
    freezer.move_to(now)
    asked = asyncio.Event()
    arrives = asyncio.Event()
    original = value_history_cache.async_read_values

    async def _slow(*args: Any) -> Any:
        try:
            return await original(*args)
        finally:
            asked.set()
            await arrives.wait()

    with patch.object(value_history_cache, "async_read_values", _slow):
        with pytest.raises(HistoryNotKnownError):
            entry.async_answer(now)
        await asked.wait()

        do_adhoc_statistics(hass)
        await async_wait_recording_done(hass)
        hass.bus.async_fire(EVENT_RECORDER_5MIN_STATISTICS_GENERATED)
        arrives.set()
        await hass.async_block_till_done(wait_background_tasks=True)

    assert entry.async_answer(now).now.end == end
    release()


async def test_today_waits_for_its_first_minutes(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test right after midnight today is today, not known until it has 5 minutes."""
    entry, release = await async_use_value_history(hass, TEMPERATURE, TODAY, None)
    midnight = local(date(2026, 6, 18))

    freezer.move_to(midnight + timedelta(seconds=3))
    async_fire_time_changed(hass, midnight)
    await hass.async_block_till_done(wait_background_tasks=True)

    # Not yesterday's answer, and no read of a window with nothing in it.
    with pytest.raises(HistoryNotKnownError) as err:
        entry.async_answer(dt_util.utcnow())
    assert err.value.translation_key == "value_history_not_yet"
    assert entry.loading_for is not None
    assert entry.loading_for.start < midnight

    freezer.move_to(midnight + timedelta(minutes=5, seconds=3))
    hass.bus.async_fire(EVENT_RECORDER_5MIN_STATISTICS_GENERATED)
    await hass.async_block_till_done(wait_background_tasks=True)

    assert entry.loading_for.start == midnight
    assert entry.loading_for.end == midnight + timedelta(minutes=5)
    release()


async def test_the_recorder_not_answering(hass: HomeAssistant) -> None:
    """Test a read the recorder did not answer says so, and is tried again."""
    with patch.object(
        value_history,
        "async_ask_in_time",
        side_effect=RecorderDidNotAnswer("busy"),
    ):
        entry, release = await async_use_value_history(hass, TEMPERATURE, TODAY, None)

    with pytest.raises(HistoryNotKnownError) as caught:
        entry.async_answer(LAST_BLOCK)
    assert caught.value.translation_key == "history_recorder_busy"

    hass.bus.async_fire(EVENT_RECORDER_5MIN_STATISTICS_GENERATED)
    await hass.async_block_till_done(wait_background_tasks=True)
    await async_wait_recording_done(hass)
    await hass.async_block_till_done(wait_background_tasks=True)

    assert entry.async_answer(LAST_BLOCK).now.highest is not None
    release()


async def test_not_kept_by_the_recorder(hass: HomeAssistant) -> None:
    """Test a sensor the recorder does not keep has nothing to keep in memory."""
    with (
        patch.object(
            value_history.get_instance(hass), "entity_filter", lambda _: False
        ),
        pytest.raises(HistoryNotKnownError) as caught,
    ):
        await async_use_value_history(hass, TEMPERATURE, TODAY, None)

    assert caught.value.translation_key == "history_entity_excluded"
    assert DATA_VALUE_HISTORY not in hass.data
