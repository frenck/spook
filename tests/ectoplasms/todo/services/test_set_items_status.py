"""Tests for the todo.set_items_status action."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from datetime import date
from typing import TYPE_CHECKING

from homeassistant.components.todo import TodoListEntityFeature
from homeassistant.exceptions import ServiceNotSupported, ServiceValidationError
import pytest
import voluptuous as vol

from tests.ectoplasms.todo.todo_helpers import (
    FakeList,
    async_call,
    async_set_up_lists,
    make_item,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


async def test_every_item_is_ticked_off(hass: HomeAssistant) -> None:
    """Test every item gets the status, and one that has it already is left."""
    packing = FakeList(
        "packing",
        make_item("Passport", due=date(2026, 12, 24), description="In the drawer"),
        "Toothbrush",
        make_item("Charger", done=True),
    )
    await async_set_up_lists(hass, packing)

    response = await async_call(
        hass, "set_items_status", "todo.packing", status="completed"
    )

    assert [entry.status for entry in packing.items] == ["completed"] * 3
    assert packing.calls == [("update", "passport"), ("update", "toothbrush")]
    assert response == {
        "todo.packing": {
            "items": [
                {"uid": "passport", "summary": "Passport"},
                {"uid": "toothbrush", "summary": "Toothbrush"},
            ]
        }
    }

    # Only the status changes, the rest of the item stays as it was.
    passport = packing.get("Passport")
    assert passport.due == date(2026, 12, 24)
    assert passport.description == "In the drawer"


async def test_a_packing_list_is_reset(hass: HomeAssistant) -> None:
    """Test every item needs action again, the way incomplete_all does it."""
    packing = FakeList(
        "packing",
        make_item("Passport", done=True),
        "Toothbrush",
        make_item("Charger", done=True),
    )
    await async_set_up_lists(hass, packing)

    await async_call(hass, "set_items_status", "todo.packing", status="needs_action")

    assert [entry.status for entry in packing.items] == ["needs_action"] * 3
    assert packing.calls == [("update", "passport"), ("update", "charger")]


async def test_only_the_items_named(hass: HomeAssistant) -> None:
    """Test items are found by title or uid, and one named twice changes once."""
    packing = FakeList("packing", "Passport", "Toothbrush", "Charger")
    await async_set_up_lists(hass, packing)

    response = await async_call(
        hass,
        "set_items_status",
        "todo.packing",
        items=["charger", "Passport", "Charger"],
        status="completed",
    )

    assert [entry.status for entry in packing.items] == [
        "completed",
        "needs_action",
        "completed",
    ]
    assert packing.calls == [("update", "passport"), ("update", "charger")]
    assert response["todo.packing"]["items"] == [
        {"uid": "passport", "summary": "Passport"},
        {"uid": "charger", "summary": "Charger"},
    ]


async def test_an_item_missing_from_one_list_changes_none(
    hass: HomeAssistant,
) -> None:
    """Test an item not on one of the lists refuses the call, naming it.

    The list it is missing from comes last, so the one before it would
    have been changed already, one list at a time.
    """
    packing = FakeList("packing", "Tent", "Toothbrush")
    camping = FakeList("camping", "Passport", "Toothbrush")
    await async_set_up_lists(hass, packing, camping)

    with pytest.raises(ServiceValidationError) as raised:
        await async_call(
            hass,
            "set_items_status",
            ["todo.packing", "todo.camping"],
            items=["Toothbrush", "Passport"],
            status="completed",
        )

    assert raised.value.translation_key == "todo_item_not_found"
    assert raised.value.translation_placeholders == {
        "item": "Passport",
        "entity_id": "todo.packing",
    }
    assert not packing.calls
    assert not camping.calls


async def test_what_changed_meanwhile_is_kept(hass: HomeAssistant) -> None:
    """Test each item is looked up again right before it is changed.

    A list of a service refreshes after every change. An item renamed
    elsewhere keeps its new title, one removed or ticked off elsewhere is
    passed over.
    """
    packing = FakeList("packing", "Passport", "Toothbrush", "Charger", "Tent")
    await async_set_up_lists(hass, packing)

    def _elsewhere() -> None:
        packing.change("toothbrush", summary="Electric toothbrush")
        packing.drop("charger")
        packing.change("tent", status="completed")

    packing.meanwhile = _elsewhere

    response = await async_call(
        hass, "set_items_status", "todo.packing", status="completed"
    )

    assert packing.calls == [("update", "passport"), ("update", "toothbrush")]
    assert packing.titles == ["Passport", "Electric toothbrush", "Tent"]
    assert [entry.status for entry in packing.items] == ["completed"] * 3
    assert response == {
        "todo.packing": {
            "items": [
                {"uid": "passport", "summary": "Passport"},
                {"uid": "toothbrush", "summary": "Electric toothbrush"},
            ]
        }
    }


@pytest.mark.parametrize(
    "data",
    [
        pytest.param({}, id="no-status"),
        pytest.param({"status": "done"}, id="no-such-status"),
        pytest.param({"status": "completed", "items": []}, id="no-items"),
    ],
)
async def test_what_cannot_be_read_is_refused(
    hass: HomeAssistant, data: dict[str, object]
) -> None:
    """Test a status that is not one, or naming nothing, is refused."""
    packing = FakeList("packing", "Passport")
    await async_set_up_lists(hass, packing)

    with pytest.raises(vol.Invalid):
        await async_call(hass, "set_items_status", "todo.packing", **data)

    assert not packing.calls


async def test_a_list_that_cannot_change_items_refuses(hass: HomeAssistant) -> None:
    """Test a list without the feature to update items says so."""
    await async_set_up_lists(
        hass,
        FakeList("feed", "Passport", features=TodoListEntityFeature.CREATE_TODO_ITEM),
    )

    with pytest.raises(ServiceNotSupported):
        await async_call(hass, "set_items_status", "todo.feed", status="completed")
