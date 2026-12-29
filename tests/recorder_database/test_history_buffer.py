"""Tests for the recent history of an entity, kept in memory.

A real recorder, states written at moments the test picks. Pinned: the
listener goes on before the load and what arrives during it wins, the
buffer is shared and let go with the last user, a longer window loads
further back, and what no window reaches is dropped.
"""

# pylint: disable=wrong-import-order,redefined-outer-name,protected-access
from __future__ import annotations

import asyncio
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from pytest_homeassistant.components.recorder.common import (
    async_wait_recording_done,
)

from homeassistant.core import State
from homeassistant.helpers.recorder import get_instance
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util

from custom_components.spook.recorder_database import history_buffer
from custom_components.spook.recorder_database.history import (
    Change,
    HistoryNotKnownError,
    answer,
)
from custom_components.spook.recorder_database.history_buffer import (
    DATA_HISTORY_BUFFERS,
    async_use_history_buffer,
    with_queued,
)
import pytest

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory

    from homeassistant.core import HomeAssistant

DOOR = "binary_sensor.front_door"


@pytest.fixture(autouse=True)
def auto_enable_custom_integrations(
    recorder_db_url: str,
    enable_custom_integrations: None,
) -> None:
    """Prepare the recorder's database before Home Assistant starts."""
    _ = recorder_db_url, enable_custom_integrations


@pytest.fixture(autouse=True)
async def recorder(recorder_mock: Any, hass: HomeAssistant) -> None:
    """Start Home Assistant with a recorder."""
    _ = recorder_mock
    assert await async_setup_component(hass, "homeassistant", {})


async def _record(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, *changes: tuple[float, str]
) -> datetime:
    """Write states at minutes from now on, and return when it began."""
    began = dt_util.utcnow()
    for minutes, state in changes:
        freezer.move_to(began + timedelta(minutes=minutes))
        hass.states.async_set(DOOR, state)
    await async_wait_recording_done(hass)
    return began


def _states(changes: list[Change]) -> list[str | None]:
    """Return the states of changes, in order."""
    return [change.state for change in changes]


