"""Tests for reading the history of one entity from a real recorder.

States are written at moments the test picks, and each way the recorder
cannot know is asked for.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import asyncio
from datetime import datetime, timedelta
import threading
import time
from typing import TYPE_CHECKING, Any
from unittest.mock import PropertyMock, patch

from pytest_homeassistant.components.recorder.common import (
    async_wait_recording_done,
)

from homeassistant.components.recorder.core import Recorder
from homeassistant.helpers import translation
from homeassistant.helpers.recorder import get_instance
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util

from custom_components.spook.const import DOMAIN
from custom_components.spook.recorder_database import history
from custom_components.spook.recorder_database.history import (
    HistoryNotKnownError,
    async_answer_from_recorder,
)
from custom_components.spook.recorder_database.questions import (
    RECORDER_ANSWERS_WITHIN,
    RecorderDidNotAnswer,
)
import pytest

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory

    from homeassistant.core import Event, HomeAssistant

DOOR = "binary_sensor.front_door"
TWICE = 2


@pytest.fixture(autouse=True)
def auto_enable_custom_integrations(
    recorder_db_url: str,
    enable_custom_integrations: None,
) -> None:
    """Prepare the recorder's database before Home Assistant starts.

    The recorder fixtures insist on going first, and the shared fixture that
    enables custom integrations starts Home Assistant.
    """
    _ = recorder_db_url, enable_custom_integrations


class TestReadingTheRecorder:
    """Answers straight from a real recorder."""

    @pytest.fixture(autouse=True)
    async def recorder(self, recorder_mock: Any, hass: HomeAssistant) -> None:
        """Start Home Assistant with a recorder."""
        _ = recorder_mock
        assert await async_setup_component(hass, "homeassistant", {})
        hass.config.components.add(DOMAIN)
        await translation.async_load_integrations(hass, {DOMAIN})

    async def _record(
        self,
        hass: HomeAssistant,
        freezer: FrozenDateTimeFactory,
        *changes: tuple[float, str],
    ) -> datetime:
        """Write states at minutes from now on, and return when it began."""
        began = dt_util.utcnow()
        for minutes, state in changes:
            freezer.move_to(began + timedelta(minutes=minutes))
            hass.states.async_set(DOOR, state)
        await async_wait_recording_done(hass)
        return began

    async def test_answers_from_the_recorder(
        self, hass: HomeAssistant, freezer: FrozenDateTimeFactory
    ) -> None:
        """Test the recorded changes answer all four questions."""
        began = await self._record(
            hass, freezer, (1, "off"), (10, "on"), (20, "off"), (30, "on")
        )
        freezer.move_to(began + timedelta(minutes=40))

        answers, start, end = await async_answer_from_recorder(
            hass, DOOR, "on", {"in_the_last": timedelta(minutes=35)}
        )

        assert end == began + timedelta(minutes=40)
        assert start == began + timedelta(minutes=5)
        assert answers.was
        assert answers.time_spent == timedelta(minutes=20)
        assert answers.how_often == TWICE
        assert answers.last_time == end

    async def test_state_at_the_start_of_the_window(
        self, hass: HomeAssistant, freezer: FrozenDateTimeFactory
    ) -> None:
        """Test the state before the window is read too, and not counted as going in."""
        began = await self._record(hass, freezer, (1, "on"), (30, "off"))
        freezer.move_to(began + timedelta(minutes=40))

        answers, _, _ = await async_answer_from_recorder(
            hass, DOOR, "on", {"in_the_last": timedelta(minutes=30)}
        )

        assert answers.was
        assert answers.how_often == 0
        assert answers.time_spent == timedelta(minutes=20)

    async def test_what_is_still_queued_is_read_too(
        self, hass: HomeAssistant, freezer: FrozenDateTimeFactory
    ) -> None:
        """Test a change a moment ago, not written yet, is in the answer."""
        began = await self._record(hass, freezer, (1, "off"))
        freezer.move_to(began + timedelta(minutes=5))
        hass.states.async_set(DOOR, "on")
        freezer.move_to(began + timedelta(minutes=6))

        answers, _, _ = await async_answer_from_recorder(
            hass, DOOR, "on", {"in_the_last": timedelta(minutes=4)}
        )

        assert answers.how_often == 1

    async def test_a_change_still_being_written_is_read_too(
        self, hass: HomeAssistant, freezer: FrozenDateTimeFactory
    ) -> None:
        """Test an empty queue is not taken for a change that is written.

        The recorder takes a change off its queue before it writes it, and
        says nothing is pending in between.
        """
        began = await self._record(hass, freezer, (1, "off"))
        freezer.move_to(began + timedelta(minutes=5))
        taken = threading.Event()
        release = threading.Event()
        # pylint: disable-next=protected-access
        write = Recorder._process_state_changed_event_into_session  # noqa: SLF001

        def _held(recorder: Recorder, event: Event) -> None:
            if event.data["entity_id"] == DOOR:
                taken.set()
                release.wait(10)
            write(recorder, event)

        with patch.object(Recorder, "_process_state_changed_event_into_session", _held):
            try:
                hass.states.async_set(DOOR, "on")
                assert await hass.async_add_executor_job(taken.wait, 10)
                freezer.move_to(began + timedelta(minutes=6))

                asking = hass.async_create_task(
                    async_answer_from_recorder(
                        hass, DOOR, "on", {"in_the_last": timedelta(minutes=4)}
                    )
                )
                # Room for an answer that does not wait, in real time: the
                # loop's clock is frozen.
                for _ in range(50):
                    if asking.done():
                        break
                    await hass.async_add_executor_job(time.sleep, 0.01)
            finally:
                release.set()
            answers, _, _ = await asking

        assert answers.how_often == 1

    async def test_older_than_recorded(
        self, hass: HomeAssistant, freezer: FrozenDateTimeFactory
    ) -> None:
        """Test a window starting before the first row is not known."""
        began = await self._record(hass, freezer, (1, "on"))
        freezer.move_to(began + timedelta(minutes=10))

        with pytest.raises(HistoryNotKnownError) as caught:
            await async_answer_from_recorder(
                hass, DOOR, "on", {"in_the_last": timedelta(hours=2)}
            )

        assert caught.value.translation_key == "history_before_recorded"

    async def test_older_than_kept(
        self, hass: HomeAssistant, freezer: FrozenDateTimeFactory
    ) -> None:
        """Test a window older than the recorder keeps is not known."""
        await self._record(hass, freezer, (1, "on"))

        with pytest.raises(HistoryNotKnownError) as caught:
            await async_answer_from_recorder(
                hass, DOOR, "on", {"in_the_last": timedelta(days=30)}
            )

        assert caught.value.translation_key == "history_before_keep_days"
        assert str(caught.value) == (
            "History is not known that far back: the recorder keeps 10 days of "
            "history. Pick a shorter window, or have the recorder keep more days"
        )

    async def test_excluded_entity(self, hass: HomeAssistant) -> None:
        """Test an entity the recorder does not keep is not known."""
        with (
            patch.object(get_instance(hass), "entity_filter", lambda _: False),
            pytest.raises(HistoryNotKnownError) as caught,
        ):
            await async_answer_from_recorder(
                hass, DOOR, "on", {"in_the_last": timedelta(minutes=5)}
            )

        assert caught.value.translation_key == "history_entity_excluded"
        assert caught.value.translation_placeholders == {"entity_id": DOOR}

    async def test_recorder_did_not_answer(
        self, hass: HomeAssistant, freezer: FrozenDateTimeFactory
    ) -> None:
        """Test a recorder that does not answer in time is not known."""
        began = await self._record(hass, freezer, (1, "on"))
        freezer.move_to(began + timedelta(minutes=10))

        with (
            patch.object(
                history, "async_ask_in_time", side_effect=RecorderDidNotAnswer
            ),
            pytest.raises(HistoryNotKnownError) as caught,
        ):
            await async_answer_from_recorder(
                hass, DOOR, "on", {"in_the_last": timedelta(minutes=5)}
            )

        assert caught.value.translation_key == "history_recorder_busy"

    async def test_the_state_before_unavailable_carries_through(
        self, hass: HomeAssistant, freezer: FrozenDateTimeFactory
    ) -> None:
        """Test a window starting while unavailable still knows what came before.

        The recorder hands only the state at the start: unavailable. The
        state before that is read too, so the door stays open through it.
        """
        began = await self._record(
            hass, freezer, (1, "on"), (10, "unavailable"), (30, "off")
        )
        freezer.move_to(began + timedelta(minutes=40))

        answers, _, _ = await async_answer_from_recorder(
            hass, DOOR, "on", {"in_the_last": timedelta(minutes=20)}
        )
        assert answers.was
        assert answers.how_often == 0
        assert answers.time_spent == timedelta(minutes=10)

        # Asked for unavailable itself, it is still there.
        answers, _, _ = await async_answer_from_recorder(
            hass, DOOR, "unavailable", {"in_the_last": timedelta(minutes=20)}
        )
        assert answers.time_spent == timedelta(minutes=10)

    async def test_unavailable_since_before_what_is_kept(
        self, hass: HomeAssistant, freezer: FrozenDateTimeFactory
    ) -> None:
        """Test a state hidden behind unavailable, older than kept, is not known.

        The door may have been open all along. Saying it was not would be a
        yes under a Not. Asked for unavailable itself, it answers.
        """
        began = await self._record(hass, freezer, (1, "on"), (10, "unavailable"))
        freezer.move_to(began + timedelta(days=11))

        with pytest.raises(HistoryNotKnownError) as caught:
            await async_answer_from_recorder(
                hass, DOOR, "on", {"in_the_last": timedelta(minutes=20)}
            )
        assert caught.value.translation_key == "history_state_before_kept"

        answers, _, _ = await async_answer_from_recorder(
            hass, DOOR, "unavailable", {"in_the_last": timedelta(minutes=20)}
        )
        assert answers.time_spent == timedelta(minutes=20)

    async def test_a_change_right_now_counts(
        self, hass: HomeAssistant, freezer: FrozenDateTimeFactory
    ) -> None:
        """Test a door opening at the very moment it is asked about was open."""
        began = await self._record(hass, freezer, (1, "off"), (10, "on"))

        answers, _, end = await async_answer_from_recorder(
            hass, DOOR, "on", {"in_the_last": timedelta(minutes=5)}
        )
        assert end == began + timedelta(minutes=10)
        assert answers.was
        assert answers.how_often == 1
        assert answers.last_time == end

    async def test_recording_switched_off_is_not_known(
        self, hass: HomeAssistant, freezer: FrozenDateTimeFactory
    ) -> None:
        """Test history is not known while recording is switched off.

        The recorder drops what happens meanwhile, so no record is not no.
        """
        began = await self._record(hass, freezer, (1, "off"))
        freezer.move_to(began + timedelta(minutes=10))
        get_instance(hass).set_enable(False)

        try:
            with pytest.raises(HistoryNotKnownError) as caught:
                await async_answer_from_recorder(
                    hass, DOOR, "on", {"in_the_last": timedelta(minutes=5)}
                )
        finally:
            get_instance(hass).set_enable(True)

        assert caught.value.translation_key == "history_recording_off"
        assert "Recording is switched off" in str(caught.value)

    async def test_nothing_written_yet_is_written_first(
        self, hass: HomeAssistant, freezer: FrozenDateTimeFactory
    ) -> None:
        """Test what is queued is written before asking where history starts.

        Until the first states are written, the recorder does not know where
        its history starts, and every window would be refused.
        """
        began = await self._record(hass, freezer, (1, "on"))
        freezer.move_to(began + timedelta(minutes=10))
        instance = get_instance(hass)
        written = hass.loop.create_future()
        oldest_ts = instance.states_manager.oldest_ts

        with (
            patch.object(history, "async_queue_barrier", return_value=written),
            patch.object(
                type(instance.states_manager),
                "oldest_ts",
                new_callable=PropertyMock,
                side_effect=lambda: oldest_ts if written.done() else None,
            ),
        ):
            hass.loop.call_soon(written.set_result, None)
            answers, _, _ = await async_answer_from_recorder(
                hass, DOOR, "on", {"in_the_last": timedelta(minutes=5)}
            )

        assert answers.was

    async def test_a_stopped_recorder_is_not_waited_for(
        self, hass: HomeAssistant, freezer: FrozenDateTimeFactory
    ) -> None:
        """Test a recorder that stopped at shutdown is not waited for."""
        began = await self._record(hass, freezer, (1, "on"))
        freezer.move_to(began + timedelta(minutes=10))
        never = hass.loop.create_future()

        with (
            patch.object(get_instance(hass), "stop_requested", new=True, create=True),
            patch.object(history, "async_queue_barrier", return_value=never),
        ):
            answers, _, _ = await async_answer_from_recorder(
                hass, DOOR, "on", {"in_the_last": timedelta(minutes=5)}
            )

        assert answers.was

    async def test_a_stalled_flush_is_busy(
        self, hass: HomeAssistant, freezer: FrozenDateTimeFactory
    ) -> None:
        """Test a recorder that never commits does not keep the answer waiting."""
        began = await self._record(hass, freezer, (1, "on"))
        freezer.move_to(began + timedelta(minutes=10))
        never = hass.loop.create_future()

        with patch.object(history, "async_queue_barrier", return_value=never):
            asking = hass.async_create_task(
                async_answer_from_recorder(
                    hass, DOOR, "on", {"in_the_last": timedelta(minutes=5)}
                )
            )
            await asyncio.sleep(0)
            assert not asking.done()

            # The loop's clock follows the frozen one.
            freezer.tick(timedelta(seconds=RECORDER_ANSWERS_WITHIN + 1))
            with pytest.raises(HistoryNotKnownError) as caught:
                await asking

        assert caught.value.translation_key == "history_recorder_busy"
        # The recorder's own future is left alone.
        assert not never.cancelled()
        never.cancel()
