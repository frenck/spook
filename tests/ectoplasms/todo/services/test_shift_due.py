"""Tests for the todo.shift_due action."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from datetime import date, datetime, time, timedelta
from typing import TYPE_CHECKING, Any

from homeassistant.exceptions import ServiceValidationError
from homeassistant.util import dt as dt_util
import pytest
import voluptuous as vol

from tests.ectoplasms.todo.todo_helpers import (
    EVERYTHING,
    FakeList,
    async_call,
    async_set_up_lists,
    make_item,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

MORNING = datetime(2026, 12, 5, 9, tzinfo=dt_util.UTC)
EVENING = datetime(2026, 12, 5, 19, tzinfo=dt_util.UTC)


def _chores() -> FakeList:
    """Return the chores: due on a day, due at a time, done, and never due."""
    return FakeList(
        "chores",
        make_item("Gutters", due=date(2026, 12, 5)),
        make_item("Bins", due=MORNING),
        make_item("Windows", done=True, due=date(2026, 12, 1)),
        make_item("Someday"),
    )


def _dues(chores: FakeList) -> dict[str, Any]:
    """Return when every chore is due."""
    return {entry.summary: entry.due for entry in chores.items}


async def test_a_week_later_for_what_is_still_to_do(hass: HomeAssistant) -> None:
    """Test a date moves by days, a time by the duration, the rest stays."""
    chores = _chores()
    await async_set_up_lists(hass, chores)

    response = await async_call(hass, "shift_due", "todo.chores", duration={"days": 7})

    assert _dues(chores) == {
        "Gutters": date(2026, 12, 12),
        "Bins": datetime(2026, 12, 12, 9, tzinfo=dt_util.UTC),
        "Windows": date(2026, 12, 1),
        "Someday": None,
    }
    assert chores.calls == [("update", "gutters"), ("update", "bins")]
    assert response == {
        "todo.chores": {
            "items": [
                {"uid": "gutters", "summary": "Gutters"},
                {"uid": "bins", "summary": "Bins"},
            ]
        }
    }


async def test_earlier_by_a_negative_duration(hass: HomeAssistant) -> None:
    """Test a negative duration brings the due forward."""
    chores = _chores()
    await async_set_up_lists(hass, chores)

    await async_call(hass, "shift_due", "todo.chores", duration="-24:00:00")

    assert _dues(chores)["Gutters"] == date(2026, 12, 4)
    assert _dues(chores)["Bins"] == datetime(2026, 12, 4, 9, tzinfo=dt_util.UTC)


async def test_a_time_moves_on_the_local_clock(hass: HomeAssistant) -> None:
    """Test a week later at nine is at nine, across the night clocks change.

    Handed over in UTC, which has no such night: a week of hours later
    would be at ten.
    """
    await hass.config.async_set_time_zone("Europe/Amsterdam")
    chores = FakeList(
        "chores", make_item("Bins", due=datetime(2026, 3, 25, 8, tzinfo=dt_util.UTC))
    )
    await async_set_up_lists(hass, chores)

    await async_call(hass, "shift_due", "todo.chores", duration={"days": 7})

    due = chores.get("Bins").due
    assert isinstance(due, datetime)
    assert dt_util.as_local(due).time() == time(9)
    assert due == datetime(2026, 4, 1, 7, tzinfo=dt_util.UTC)


async def test_a_done_chore_moves_only_when_asked(hass: HomeAssistant) -> None:
    """Test asking for both statuses moves the due of a done chore too."""
    chores = _chores()
    await async_set_up_lists(hass, chores)

    await async_call(
        hass,
        "shift_due",
        "todo.chores",
        duration={"days": 1},
        status=["needs_action", "completed"],
    )

    assert _dues(chores)["Windows"] == date(2026, 12, 2)


async def test_part_of_a_day_for_a_date_changes_no_list(hass: HomeAssistant) -> None:
    """Test a date cannot move by hours, and nothing moves on any list.

    The list with the date comes last, so the one before it would have
    moved already, one list at a time.
    """
    alarms = FakeList("alarms", make_item("Bins", due=MORNING))
    chores = _chores()
    await async_set_up_lists(hass, alarms, chores)

    with pytest.raises(ServiceValidationError) as raised:
        await async_call(
            hass, "shift_due", ["todo.alarms", "todo.chores"], duration={"hours": 36}
        )

    assert raised.value.translation_key == "todo_due_whole_days"
    assert raised.value.translation_placeholders == {
        "item": "Gutters",
        "entity_id": "todo.chores",
    }
    assert not alarms.calls
    assert not chores.calls


async def test_part_of_a_day_for_times_only(hass: HomeAssistant) -> None:
    """Test hours are fine when the items picked are all due at a time.

    The done chore is due on a date, and is not picked.
    """
    chores = _chores()
    await async_set_up_lists(hass, chores)

    await async_call(
        hass, "shift_due", "todo.chores", items=["Bins", "Windows"], duration="01:30"
    )

    assert _dues(chores)["Bins"] == datetime(2026, 12, 5, 10, 30, tzinfo=dt_util.UTC)
    assert chores.calls == [("update", "bins")]


async def test_what_changed_meanwhile_is_kept(hass: HomeAssistant) -> None:
    """Test each item is looked up again right before its due moves.

    Renamed elsewhere, it keeps the new title and moves from its new due.
    Removed, or no longer due, it is passed over.
    """
    chores = FakeList(
        "chores",
        make_item("Gutters", due=date(2026, 12, 5)),
        make_item("Bins", due=MORNING),
        make_item("Windows", due=date(2026, 12, 6)),
        make_item("Oven", due=date(2026, 12, 7)),
    )
    await async_set_up_lists(hass, chores)

    def _elsewhere() -> None:
        chores.change("bins", summary="Bins and recycling", due=EVENING)
        chores.change("windows", due=None)
        chores.drop("oven")

    chores.meanwhile = _elsewhere

    response = await async_call(hass, "shift_due", "todo.chores", duration={"days": 1})

    assert chores.calls == [("update", "gutters"), ("update", "bins")]
    assert _dues(chores) == {
        "Gutters": date(2026, 12, 6),
        "Bins and recycling": EVENING + timedelta(days=1),
        "Windows": None,
    }
    assert response == {
        "todo.chores": {
            "items": [
                {"uid": "gutters", "summary": "Gutters"},
                {"uid": "bins", "summary": "Bins and recycling"},
            ]
        }
    }


async def test_ticked_off_meanwhile_keeps_its_due(hass: HomeAssistant) -> None:
    """Test an item completed elsewhere meanwhile no longer matches the status."""
    chores = _chores()
    await async_set_up_lists(hass, chores)

    def _elsewhere() -> None:
        chores.change("bins", status="completed")

    chores.meanwhile = _elsewhere

    response = await async_call(hass, "shift_due", "todo.chores", duration={"days": 1})

    assert chores.calls == [("update", "gutters")]
    assert _dues(chores)["Bins"] == MORNING
    assert response == {
        "todo.chores": {"items": [{"uid": "gutters", "summary": "Gutters"}]}
    }


async def test_named_without_a_due_is_left_alone(hass: HomeAssistant) -> None:
    """Test an item named that has no due is no error, and not changed."""
    chores = _chores()
    await async_set_up_lists(hass, chores)

    response = await async_call(
        hass, "shift_due", "todo.chores", items=["Someday"], duration={"days": 1}
    )

    assert not chores.calls
    assert response == {"todo.chores": {"items": []}}


async def test_no_time_changes_nothing(hass: HomeAssistant) -> None:
    """Test a duration of nothing asks the list for nothing."""
    chores = _chores()
    await async_set_up_lists(hass, chores)

    await async_call(hass, "shift_due", "todo.chores", duration="00:00:00")

    assert not chores.calls


async def test_a_list_that_cannot_set_a_due_time(hass: HomeAssistant) -> None:
    """Test a due time is not changed on a list without that feature."""
    chores = _chores()
    chores._attr_supported_features = (  # noqa: SLF001  # pylint: disable=protected-access
        EVERYTHING ^ chores.supported_features.SET_DUE_DATETIME_ON_ITEM
    )
    await async_set_up_lists(hass, chores)

    with pytest.raises(ServiceValidationError) as raised:
        await async_call(hass, "shift_due", "todo.chores", duration={"days": 1})

    assert raised.value.translation_key == "todo_field_not_supported"
    assert not chores.calls


@pytest.mark.parametrize(
    "data",
    [
        pytest.param({}, id="no-duration"),
        pytest.param({"duration": "soon"}, id="not-a-duration"),
        pytest.param({"duration": "01:00", "status": "done"}, id="no-such-status"),
    ],
)
async def test_what_cannot_be_read_is_refused(
    hass: HomeAssistant, data: dict[str, object]
) -> None:
    """Test a duration that is none, or a status that is none, is refused."""
    chores = _chores()
    await async_set_up_lists(hass, chores)

    with pytest.raises(vol.Invalid):
        await async_call(hass, "shift_due", "todo.chores", **data)

    assert not chores.calls
