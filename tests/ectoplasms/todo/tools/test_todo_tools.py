"""Tests for the tools that add, tick off, copy and shift many to-do items."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from datetime import date
from typing import TYPE_CHECKING, Any

import probatio
import pytest

from custom_components.spook.llm_tools import base as llm_tools
from tests.ectoplasms.todo.todo_helpers import (
    TITLES_ONLY,
    FakeList,
    async_set_up_lists,
    make_item,
)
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
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

TOOLS = {
    "spook__add_todo_items",
    "spook__set_todo_items_status",
    "spook__copy_todo_items",
    "spook__shift_todo_due",
}


@pytest.fixture
async def lists(hass: HomeAssistant) -> dict[str, FakeList]:
    """Set up a shopping list, a template, chores, and the tools."""
    lists = {
        "shopping": FakeList("shopping", "Milk", features=TITLES_ONLY),
        "weekly": FakeList("weekly", "Bread", make_item("Eggs", done=True)),
        "chores": FakeList(
            "chores",
            make_item("Gutters", due=date(2026, 12, 5)),
            make_item("Windows", done=True, due=date(2026, 12, 1)),
        ),
    }
    await async_set_up_lists(hass, *lists.values())
    await async_set_up_spook_tools(hass)
    return lists


@pytest.mark.usefixtures("lists")
def test_the_tools_are_offered_with_todo_lists(hass: HomeAssistant) -> None:
    """Test the tools are there, say they write, and convert plainly."""
    tools = {
        tool.name: tool
        for tool in llm_tools.async_get_spook_tools(hass)
        if tool.name in TOOLS
    }

    assert offered_tools(hass) >= TOOLS
    assert not any(tool.annotations.read_only for tool in tools.values())
    assert tools["spook__copy_todo_items"].annotations.destructive
    assert tools["spook__set_todo_items_status"].annotations.idempotent
    for tool in tools.values():
        schema = probatio.to_openapi(tool.parameters)
        assert "allOf" not in str(schema), tool.name
        assert "format" not in str(schema), tool.name


async def test_add_items(
    hass: HomeAssistant, lists: dict[str, FakeList], hass_admin_user: MockUser
) -> None:
    """Test the items go on, and what is there already is skipped when asked."""
    result = await async_call_tool(
        hass,
        "spook__add_todo_items",
        hass_admin_user,
        entity_id="todo.shopping",
        items=["Flour", " milk", "Sugar"],
        skip_existing=True,
    )

    assert not result.error
    assert result.data == {
        "entity_id": "todo.shopping",
        "added": [
            {"uid": "shopping-1", "summary": "Flour"},
            {"uid": "shopping-2", "summary": "Sugar"},
        ],
        "credit": SPOOK_CREDIT,
    }
    assert lists["shopping"].titles == ["Milk", "Flour", "Sugar"]
    assert hass.states.get("todo.shopping").context.user_id == hass_admin_user.id


async def test_the_action_refusing_comes_back_as_an_error(
    hass: HomeAssistant, lists: dict[str, FakeList], hass_admin_user: MockUser
) -> None:
    """Test a due the list cannot keep is refused, and nothing is added."""
    result = await async_call_tool(
        hass,
        "spook__add_todo_items",
        hass_admin_user,
        entity_id="todo.shopping",
        items=["Flour"],
        due_date="2026-12-24",
    )

    assert result.error
    assert "todo.add_items" in result.data["error"]
    assert not lists["shopping"].calls


@pytest.mark.usefixtures("lists")
async def test_set_items_status(hass: HomeAssistant, hass_admin_user: MockUser) -> None:
    """Test every item is ticked off, and the ones changed are said."""
    result = await async_call_tool(
        hass,
        "spook__set_todo_items_status",
        hass_admin_user,
        entity_id="todo.weekly",
        status="completed",
    )

    assert not result.error
    assert result.data == {
        "entity_id": "todo.weekly",
        "status": "completed",
        "changed": [{"uid": "bread", "summary": "Bread"}],
        "credit": SPOOK_CREDIT,
    }


async def test_set_items_status_of_an_item_not_there(
    hass: HomeAssistant, lists: dict[str, FakeList], hass_admin_user: MockUser
) -> None:
    """Test an item that is not on the list changes nothing."""
    result = await async_call_tool(
        hass,
        "spook__set_todo_items_status",
        hass_admin_user,
        entity_id="todo.weekly",
        status="completed",
        items=["Bread", "Caviar"],
    )

    assert result.error
    assert not lists["weekly"].calls


@pytest.mark.parametrize(
    ("move", "expected"),
    [(False, ("copied", ["Bread", "Eggs"])), (True, ("moved", ["Eggs"]))],
)
async def test_copy_or_move(
    hass: HomeAssistant,
    lists: dict[str, FakeList],
    hass_admin_user: MockUser,
    move: bool,  # noqa: FBT001
    expected: tuple[str, list[str]],
) -> None:
    """Test the items arrive on the other list, and a move takes them off."""
    action, left = expected
    result = await async_call_tool(
        hass,
        "spook__copy_todo_items",
        hass_admin_user,
        entity_id="todo.weekly",
        to="todo.shopping",
        status="needs_action",
        move=move,
    )

    assert not result.error
    assert result.data == {
        "entity_id": "todo.weekly",
        "to": "todo.shopping",
        "action": action,
        "items": [{"uid": "shopping-1", "summary": "Bread"}],
        "credit": SPOOK_CREDIT,
    }
    assert lists["shopping"].titles == ["Milk", "Bread"]
    assert lists["weekly"].titles == left


async def test_shift_due(
    hass: HomeAssistant, lists: dict[str, FakeList], hass_admin_user: MockUser
) -> None:
    """Test the due moves by days, the completed one too when asked."""
    result = await async_call_tool(
        hass,
        "spook__shift_todo_due",
        hass_admin_user,
        entity_id="todo.chores",
        days=-2,
        include_completed=True,
    )

    assert not result.error
    assert [entry["summary"] for entry in result.data["changed"]] == [
        "Gutters",
        "Windows",
    ]
    assert [entry.due for entry in lists["chores"].items] == [
        date(2026, 12, 3),
        date(2026, 11, 29),
    ]


async def test_shift_due_by_hours_on_a_date(
    hass: HomeAssistant, lists: dict[str, FakeList], hass_admin_user: MockUser
) -> None:
    """Test hours for an item due on a date are refused, nothing moves."""
    result = await async_call_tool(
        hass,
        "spook__shift_todo_due",
        hass_admin_user,
        entity_id="todo.chores",
        hours=5,
    )

    assert result.error
    assert not lists["chores"].calls


@pytest.mark.parametrize(
    ("tool", "arguments", "says"),
    [
        pytest.param(
            "spook__add_todo_items",
            {"entity_id": "light.kitchen", "items": ["Milk"]},
            "not a to-do list",
            id="a-light",
        ),
        pytest.param(
            "spook__set_todo_items_status",
            {"entity_id": "todo.nope", "status": "completed"},
            "no to-do list",
            id="no-such-list",
        ),
        pytest.param(
            "spook__copy_todo_items",
            {"entity_id": "todo.weekly", "to": "todo.nope"},
            "no to-do list",
            id="no-such-destination",
        ),
        pytest.param(
            "spook__shift_todo_due",
            {"entity_id": "todo.chores"},
            "days, hours or minutes",
            id="no-time",
        ),
    ],
)
@pytest.mark.usefixtures("lists")
async def test_refusals_say_why(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    tool: str,
    arguments: dict[str, Any],
    says: str,
) -> None:
    """Test what cannot be done is refused, in words."""
    result = await async_call_tool(hass, tool, hass_admin_user, **arguments)

    assert result.error
    assert says in result.data["error"]


@pytest.mark.parametrize("signed_in", [False, True])
async def test_only_an_administrator_changes_lists(
    hass: HomeAssistant,
    lists: dict[str, FakeList],
    hass_read_only_user: MockUser,
    signed_in: bool,  # noqa: FBT001
) -> None:
    """Test no user, or one who is not an administrator, changes nothing."""
    result = await async_call_tool(
        hass,
        "spook__add_todo_items",
        hass_read_only_user if signed_in else None,
        entity_id="todo.shopping",
        items=["Flour"],
    )

    assert result.error
    assert not lists["shopping"].calls
