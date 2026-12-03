"""Tests for the todo.add_items action."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from datetime import date, datetime
from typing import TYPE_CHECKING

from homeassistant.components.todo import TodoItem, TodoListEntityFeature
from homeassistant.exceptions import ServiceNotSupported, ServiceValidationError
from homeassistant.util import dt as dt_util
import pytest
import voluptuous as vol

from tests.todo_helpers import (
    TITLES_ONLY,
    FakeList,
    async_call,
    async_set_up_lists,
    make_item,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


async def test_items_go_on_in_the_order_given(hass: HomeAssistant) -> None:
    """Test every item is added, in order, with what goes with all of them."""
    shopping = FakeList("shopping", "Bread")
    await async_set_up_lists(hass, shopping)

    response = await async_call(
        hass,
        "add_items",
        "todo.shopping",
        items=["Flour", "Eggs", "Milk"],
        due_date="2026-12-24",
        description="Pancakes",
    )

    assert shopping.titles == ["Bread", "Flour", "Eggs", "Milk"]
    assert shopping.calls == [
        ("create", "Flour"),
        ("create", "Eggs"),
        ("create", "Milk"),
    ]
    for title in ("Flour", "Eggs", "Milk"):
        added = shopping.get(title)
        assert added.status == "needs_action"
        assert added.due == date(2026, 12, 24)
        assert added.description == "Pancakes"
    assert response == {
        "todo.shopping": {
            "items": [
                {"uid": "shopping-1", "summary": "Flour"},
                {"uid": "shopping-2", "summary": "Eggs"},
                {"uid": "shopping-3", "summary": "Milk"},
            ]
        }
    }


async def test_a_due_time_is_read_as_local(hass: HomeAssistant) -> None:
    """Test a due time without a zone is in Home Assistant's, like add_item."""
    chores = FakeList("chores")
    await async_set_up_lists(hass, chores)

    await async_call(
        hass,
        "add_items",
        "todo.chores",
        items=["Bins"],
        due_datetime="2026-12-24 18:00",
    )

    due = chores.get("Bins").due
    assert isinstance(due, datetime)
    assert due == datetime(2026, 12, 24, 18, tzinfo=dt_util.get_default_time_zone())


async def test_skip_existing_leaves_out_what_is_open_already(
    hass: HomeAssistant,
) -> None:
    """Test case and edges do not count, a done item does, and twice is once."""
    shopping = FakeList("shopping", "Milk", make_item("Eggs", done=True))
    await async_set_up_lists(hass, shopping)

    response = await async_call(
        hass,
        "add_items",
        "todo.shopping",
        items=["  milk ", "EGGS", "Flour", "flour", "Sugar"],
        skip_existing=True,
    )

    assert shopping.calls == [
        ("create", "EGGS"),
        ("create", "Flour"),
        ("create", "Sugar"),
    ]
    assert [entry["summary"] for entry in response["todo.shopping"]["items"]] == [
        "EGGS",
        "Flour",
        "Sugar",
    ]


async def test_without_skip_existing_everything_goes_on(hass: HomeAssistant) -> None:
    """Test the same thing twice, or already there, is added all the same."""
    shopping = FakeList("shopping", "Milk")
    await async_set_up_lists(hass, shopping)

    await async_call(
        hass, "add_items", "todo.shopping", items=["Flour", "Flour", "Milk"]
    )

    assert shopping.titles == ["Milk", "Flour", "Flour", "Milk"]


async def test_titles_are_trimmed_like_add_item(hass: HomeAssistant) -> None:
    """Test spaces around a title are taken off, the way add_item does."""
    shopping = FakeList("shopping")
    await async_set_up_lists(hass, shopping)

    await async_call(hass, "add_items", "todo.shopping", items=["  Milk  "])

    assert shopping.titles == ["Milk"]


@pytest.mark.parametrize(
    "field",
    [
        {"due_date": "2026-12-24"},
        {"due_datetime": "2026-12-24 18:00:00"},
        {"description": "Pancakes"},
    ],
)
async def test_a_field_one_list_cannot_keep_refuses_every_list(
    hass: HomeAssistant, field: dict[str, str]
) -> None:
    """Test nothing is added anywhere when one list cannot keep a field."""
    chores = FakeList("chores")
    shopping = FakeList("shopping", features=TITLES_ONLY)
    await async_set_up_lists(hass, chores, shopping)

    with pytest.raises(ServiceValidationError) as raised:
        await async_call(
            hass, "add_items", ["todo.chores", "todo.shopping"], items=["Milk"], **field
        )

    assert raised.value.translation_key == "todo_field_not_supported"
    assert raised.value.translation_placeholders == {
        "entity_id": "todo.shopping",
        "field": next(iter(field)),
    }
    assert not chores.calls
    assert not shopping.calls


@pytest.mark.parametrize(
    "data",
    [
        pytest.param({"items": []}, id="no-items"),
        pytest.param({"items": ["  "]}, id="an-empty-title"),
        pytest.param(
            {
                "items": ["Milk"],
                "due_date": "2026-12-24",
                "due_datetime": "2026-12-24 18:00:00",
            },
            id="a-date-and-a-time",
        ),
    ],
)
async def test_what_cannot_be_read_is_refused(
    hass: HomeAssistant, data: dict[str, object]
) -> None:
    """Test nothing to add, or two dues, is refused before anything is added."""
    shopping = FakeList("shopping")
    await async_set_up_lists(hass, shopping)

    with pytest.raises(vol.Invalid):
        await async_call(hass, "add_items", "todo.shopping", **data)

    assert not shopping.calls


async def test_a_list_that_cannot_add_refuses(hass: HomeAssistant) -> None:
    """Test a list without the feature to add items says so."""
    await async_set_up_lists(
        hass, FakeList("feed", features=TodoListEntityFeature.UPDATE_TODO_ITEM)
    )

    with pytest.raises(ServiceNotSupported):
        await async_call(hass, "add_items", "todo.feed", items=["Milk"])


class SlowList(FakeList):
    """A list of a service, which shows a new item only once it caught up."""

    async def async_create_todo_item(self, item: TodoItem) -> None:
        """Take the item, and show nothing of it yet."""
        self.calls.append(("create", item.summary))


async def test_a_uid_not_shown_yet_is_none(hass: HomeAssistant) -> None:
    """Test an item the list does not show yet is in the response, without uid."""
    await async_set_up_lists(hass, SlowList("remote"))

    response = await async_call(hass, "add_items", "todo.remote", items=["Milk"])

    assert response == {"todo.remote": {"items": [{"uid": None, "summary": "Milk"}]}}


async def test_without_a_response_it_still_adds(hass: HomeAssistant) -> None:
    """Test an automation that does not ask for the response gets the items."""
    shopping = FakeList("shopping")
    await async_set_up_lists(hass, shopping)

    await hass.services.async_call(
        "todo",
        "add_items",
        {"entity_id": "todo.shopping", "items": "Milk"},
        blocking=True,
    )

    assert shopping.titles == ["Milk"]
