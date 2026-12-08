"""Tests for the todo.move_items action."""

# pylint: disable=wrong-import-order
from __future__ import annotations

import dataclasses
from datetime import date
from typing import TYPE_CHECKING

from homeassistant.components.todo import TodoListEntityFeature
from homeassistant.exceptions import HomeAssistantError, ServiceNotSupported
import pytest

from tests.ectoplasms.todo.todo_helpers import (
    FakeList,
    async_call,
    async_set_up_lists,
    make_item,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


def _today() -> FakeList:
    """Return today's list, with one thing done and two left."""
    return FakeList(
        "today",
        make_item("Call the plumber", due=date(2026, 12, 3)),
        make_item("Groceries", done=True),
        make_item("Wrap presents", description="The ones in the attic"),
    )


async def test_what_is_left_moves_to_tomorrow(hass: HomeAssistant) -> None:
    """Test the open items arrive on the other list, and leave this one."""
    today = _today()
    tomorrow = FakeList("tomorrow", "Dentist")
    await async_set_up_lists(hass, today, tomorrow)

    response = await async_call(
        hass, "move_items", "todo.today", to="todo.tomorrow", status="needs_action"
    )

    assert tomorrow.titles == ["Dentist", "Call the plumber", "Wrap presents"]
    assert tomorrow.get("Call the plumber").due == date(2026, 12, 3)
    assert tomorrow.get("Wrap presents").description == "The ones in the attic"
    assert today.titles == ["Groceries"]

    # Removed in one go, once every copy is there.
    assert today.calls == [("delete", ["call the plumber", "wrap presents"])]
    assert response == {
        "todo.today": {
            "items": [
                {"uid": "tomorrow-1", "summary": "Call the plumber"},
                {"uid": "tomorrow-2", "summary": "Wrap presents"},
            ]
        }
    }


async def test_everything_moves_without_a_status(hass: HomeAssistant) -> None:
    """Test leaving the status out moves every item, done ones as open ones."""
    today = _today()
    tomorrow = FakeList("tomorrow")
    await async_set_up_lists(hass, today, tomorrow)

    await async_call(hass, "move_items", "todo.today", to="todo.tomorrow")

    assert tomorrow.titles == ["Call the plumber", "Groceries", "Wrap presents"]
    assert [entry.status for entry in tomorrow.items] == ["needs_action"] * 3
    assert today.titles == []


async def test_a_copy_that_fails_removes_nothing(hass: HomeAssistant) -> None:
    """Test nothing leaves any list when one copy cannot be made.

    The last copy fails, of the second list by entity ID: the first list's
    items are already on the destination by then, and still stay where they
    were.
    """
    today = _today()
    yesterday = FakeList("yesterday", "Laundry", "Bins")
    tomorrow = FakeList("tomorrow")
    tomorrow.refuse = "Bins"
    await async_set_up_lists(hass, today, yesterday, tomorrow)

    with pytest.raises(HomeAssistantError, match="refuses Bins"):
        await async_call(
            hass, "move_items", ["todo.today", "todo.yesterday"], to="todo.tomorrow"
        )

    assert tomorrow.titles == [
        "Call the plumber",
        "Groceries",
        "Wrap presents",
        "Laundry",
    ]
    assert not today.calls
    assert not yesterday.calls
    assert today.titles == ["Call the plumber", "Groceries", "Wrap presents"]
    assert yesterday.titles == ["Laundry", "Bins"]


async def test_an_item_skipped_still_leaves(hass: HomeAssistant) -> None:
    """Test an item the destination has open is not added, and still moves.

    It is said to be at the first open item there with that title, or at
    the copy another list brought along in the same call. Removed in the
    same go as the others, once every copy is made.
    """
    today = _today()
    yesterday = FakeList("yesterday", "wrap presents")
    tomorrow = FakeList(
        "tomorrow",
        make_item("Call the plumber", done=True),
        " call the PLUMBER",
        "Call the plumber",
    )
    await async_set_up_lists(hass, today, yesterday, tomorrow)

    response = await async_call(
        hass,
        "move_items",
        ["todo.today", "todo.yesterday"],
        to="todo.tomorrow",
        skip_existing=True,
    )

    assert today.titles == []
    assert yesterday.titles == []
    assert tomorrow.calls == [("create", "Groceries"), ("create", "Wrap presents")]
    assert today.calls == [
        ("delete", ["call the plumber", "groceries", "wrap presents"])
    ]
    assert response == {
        "todo.today": {
            "items": [
                {"uid": " call the plumber", "summary": "Call the plumber"},
                {"uid": "tomorrow-1", "summary": "Groceries"},
                {"uid": "tomorrow-2", "summary": "Wrap presents"},
            ]
        },
        "todo.yesterday": {
            "items": [{"uid": "tomorrow-2", "summary": "wrap presents"}]
        },
    }


async def test_nothing_to_move_removes_nothing(hass: HomeAssistant) -> None:
    """Test a status nothing has asks the list for nothing."""
    today = FakeList("today", "Call the plumber")
    tomorrow = FakeList("tomorrow")
    await async_set_up_lists(hass, today, tomorrow)

    response = await async_call(
        hass, "move_items", "todo.today", to="todo.tomorrow", status="completed"
    )

    assert response == {"todo.today": {"items": []}}
    assert not today.calls
    assert not tomorrow.calls


async def test_a_list_that_cannot_remove_refuses(hass: HomeAssistant) -> None:
    """Test a list items cannot be removed from cannot have them moved off."""
    feed = FakeList(
        "feed",
        "Call the plumber",
        features=TodoListEntityFeature.CREATE_TODO_ITEM,
    )
    tomorrow = FakeList("tomorrow")
    await async_set_up_lists(hass, feed, tomorrow)

    with pytest.raises(ServiceNotSupported):
        await async_call(hass, "move_items", "todo.feed", to="todo.tomorrow")

    assert not tomorrow.calls


async def test_an_item_changed_after_its_copy_stays(hass: HomeAssistant) -> None:
    """Test an item changed since it was copied is not removed.

    The copy has what it said before. Removing it would lose the change,
    so it stays on both lists, and is not in what the response calls moved.
    """
    today = _today()
    tomorrow = FakeList("tomorrow")
    await async_set_up_lists(hass, today, tomorrow)

    def _elsewhere() -> None:
        today.change("call the plumber", description="Ask about the boiler")

    tomorrow.meanwhile = _elsewhere

    response = await async_call(
        hass, "move_items", "todo.today", to="todo.tomorrow", status="needs_action"
    )

    assert tomorrow.titles == ["Call the plumber", "Wrap presents"]
    assert today.titles == ["Call the plumber", "Groceries"]
    assert today.get("Call the plumber").description == "Ask about the boiler"
    assert today.calls == [("delete", ["wrap presents"])]
    assert response == {
        "todo.today": {"items": [{"uid": "tomorrow-2", "summary": "Wrap presents"}]}
    }


async def test_an_item_changed_in_place_stays(hass: HomeAssistant) -> None:
    """Test an item its list changed in place, not replaced, is not removed.

    Compared with the item itself, it would always look unchanged.
    """
    today = _today()
    tomorrow = FakeList("tomorrow")
    await async_set_up_lists(hass, today, tomorrow)

    def _elsewhere() -> None:
        today.get("Call the plumber").description = "Ask about the boiler"

    tomorrow.meanwhile = _elsewhere

    response = await async_call(
        hass, "move_items", "todo.today", to="todo.tomorrow", status="needs_action"
    )

    assert today.titles == ["Call the plumber", "Groceries"]
    assert today.calls == [("delete", ["wrap presents"])]
    assert response == {
        "todo.today": {"items": [{"uid": "tomorrow-2", "summary": "Wrap presents"}]}
    }


async def test_a_skipped_item_stays_when_the_other_list_lost_it(
    hass: HomeAssistant,
) -> None:
    """Test a skipped item only leaves when the destination still has it open.

    Ticked off on tomorrow's list while the copies were made, it is no
    longer there to be done: removing it from today would lose it.
    """
    today = FakeList("today", "Milk", "Bread")
    tomorrow = FakeList("tomorrow", "milk")
    await async_set_up_lists(hass, today, tomorrow)

    def _elsewhere() -> None:
        tomorrow.change("milk", status="completed")

    tomorrow.meanwhile = _elsewhere

    response = await async_call(
        hass, "move_items", "todo.today", to="todo.tomorrow", skip_existing=True
    )

    assert today.titles == ["Milk"]
    assert tomorrow.titles == ["milk", "Bread"]
    assert response == {
        "todo.today": {"items": [{"uid": "tomorrow-1", "summary": "Bread"}]}
    }


async def test_a_skipped_item_points_at_what_is_open_now(hass: HomeAssistant) -> None:
    """Test a skipped item is said to be at the open one when it leaves.

    The first milk on tomorrow's list is ticked off while the copies are
    made. The second is still open, so the item leaves and points there.
    """
    today = FakeList("today", "Milk", "Bread")
    tomorrow = FakeList(
        "tomorrow",
        "milk",
        dataclasses.replace(make_item("Milk"), uid="more-milk"),
    )
    await async_set_up_lists(hass, today, tomorrow)

    def _elsewhere() -> None:
        tomorrow.change("milk", status="completed")

    tomorrow.meanwhile = _elsewhere

    response = await async_call(
        hass, "move_items", "todo.today", to="todo.tomorrow", skip_existing=True
    )

    assert today.titles == []
    assert response == {
        "todo.today": {
            "items": [
                {"uid": "more-milk", "summary": "Milk"},
                {"uid": "tomorrow-1", "summary": "Bread"},
            ]
        }
    }