async def test_loads_the_window_and_keeps_up(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test the recorded history is loaded, and live changes join it."""
    began = await _record(hass, freezer, (1, "off"), (5, "on"), (8, "off"))
    freezer.move_to(began + timedelta(minutes=10))

    buffer, release = await async_use_history_buffer(hass, DOOR, timedelta(hours=1))
    changes, known_from = buffer.async_changes(dt_util.utcnow())

    assert _states(changes) == ["off", "on", "off"]
    assert known_from <= began

    freezer.move_to(began + timedelta(minutes=11))
    hass.states.async_set(DOOR, "on")
    hass.states.async_set(DOOR, "on", {"brightness": 1})

    changes, _ = buffer.async_changes(dt_util.utcnow())
    assert _states(changes) == ["off", "on", "off", "on"]
    assert changes[-1].timestamp == (began + timedelta(minutes=11)).timestamp()

    release()
    assert DOOR not in hass.data[DATA_HISTORY_BUFFERS]


async def test_a_change_during_the_load_wins(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a change that lands while the recorder is asked is not lost.

    The recorder's rows from that change on are dropped: the live one is
    the truth, and it is not counted twice.
    """
    began = await _record(hass, freezer, (1, "off"))
    freezer.move_to(began + timedelta(minutes=5))

    real_read = history_buffer.async_read_changes

    async def _read_while_the_door_opens(*args: Any, **kwargs: Any) -> list[Change]:
        hass.states.async_set(DOOR, "on")
        await async_wait_recording_done(hass)
        return await real_read(*args, **kwargs)

    with patch.object(
        history_buffer, "async_read_changes", side_effect=_read_while_the_door_opens
    ):
        buffer, release = await async_use_history_buffer(hass, DOOR, timedelta(hours=1))

    changes, _ = buffer.async_changes(dt_util.utcnow())
    assert _states(changes) == ["off", "on"]
    release()


async def test_what_is_queued_before_the_listener_is_not_lost(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a change just before setup, not written yet, is in the buffer."""
    began = await _record(hass, freezer, (1, "off"))
    freezer.move_to(began + timedelta(minutes=5))
    hass.states.async_set(DOOR, "on")

    buffer, release = await async_use_history_buffer(hass, DOOR, timedelta(hours=1))

    changes, _ = buffer.async_changes(dt_util.utcnow())
    assert _states(changes) == ["off", "on"]
    release()


async def test_shared_and_let_go_with_the_last(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test conditions on one entity share a buffer, and the last one frees it."""
    await _record(hass, freezer, (1, "off"))

    first, release_first = await async_use_history_buffer(
        hass, DOOR, timedelta(hours=1)
    )
    second, release_second = await async_use_history_buffer(
        hass, DOOR, timedelta(minutes=10)
    )

    assert first is second
    assert first.reach == timedelta(hours=1)

    release_first()
    assert hass.data[DATA_HISTORY_BUFFERS][DOOR] is first
    assert first.reach == timedelta(minutes=10)

    release_second()
    assert DOOR not in hass.data[DATA_HISTORY_BUFFERS]
    assert first.unsubscribe is None

    # Let go, it no longer listens.
    hass.states.async_set(DOOR, "on")
    assert _states(first.changes) == ["off"]


async def test_a_longer_window_loads_further_back(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test the longest window wins, and what is missing is loaded."""
    began = await _record(hass, freezer, (1, "on"), (30, "off"), (50, "on"))
    freezer.move_to(began + timedelta(minutes=60))

    short, release_short = await async_use_history_buffer(
        hass, DOOR, timedelta(minutes=15)
    )
    assert _states(short.changes) == ["off", "on"]

    long, release_long = await async_use_history_buffer(
        hass, DOOR, timedelta(minutes=60)
    )
    assert long is short
    assert long.loading is not None
    await long.loading

    changes, known_from = long.async_changes(dt_util.utcnow())
    assert _states(changes) == ["on", "off", "on"]
    assert known_from == began

    release_short()
    release_long()


async def test_trims_what_no_window_reaches(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test old changes are dropped, but the state at the far end stays."""
    began = await _record(hass, freezer, (1, "off"))
    freezer.move_to(began + timedelta(minutes=2))

    buffer, release = await async_use_history_buffer(hass, DOOR, timedelta(minutes=10))
    for minutes, state in ((3, "on"), (4, "off"), (5, "on")):
        freezer.move_to(began + timedelta(minutes=minutes))
        hass.states.async_set(DOOR, state)

    freezer.move_to(began + timedelta(minutes=14, seconds=30))
    changes, known_from = buffer.async_changes(dt_util.utcnow())

    # The change at 4 is the state at the far end, 4:30.
    assert _states(changes) == ["off", "on"]
    assert known_from == began + timedelta(minutes=4, seconds=30)
    release()


async def test_unknown_while_loading(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a buffer still loading says so, and answers once it is in."""
    await _record(hass, freezer, (1, "off"))
    loaded = asyncio.Event()
    real_read = history_buffer.async_read_changes

    async def _slow_read(*args: Any, **kwargs: Any) -> list[Change]:
        await loaded.wait()
        return await real_read(*args, **kwargs)

    with (
        patch.object(history_buffer, "SETUP_WAITS", 0),
        patch.object(history_buffer, "async_read_changes", side_effect=_slow_read),
    ):
        buffer, release = await async_use_history_buffer(hass, DOOR, timedelta(hours=1))
        with pytest.raises(HistoryNotKnownError) as caught:
            buffer.async_changes(dt_util.utcnow())
        assert caught.value.translation_key == "history_loading"

        loaded.set()
        assert buffer.loading is not None
        await buffer.loading

    changes, _ = buffer.async_changes(dt_util.utcnow())
    assert _states(changes) == ["off"]
    release()


async def test_a_failed_load_is_tried_again(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a load that failed says so, and is tried again after a while."""
    began = await _record(hass, freezer, (1, "off"))

    with patch.object(
        history_buffer,
        "async_read_changes",
        side_effect=HistoryNotKnownError(
            translation_domain="spook", translation_key="history_recorder_busy"
        ),
    ):
        buffer, release = await async_use_history_buffer(hass, DOOR, timedelta(hours=1))

    with pytest.raises(HistoryNotKnownError) as caught:
        buffer.async_changes(dt_util.utcnow())
    assert caught.value.translation_key == "history_could_not_load"

    freezer.move_to(began + timedelta(minutes=5))
    with pytest.raises(HistoryNotKnownError):
        buffer.async_changes(dt_util.utcnow())
    assert buffer.loading is not None
    await buffer.loading

    changes, _ = buffer.async_changes(dt_util.utcnow())
    assert _states(changes) == ["off"]
    release()


async def test_excluded_entity_gets_no_buffer(hass: HomeAssistant) -> None:
    """Test an entity the recorder does not keep is refused right away."""
    with (
        patch.object(get_instance(hass), "entity_filter", lambda _: False),
        pytest.raises(HistoryNotKnownError) as caught,
    ):
        await async_use_history_buffer(hass, DOOR, timedelta(hours=1))

    assert caught.value.translation_key == "history_entity_excluded"
    assert DOOR not in hass.data.get(DATA_HISTORY_BUFFERS, {})


async def test_trimming_keeps_the_state_before_unavailable(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test the state that carries through unavailable is not trimmed away."""
    began = await _record(hass, freezer, (1, "off"))
    freezer.move_to(began + timedelta(minutes=2))

    buffer, release = await async_use_history_buffer(hass, DOOR, timedelta(minutes=10))
    for minutes, state in ((3, "on"), (4, "unavailable")):
        freezer.move_to(began + timedelta(minutes=minutes))
        hass.states.async_set(DOOR, state)

    freezer.move_to(began + timedelta(minutes=15))
    changes, _ = buffer.async_changes(dt_util.utcnow())

    assert _states(changes) == ["on", "unavailable"]
    answers = answer(changes, "on", began + timedelta(minutes=5), dt_util.utcnow())
    assert answers.time_spent == timedelta(minutes=10)
    release()


async def test_trimming_drops_flapping_before_the_cut(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test unavailable and unknown flapping before the far end is dropped.

    Only the state that carries through it and the state at the far end
    stay, or the buffer of an entity that keeps flapping grows forever.
    """
    began = await _record(hass, freezer, (1, "off"))
    freezer.move_to(began + timedelta(minutes=2))

    buffer, release = await async_use_history_buffer(hass, DOOR, timedelta(minutes=10))
    freezer.move_to(began + timedelta(minutes=3))
    hass.states.async_set(DOOR, "on")
    for minute in range(4, 35):
        freezer.move_to(began + timedelta(minutes=minute))
        hass.states.async_set(DOOR, "unknown" if minute % 2 else "unavailable")

    freezer.move_to(began + timedelta(minutes=40))
    changes, _ = buffer.async_changes(dt_util.utcnow())

    # On, the state at the far end (29), and what came from the far end on.
    assert _states(changes) == [
        "on",
        "unknown",
        *("unknown" if minute % 2 else "unavailable" for minute in range(30, 35)),
    ]
    answers = answer(changes, "on", began + timedelta(minutes=30), dt_util.utcnow())
    assert answers.time_spent == timedelta(minutes=10)
    release()


async def test_a_longer_window_keeps_one_state_before_unavailable(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test loading further back does not bring the carried state in twice."""
    began = await _record(hass, freezer, (1, "off"), (20, "on"), (40, "unavailable"))
    freezer.move_to(began + timedelta(minutes=60))

    short, release_short = await async_use_history_buffer(
        hass, DOOR, timedelta(minutes=15)
    )
    assert _states(short.changes) == ["on", "unavailable"]

    long, release_long = await async_use_history_buffer(
        hass, DOOR, timedelta(minutes=60)
    )
    assert long.loading is not None
    await long.loading

    changes, _ = long.async_changes(dt_util.utcnow())
    assert _states(changes) == ["off", "on", "unavailable"]
    # The recorder's own moment of going unavailable, not where a read began.
    assert changes[-1].timestamp == (began + timedelta(minutes=40)).timestamp()
    release_short()
    release_long()


async def test_what_is_not_kept_stays_not_known(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test unavailable since before what is kept stays unknown through trims."""
    began = await _record(hass, freezer, (1, "on"), (10, "unavailable"))
    freezer.move_to(began + timedelta(days=11))

    buffer, release = await async_use_history_buffer(hass, DOOR, timedelta(minutes=10))
    for minutes, state in ((1, "unknown"), (2, "unavailable")):
        freezer.move_to(began + timedelta(days=11, minutes=minutes))
        hass.states.async_set(DOOR, state)

    freezer.move_to(began + timedelta(days=11, minutes=20))
    changes, _ = buffer.async_changes(dt_util.utcnow())

    assert _states(changes) == [None, "unavailable"]
    assert changes[0].before_kept
    window = (began + timedelta(days=11, minutes=10), dt_util.utcnow())
    with pytest.raises(HistoryNotKnownError):
        answer(changes, "on", *window)
    assert answer(changes, "unavailable", *window).time_spent == timedelta(minutes=10)
    release()


async def test_trimming_keeps_a_stretch_ending_at_the_cut(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a change exactly at the far end keeps the state before it too."""
    began = await _record(hass, freezer, (1, "off"))
    freezer.move_to(began + timedelta(minutes=2))

    buffer, release = await async_use_history_buffer(hass, DOOR, timedelta(minutes=10))
    for minutes, state in ((3, "on"), (5, "off")):
        freezer.move_to(began + timedelta(minutes=minutes))
        hass.states.async_set(DOOR, state)

    freezer.move_to(began + timedelta(minutes=15))
    changes, _ = buffer.async_changes(dt_util.utcnow())

    assert _states(changes) == ["on", "off"]
    release()


async def test_a_failed_extension_is_tried_again(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a longer window that failed to load is tried again after a while.

    The shorter window, already loaded, keeps answering meanwhile.
    """
    began = await _record(hass, freezer, (1, "on"), (30, "off"), (50, "on"))
    freezer.move_to(began + timedelta(minutes=60))

    short, release_short = await async_use_history_buffer(
        hass, DOOR, timedelta(minutes=15)
    )
    with patch.object(
        history_buffer,
        "async_read_changes",
        side_effect=HistoryNotKnownError(
            translation_domain="spook", translation_key="history_recorder_busy"
        ),
    ):
        long, release_long = await async_use_history_buffer(
            hass, DOOR, timedelta(minutes=60)
        )
        # One buffer per entity: the longer window is asked of the same one.
        assert long is short
        assert long.loading is not None
        await long.loading

    changes, known_from = long.async_changes(dt_util.utcnow())
    assert _states(changes) == ["off", "on"]
    assert known_from > began

    freezer.move_to(began + timedelta(minutes=62))
    long.async_changes(dt_util.utcnow())
    assert long.loading is not None
    await long.loading

    changes, known_from = long.async_changes(dt_util.utcnow())
    assert _states(changes) == ["on", "off", "on"]
    assert known_from <= began + timedelta(minutes=2)
    release_short()
    release_long()


async def test_a_cancelled_setup_lets_go(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a setup cancelled while waiting for the load leaves no user behind."""
    await _record(hass, freezer, (1, "off"))
    never = asyncio.Event()

    async def _stuck_read(*_args: Any, **_kwargs: Any) -> list[Change]:
        await never.wait()
        return []

    with patch.object(history_buffer, "async_read_changes", side_effect=_stuck_read):
        setup = hass.async_create_task(
            async_use_history_buffer(hass, DOOR, timedelta(hours=1))
        )
        await asyncio.sleep(0)
        await asyncio.sleep(0)
        setup.cancel()
        with pytest.raises(asyncio.CancelledError):
            await setup

    assert DOOR not in hass.data[DATA_HISTORY_BUFFERS]


async def test_queued_states_written_meanwhile_count_once(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test states both queued and written by the time of the read count once.

    The queue is looked at before the read. A recorder that gets ready in
    between writes them, and then the read has them too.
    """
    began = dt_util.utcnow()
    queued = []
    for minutes, state in ((1, "off"), (10, "on"), (10, "off"), (20, "on")):
        freezer.move_to(began + timedelta(minutes=minutes))
        hass.states.async_set(DOOR, state)
        # Still in the queue when the buffer looks: the last two.
        if (minutes, state) in ((10, "off"), (20, "on")):
            queued.append(hass.states.get(DOOR))
    await async_wait_recording_done(hass)
    freezer.move_to(began + timedelta(minutes=30))

    with patch.object(
        get_instance(hass),
        "async_get_queued_states",
        return_value={DOOR: queued},
    ):
        buffer, release = await async_use_history_buffer(
            hass, DOOR, timedelta(minutes=25)
        )
        assert buffer.loading is not None
        await buffer.loading

    changes, _ = buffer.async_changes(dt_util.utcnow())
    # The switch back and forth at 10 stays, the on at 20 is there once.
    assert _states(changes) == ["off", "on", "off", "on"]
    assert changes[-1].timestamp == (began + timedelta(minutes=20)).timestamp()
    release()


async def test_no_trim_while_loading_further_back(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test time passing during a longer load loses nothing it did not read.

    Trimmed meanwhile, the far end would move past where the read stops,
    and the change kept there would be dropped in the merge.
    """
    began = await _record(hass, freezer, (1, "off"), (20, "on"))
    freezer.move_to(began + timedelta(minutes=40))
    short, release_short = await async_use_history_buffer(
        hass, DOOR, timedelta(minutes=10)
    )
    freezer.move_to(began + timedelta(minutes=45))
    hass.states.async_set(DOOR, "off")

    go_on = asyncio.Event()
    read = history_buffer.async_read_changes

    async def _slow_read(*args: Any) -> list[Change]:
        await go_on.wait()
        return await read(*args)

    with patch.object(history_buffer, "async_read_changes", _slow_read):
        using = hass.async_create_task(
            async_use_history_buffer(hass, DOOR, timedelta(minutes=40))
        )
        await asyncio.sleep(0)
        assert short.loading is not None
        assert not short.loading.done()

        # Long after: a check comes along while the read still runs.
        freezer.move_to(began + timedelta(minutes=90))
        short.async_changes(dt_util.utcnow())

        go_on.set()
        long, release_long = await using
        assert long is short
        await asyncio.wait_for(asyncio.shield(long.loading), 5)

    changes, _ = long.async_changes(dt_util.utcnow())
    answers = answer(changes, "off", began + timedelta(minutes=50), dt_util.utcnow())
    assert answers.time_spent == timedelta(minutes=40)
    release_short()
    release_long()


async def test_queued_states_count_when_loading_further_back(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a longer load takes in what is still queued, not only what is written."""
    began = await _record(hass, freezer, (1, "off"), (20, "on"))
    freezer.move_to(began + timedelta(minutes=60))
    short, release_short = await async_use_history_buffer(
        hass, DOOR, timedelta(minutes=15)
    )

    # Off at 30, still in the queue of a recorder that is not ready yet.
    freezer.move_to(began + timedelta(minutes=30))
    off = State(DOOR, "off")
    freezer.move_to(began + timedelta(minutes=60))
    with patch.object(
        get_instance(hass), "async_get_queued_states", return_value={DOOR: [off]}
    ):
        long, release_long = await async_use_history_buffer(
            hass, DOOR, timedelta(minutes=60)
        )
        assert long.loading is not None
        await long.loading

    assert long is short
    changes, _ = long.async_changes(dt_util.utcnow())
    assert _states(changes) == ["off", "on", "off"]
    release_short()
    release_long()


async def test_nothing_kept_while_nothing_is_known(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test changes are not piled up when loading failed and nothing is known.

    The next load reads them from the recorder anyway.
    """
    began = await _record(hass, freezer, (1, "off"))
    with patch.object(
        history_buffer,
        "async_read_changes",
        side_effect=HistoryNotKnownError(
            translation_domain="spook", translation_key="history_recorder_busy"
        ),
    ):
        buffer, release = await async_use_history_buffer(hass, DOOR, timedelta(hours=1))

    for minute in range(2, 50):
        freezer.move_to(began + timedelta(minutes=minute))
        hass.states.async_set(DOOR, "on" if minute % 2 else "off")

    assert buffer.changes == []
    release()


async def test_no_load_while_recording_is_switched_off(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test the buffer does not load history while recording is switched off."""
    await _record(hass, freezer, (1, "off"))
    get_instance(hass).set_enable(False)

    try:
        buffer, release = await async_use_history_buffer(hass, DOOR, timedelta(hours=1))
        with pytest.raises(HistoryNotKnownError) as caught:
            buffer.async_changes(dt_util.utcnow())
    finally:
        get_instance(hass).set_enable(True)

    assert caught.value.translation_key == "history_could_not_load"
    release()


async def test_a_queued_change_before_the_start_wins(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a queued change from before the window beats the written state.

    The recorder stamps the state at the start of a read with that start:
    the written off would land after the queued on, and hide it.
    """
    began = await _record(hass, freezer, (1, "off"))
    freezer.move_to(began + timedelta(minutes=45))
    on = State(DOOR, "on")
    freezer.move_to(began + timedelta(minutes=60))

    with patch.object(
        get_instance(hass), "async_get_queued_states", return_value={DOOR: [on]}
    ):
        buffer, release = await async_use_history_buffer(
            hass, DOOR, timedelta(minutes=10)
        )
        assert buffer.loading is not None
        await buffer.loading

    changes, _ = buffer.async_changes(dt_util.utcnow())
    answers = answer(changes, "on", began + timedelta(minutes=50), dt_util.utcnow())
    assert answers.time_spent == timedelta(minutes=10)
    release()


async def test_a_queued_unavailable_before_the_start_carries(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a queued unavailable from before the window keeps what it carries.

    The written on is the state before it: unavailable does not interrupt
    it, so the door was on the whole window.
    """
    began = await _record(hass, freezer, (1, "on"))
    freezer.move_to(began + timedelta(minutes=45))
    unavailable = State(DOOR, "unavailable")
    freezer.move_to(began + timedelta(minutes=60))

    with patch.object(
        get_instance(hass),
        "async_get_queued_states",
        return_value={DOOR: [unavailable]},
    ):
        buffer, release = await async_use_history_buffer(
            hass, DOOR, timedelta(minutes=10)
        )
        assert buffer.loading is not None
        await buffer.loading

    changes, _ = buffer.async_changes(dt_util.utcnow())
    answers = answer(changes, "on", began + timedelta(minutes=50), dt_util.utcnow())
    assert answers.time_spent == timedelta(minutes=10)
    release()


def test_a_queue_partly_written_keeps_every_change() -> None:
    """Test only what the recorder already wrote of the queue counts once.

    Written: off, then on at 10. Queued: that on, then off and on again at
    the very same moment. The last on is the state now.
    """
    start = dt_util.utcnow()
    at_1 = start.timestamp() + 60
    at_10 = start.timestamp() + 600
    loaded = [Change(at_1, "off"), Change(at_10, "on")]
    queued = [Change(at_10, "on"), Change(at_10, "off"), Change(at_10, "on")]

    assert with_queued(loaded, queued, start) == [
        Change(at_1, "off"),
        Change(at_10, "on"),
        Change(at_10, "off"),
        Change(at_10, "on"),
    ]
