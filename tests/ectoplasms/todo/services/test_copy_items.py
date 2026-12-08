"""Tests for the todo.copy_items action."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from datetime import date, datetime
from typing import TYPE_CHECKING

from homeassistant.components.todo import TodoItem, TodoListEntityFeature
from homeassistant.core import Context
from homeassistant.exceptions import ServiceValidationError, Unauthorized
from homeassistant.util import dt as dt_util
import pytest
import voluptuous as vol

from tests.ectoplasms.todo.todo_helpers import (
    TITLES_ONLY,
    FakeList,
    async_call,
    async_set_up_lists,
    make_item,
)

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

EVENING = datetime(2026, 12, 5, 18, tzinfo=dt_util.UTC)


def _weekly() -> FakeList:
    """Return the weekly groceries template, some of it ticked off last week."""
    return FakeList(
        "weekly",
        make_item("Bread", done=True, description="Sourdough"),
        make_item("Milk", due=date(2026, 12, 5)),
        make_item("Eggs", done=True, due=EVENING),
    )


async def test_the_template_is_copied_as_still_to_do(hass: HomeAssistant) -> None:
    """Test every item arrives in order, open, with its due and description."""
    weekly = _weekly()
    shopping = FakeList("shopping", "Coffee")
    await async_set_up_lists(hass, weekly, shopping)

    response = await async_call(hass, "copy_items", "todo.weekly", to="todo.shopping")

    assert shopping.titles == ["Coffee", "Bread", "Milk", "Eggs"]
    assert [entry.status for entry in shopping.items] == ["needs_action"] * 4
    assert shopping.get("Bread").description == "Sourdough"
    assert shopping.get("Milk").due == date(2026, 12, 5)
    assert shopping.get("Eggs").due == EVENING

    # Copying leaves the template as it was.
    assert not weekly.calls
    assert [entry.status for entry in weekly.items] == [
        "completed",
        "needs_action",
        "completed",
    ]

    # The uids the copies have on the list they went to.
    assert response == {
        "todo.weekly": {
            "items": [
                {"uid": "shopping-1", "summary": "Bread"},
                {"uid": "shopping-2", "summary": "Milk"},
                {"uid": "shopping-3", "summary": "Eggs"},
            ]
        }
    }


async def test_what_the_other_list_cannot_keep_is_left_off(
    hass: HomeAssistant,
) -> None:
    """Test a description or due the destination has no feature for is dropped.

    A due time on a list of dates keeps its day, in Home Assistant's time
    zone: three in the night in UTC is the evening before in New York.
    """
    await hass.config.async_set_time_zone("America/New_York")
    weekly = _weekly()
    weekly.change("eggs", due=datetime(2026, 12, 6, 3, tzinfo=dt_util.UTC))
    dates_only = FakeList(
        "dates",
        features=TITLES_ONLY | TodoListEntityFeature.SET_DUE_DATE_ON_ITEM,
    )
    titles_only = FakeList("titles", features=TITLES_ONLY)
    await async_set_up_lists(hass, weekly, dates_only, titles_only)

    await async_call(hass, "copy_items", "todo.weekly", to="todo.dates")
    await async_call(hass, "copy_items", "todo.weekly", to="todo.titles")

    assert dates_only.titles == ["Bread", "Milk", "Eggs"]
    assert dates_only.get("Bread").description is None
    assert dates_only.get("Milk").due == date(2026, 12, 5)
    assert dates_only.get("Eggs").due == date(2026, 12, 5)
    assert [entry.due for entry in titles_only.items] == [None, None, None]


async def test_each_item_is_copied_as_it_is_now(hass: HomeAssistant) -> None:
    """Test each item is looked up again right before its copy is made.

    A list of a service refreshes after every copy. Renamed elsewhere in
    the meantime, the copy has the new title. Removed, it is not copied.
    """
    weekly = _weekly()
    shopping = FakeList("shopping")
    await async_set_up_lists(hass, weekly, shopping)

    def _elsewhere() -> None:
        weekly.drop("milk")
        weekly.change("eggs", summary="Free-range eggs")

    shopping.meanwhile = _elsewhere

    response = await async_call(hass, "copy_items", "todo.weekly", to="todo.shopping")

    assert shopping.titles == ["Bread", "Free-range eggs"]
    assert response == {
        "todo.weekly": {
            "items": [
                {"uid": "shopping-1", "summary": "Bread"},
                {"uid": "shopping-2", "summary": "Free-range eggs"},
            ]
        }
    }


async def test_ticked_off_meanwhile_no_longer_matches(hass: HomeAssistant) -> None:
    """Test an item that lost the status asked for in the meantime stays out."""
    weekly = FakeList("weekly", "Bread", "Milk")
    shopping = FakeList("shopping")
    await async_set_up_lists(hass, weekly, shopping)

    def _elsewhere() -> None:
        weekly.change("milk", status="completed")

    shopping.meanwhile = _elsewhere

    await async_call(
        hass, "copy_items", "todo.weekly", to="todo.shopping", status="needs_action"
    )

    assert shopping.titles == ["Bread"]


async def test_a_status_takes_only_those(hass: HomeAssistant) -> None:
    """Test a status picks which items are copied."""
    weekly = _weekly()
    shopping = FakeList("shopping")
    await async_set_up_lists(hass, weekly, shopping)

    await async_call(
        hass, "copy_items", "todo.weekly", to="todo.shopping", status="completed"
    )

    assert shopping.titles == ["Bread", "Eggs"]


async def test_only_the_items_named(hass: HomeAssistant) -> None:
    """Test items named are copied, in the order of the list they are on."""
    weekly = _weekly()
    shopping = FakeList("shopping")
    await async_set_up_lists(hass, weekly, shopping)

    await async_call(
        hass,
        "copy_items",
        "todo.weekly",
        to="todo.shopping",
        items=["eggs", "Bread"],
    )

    assert shopping.titles == ["Bread", "Eggs"]


async def test_an_item_missing_copies_nothing(hass: HomeAssistant) -> None:
    """Test an item not on one of the lists refuses the call, naming it.

    The list it is missing from comes last, so the one before it would
    have been copied already, one list at a time.
    """
    weekly = _weekly()
    party = FakeList("party", "Bread", "Crisps")
    shopping = FakeList("shopping")
    await async_set_up_lists(hass, weekly, party, shopping)

    with pytest.raises(ServiceValidationError) as raised:
        await async_call(
            hass,
            "copy_items",
            ["todo.weekly", "todo.party"],
            to="todo.shopping",
            items=["Bread", "Crisps"],
        )

    assert raised.value.translation_placeholders == {
        "item": "Crisps",
        "entity_id": "todo.weekly",
    }
    assert not shopping.calls


async def test_skip_existing_across_every_list(hass: HomeAssistant) -> None:
    """Test what is open on the destination, or came from another list, is once.

    Compared without case or edges. An item ticked off on the destination
    does not count: it is bought again. The lists are taken by entity ID,
    so the party's bread is the one copied, as it was written there.
    """
    weekly = _weekly()
    party = FakeList("party", "MILK", "Crisps", " bread ")
    shopping = FakeList("shopping", "milk ", make_item("Eggs", done=True))
    await async_set_up_lists(hass, weekly, party, shopping)

    response = await async_call(
        hass,
        "copy_items",
        ["todo.weekly", "todo.party"],
        to="todo.shopping",
        skip_existing=True,
    )

    assert shopping.calls == [
        ("create", "Crisps"),
        ("create", " bread "),
        ("create", "Eggs"),
    ]
    assert response == {
        "todo.party": {
            "items": [
                {"uid": "shopping-1", "summary": "Crisps"},
                {"uid": "shopping-2", "summary": " bread "},
            ]
        },
        "todo.weekly": {"items": [{"uid": "shopping-3", "summary": "Eggs"}]},
    }


class SlowList(FakeList):
    """A list of a service, which shows a new item only once it caught up."""

    async def async_create_todo_item(self, item: TodoItem) -> None:
        """Take the item, and show nothing of it yet."""
        self.calls.append(("create", item.summary))


async def test_skip_existing_without_a_uid_yet(hass: HomeAssistant) -> None:
    """Test an item copied once is skipped after, though no uid is known yet."""
    party = FakeList("party", "Bread")
    weekly = FakeList("weekly", "bread")
    remote = SlowList("remote")
    await async_set_up_lists(hass, party, weekly, remote)

    response = await async_call(
        hass,
        "copy_items",
        ["todo.weekly", "todo.party"],
        to="todo.remote",
        skip_existing=True,
    )

    assert remote.calls == [("create", "Bread")]
    assert response == {
        "todo.party": {"items": [{"uid": None, "summary": "Bread"}]},
        "todo.weekly": {"items": []},
    }


@pytest.mark.parametrize(
    ("to", "key"),
    [
        ("todo.weekly", "todo_copy_to_itself"),
        ("todo.nowhere", "todo_list_not_found"),
        ("todo.feed", "todo_list_cannot_add"),
    ],
)
async def test_a_destination_that_cannot_take_them(
    hass: HomeAssistant, to: str, key: str
) -> None:
    """Test a list items come from, none at all, or one that cannot add."""
    weekly = _weekly()
    feed = FakeList("feed", features=TodoListEntityFeature.UPDATE_TODO_ITEM)
    await async_set_up_lists(hass, weekly, feed)

    with pytest.raises(ServiceValidationError) as raised:
        await async_call(hass, "copy_items", "todo.weekly", to=to)

    assert raised.value.translation_key == key
    assert raised.value.translation_placeholders == {"entity_id": to}
    assert not feed.calls


async def test_an_unavailable_destination_is_refused(hass: HomeAssistant) -> None:
    """Test a list that is unavailable right now takes nothing."""
    weekly = _weekly()
    shopping = FakeList("shopping")
    shopping._attr_available = False  # noqa: SLF001  # pylint: disable=protected-access
    await async_set_up_lists(hass, weekly, shopping)

    with pytest.raises(ServiceValidationError) as raised:
        await async_call(hass, "copy_items", "todo.weekly", to="todo.shopping")

    assert raised.value.translation_key == "todo_list_not_found"
    assert not shopping.calls


@pytest.mark.parametrize("to", ["light.kitchen", "shopping", ""])
async def test_a_destination_that_is_no_list(hass: HomeAssistant, to: str) -> None:
    """Test a destination that is not a to-do list is refused."""
    await async_set_up_lists(hass, _weekly())

    with pytest.raises(vol.Invalid):
        await async_call(hass, "copy_items", "todo.weekly", to=to)


async def test_the_destination_needs_control_too(
    hass: HomeAssistant, hass_read_only_user: MockUser
) -> None:
    """Test who may only change the source cannot add to the destination."""
    weekly = _weekly()
    shopping = FakeList("shopping")
    await async_set_up_lists(hass, weekly, shopping)
    hass_read_only_user.mock_policy({"entities": {"entity_ids": {"todo.weekly": True}}})

    with pytest.raises(Unauthorized) as raised:
        await hass.services.async_call(
            "todo",
            "copy_items",
            {"entity_id": "todo.weekly", "to": "todo.shopping"},
            blocking=True,
            context=Context(user_id=hass_read_only_user.id),
        )

    assert raised.value.entity_id == "todo.shopping"
    assert not shopping.calls

    # With control of both, it goes through.
    hass_read_only_user.mock_policy(
        {"entities": {"entity_ids": {"todo.weekly": True, "todo.shopping": True}}}
    )
    await hass.services.async_call(
        "todo",
        "copy_items",
        {"entity_id": "todo.weekly", "to": "todo.shopping"},
        blocking=True,
        context=Context(user_id=hass_read_only_user.id),
    )

    assert shopping.titles == ["Bread", "Milk", "Eggs"]
