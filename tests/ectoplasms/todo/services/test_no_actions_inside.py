"""Tests that the actions on many to-do items call no other action."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from datetime import date
from typing import TYPE_CHECKING, Any

from homeassistant.const import EVENT_CALL_SERVICE
import pytest

from tests.ectoplasms.todo.todo_helpers import (
    FakeList,
    async_call,
    async_set_up_lists,
    make_item,
)

if TYPE_CHECKING:
    from homeassistant.core import Event, HomeAssistant


@pytest.mark.parametrize(
    ("service", "data"),
    [
        ("add_items", {"items": ["Flour", "Eggs"]}),
        ("set_items_status", {"status": "completed"}),
        ("copy_items", {"to": "todo.tomorrow"}),
        ("move_items", {"to": "todo.tomorrow"}),
        ("shift_due", {"duration": {"days": 1}}),
    ],
)
async def test_every_change_goes_to_the_list_itself(
    hass: HomeAssistant, service: str, data: dict[str, Any]
) -> None:
    """Test the only action called is the one asked for.

    Every change goes to the list's own method, never through
    `todo.add_item` or another action, the way Home Assistant's own to-do
    actions work.
    """
    today = FakeList("today", make_item("Bins", due=date(2026, 12, 5)), "Dishes")
    tomorrow = FakeList("tomorrow")
    await async_set_up_lists(hass, today, tomorrow)

    called: list[Event] = []
    hass.bus.async_listen(EVENT_CALL_SERVICE, called.append)

    await async_call(hass, service, "todo.today", **data)
    await hass.async_block_till_done()

    assert [(event.data["domain"], event.data["service"]) for event in called] == [
        ("todo", service)
    ]
    assert today.calls or tomorrow.calls
