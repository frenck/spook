"""Spook - Your homie. Finding, adding and changing to-do items, many at once.

Home Assistant's own to-do actions take one item at a time, `todo.remove_item`
aside. What is shared by Spook's actions that take many: finding the items
named, the way `todo.update_item` finds one, and handing each change to the
list's own methods, the ones Home Assistant's actions call.
"""

from __future__ import annotations

from datetime import datetime
from typing import TYPE_CHECKING, Any

import voluptuous as vol

from homeassistant.components.todo import TodoItemStatus, TodoListEntityFeature
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.service import async_handle_entity_calls

from ...const import DOMAIN

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable, Sequence

    from homeassistant.components.todo import TodoItem, TodoListEntity
    from homeassistant.core import Context

ATTR_ITEMS = "items"
ATTR_SKIP_EXISTING = "skip_existing"
ATTR_STATUS = "status"

STATUSES = (TodoItemStatus.NEEDS_ACTION, TodoItemStatus.COMPLETED)

# What a list needs to keep a field on its items, by the name Home
# Assistant's own to-do actions take it as.
FIELD_FEATURES = {
    "due_date": TodoListEntityFeature.SET_DUE_DATE_ON_ITEM,
    "due_datetime": TodoListEntityFeature.SET_DUE_DATETIME_ON_ITEM,
    "description": TodoListEntityFeature.SET_DESCRIPTION_ON_ITEM,
}

# The items an action is about, by title or uid. Given, it names at least one:
# a template that comes out empty means nothing, never every item.
ITEMS_SCHEMA = vol.All(
    cv.ensure_list, [vol.All(cv.string, vol.Length(min=1))], vol.Length(min=1)
)

# Which items to take, by their status, the way `todo.get_items` reads it.
STATUS_FILTER_SCHEMA = vol.All(cv.ensure_list, [vol.In(STATUSES)], vol.Length(min=1))


def in_order(entities: Iterable[TodoListEntity]) -> list[TodoListEntity]:
    """Return the lists of a call in the order they are worked through.

    Home Assistant hands them over in no order at all, and not the same one
    every time. By entity ID, the same call does the same every time: the
    same list refused first, the same copy kept when two lists hold it.
    """
    return sorted(entities, key=lambda entity: entity.entity_id)


def find_item(value: str, items: Iterable[TodoItem]) -> TodoItem | None:
    """Find an item by its uid or its title, the way `todo.update_item` does."""
    for item in items:
        if value in (item.uid, item.summary):
            return item
    return None


def same_title(summary: str | None) -> str:
    """Return a title the way two of them are compared: no case, no edges."""
    return (summary or "").strip().casefold()


def open_titles(entity: TodoListEntity) -> dict[str, str | None]:
    """Return the titles of the items in a list that still need doing.

    With the uid of the first item that has it, the one a title compared
    this way stands for.
    """
    titles: dict[str, str | None] = {}
    for item in entity.todo_items or ():
        if item.status == TodoItemStatus.NEEDS_ACTION:
            titles.setdefault(same_title(item.summary), item.uid)
    return titles


def described(uid: str | None, summary: str | None) -> dict[str, Any]:
    """Return an item the way the responses list it, by its uid and title."""
    return {"uid": uid, "summary": summary}


def current_item(entity: TodoListEntity, uid: str | None) -> TodoItem | None:
    """Return the item with this uid as the list holds it now, if it still does.

    A list of a service refreshes after every change Spook makes, and can
    bring along what changed elsewhere in the meantime.
    """
    return next((item for item in entity.todo_items or () if item.uid == uid), None)


def select_items(
    entity: TodoListEntity,
    names: Sequence[str] | None,
    statuses: Iterable[TodoItemStatus] | None,
) -> list[TodoItem]:
    """Return the items of a list an action is about, in the list's order.

    Named, every one has to be there, or the call is refused naming it. Left
    out, it is every item. Either way an item without a uid is passed over:
    a list is told which item to change by its uid, so there is no telling
    it about that one. An item named twice is taken once.
    """
    items = [item for item in entity.todo_items or () if item.uid]

    if names is not None:
        wanted: set[str] = set()
        for name in names:
            if (found := find_item(name, items)) is None:
                raise ServiceValidationError(
                    translation_domain=DOMAIN,
                    translation_key="todo_item_not_found",
                    translation_placeholders={
                        "item": name,
                        "entity_id": entity.entity_id,
                    },
                )
            wanted.add(str(found.uid))
        items = [item for item in items if item.uid in wanted]

    if statuses is not None:
        items = [item for item in items if item.status in statuses]

    return items


def ensure_can_hold(entity: TodoListEntity, fields: Iterable[str]) -> None:
    """Refuse a field this list cannot keep on its items, like Home Assistant.

    `todo.add_item` and `todo.update_item` refuse a due date, a due time or
    a description the list has no feature for. So do these, by the same
    names.
    """
    supported = entity.supported_features or 0
    for field in fields:
        if not supported & FIELD_FEATURES[field]:
            raise ServiceValidationError(
                translation_domain=DOMAIN,
                translation_key="todo_field_not_supported",
                translation_placeholders={
                    "entity_id": entity.entity_id,
                    "field": field,
                },
            )


def due_field(due: object) -> str | None:
    """Return the field a due is set with, by what it is, or None for none."""
    if due is None:
        return None
    # A datetime is a date too, so it is asked first.
    return "due_datetime" if isinstance(due, datetime) else "due_date"


async def async_create_item(
    entity: TodoListEntity, item: TodoItem, context: Context
) -> str | None:
    """Add an item to a list, and return the uid the list gave it.

    A list does not say which uid it gave, so it is the new one with the
    title sent: one that was not there before. A list of a service can
    show an item late, or bring one added elsewhere at the same moment,
    so a new item with another title is not it. The exact title first,
    then the title compared the way Spook compares them, for a list that
    tidies titles up. None when that is not exactly one item: the list
    does not show it yet, or cannot tell which it is.
    """
    known = {existing.uid for existing in entity.todo_items or ()}

    await async_run(entity, "async_create_todo_item", {"item": item}, context)

    new = [
        added
        for added in entity.todo_items or ()
        if added.uid and added.uid not in known
    ]
    candidates = [added for added in new if added.summary == item.summary] or [
        added for added in new if same_title(added.summary) == same_title(item.summary)
    ]
    if len(candidates) != 1:
        return None

    return candidates[0].uid


async def async_run(
    entity: TodoListEntity, method: str, data: dict[str, Any], context: Context
) -> None:
    """Call a method of the list, the way Home Assistant runs an entity action.

    One change at a time, through the list's own method, the one Home
    Assistant's own to-do actions call: with the call's context, through
    the platform's limit on updates at once, and a poll afterwards for a
    list that polls.
    """
    await async_handle_entity_calls(method, [(entity, data)], context=context)


async def async_update_each(
    entity: TodoListEntity,
    items: Iterable[TodoItem],
    change: Callable[[TodoItem], TodoItem | None],
    context: Context,
) -> list[TodoItem]:
    """Change items of a list one at a time, and return them as changed.

    Each one is looked up again right before it is changed. A list of a
    service refreshes after every change, and what the list holds then is
    what is sent back: an item renamed in the meantime keeps its new title,
    and one removed in the meantime is passed over, rather than failing the
    call halfway. `change` returns the item as it should be, or None when
    there is nothing to change any more.
    """
    changed = []
    for item in items:
        fresh = current_item(entity, item.uid)
        if fresh is None or (updated := change(fresh)) is None:
            continue

        await async_run(entity, "async_update_todo_item", {"item": updated}, context)
        changed.append(updated)

    return changed
