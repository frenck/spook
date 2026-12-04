"""Shared helpers for testing Spook's actions on many to-do items at once."""

from __future__ import annotations

import dataclasses
from typing import TYPE_CHECKING, Any

from homeassistant.components.todo import (
    TodoItem,
    TodoItemStatus,
    TodoListEntity,
    TodoListEntityFeature,
)
from homeassistant.components.todo.const import DATA_COMPONENT
from homeassistant.exceptions import HomeAssistantError
from homeassistant.setup import async_setup_component

from custom_components.spook.ectoplasms.todo.services import (
    add_items,
    copy_items,
    move_items,
    set_items_status,
    shift_due,
)

if TYPE_CHECKING:
    from collections.abc import Callable

    from homeassistant.core import HomeAssistant

EVERYTHING = (
    TodoListEntityFeature.CREATE_TODO_ITEM
    | TodoListEntityFeature.UPDATE_TODO_ITEM
    | TodoListEntityFeature.DELETE_TODO_ITEM
    | TodoListEntityFeature.SET_DUE_DATE_ON_ITEM
    | TodoListEntityFeature.SET_DUE_DATETIME_ON_ITEM
    | TodoListEntityFeature.SET_DESCRIPTION_ON_ITEM
)

# A list that only keeps titles, like the shopping list.
TITLES_ONLY = (
    TodoListEntityFeature.CREATE_TODO_ITEM
    | TodoListEntityFeature.UPDATE_TODO_ITEM
    | TodoListEntityFeature.DELETE_TODO_ITEM
)


def make_item(
    summary: str,
    *,
    done: bool = False,
    **fields: Any,
) -> TodoItem:
    """Return an item, its uid its title lowered."""
    return TodoItem(
        summary=summary,
        uid=summary.lower(),
        status=TodoItemStatus.COMPLETED if done else TodoItemStatus.NEEDS_ACTION,
        **fields,
    )


# What it writes down, and what it does to a test, each its own attribute.
# pylint: disable-next=too-many-instance-attributes
class FakeList(TodoListEntity):
    """A to-do list that writes down every call it gets."""

    _attr_should_poll = False

    def __init__(
        self,
        name: str,
        *items: TodoItem | str,
        features: TodoListEntityFeature = EVERYTHING,
    ) -> None:
        """Initialize the list, a plain string an item still to do."""
        self._attr_name = name
        self._attr_unique_id = name
        self._attr_supported_features = features
        self._attr_todo_items = [
            entry if isinstance(entry, TodoItem) else make_item(entry)
            for entry in items
        ]
        self.calls: list[tuple[str, Any]] = []
        #: The title of an item this list refuses to add.
        self.refuse: str | None = None
        #: What changes while it adds or updates an item, once: the refresh
        #: of a list of a service, bringing what changed elsewhere.
        self.meanwhile: Callable[[], None] | None = None
        self._added = 0

    @property
    def items(self) -> list[TodoItem]:
        """Return the items, in order."""
        return list(self._attr_todo_items or ())

    @property
    def titles(self) -> list[str]:
        """Return the titles, in order."""
        return [entry.summary or "" for entry in self.items]

    def get(self, summary: str) -> TodoItem:
        """Return the item with this title."""
        return next(entry for entry in self.items if entry.summary == summary)

    async def async_create_todo_item(self, item: TodoItem) -> None:
        """Add an item at the bottom, with a uid of its own."""
        self.calls.append(("create", item.summary))
        if item.summary == self.refuse:
            message = f"{self.name} refuses {item.summary}"
            raise HomeAssistantError(message)

        self._added += 1
        added = dataclasses.replace(item, uid=f"{self.unique_id}-{self._added}")
        self._attr_todo_items = [*self.items, added]
        self._async_meanwhile()
        self.async_write_ha_state()

    async def async_update_todo_item(self, item: TodoItem) -> None:
        """Replace the item with the same uid."""
        self.calls.append(("update", item.uid))
        self._attr_todo_items = [
            item if entry.uid == item.uid else entry for entry in self.items
        ]
        self._async_meanwhile()
        self.async_write_ha_state()

    def _async_meanwhile(self) -> None:
        """Let what changes elsewhere happen, the first time only."""
        if self.meanwhile is not None:
            meanwhile, self.meanwhile = self.meanwhile, None
            # Pylint sees only the None from __init__, unless the tests that
            # set one happen to be in the same run.
            # pylint: disable-next=not-callable
            meanwhile()

    def change(self, uid: str, **changes: Any) -> None:
        """Change an item behind the action's back."""
        self._attr_todo_items = [
            dataclasses.replace(entry, **changes) if entry.uid == uid else entry
            for entry in self.items
        ]

    def appear(self, item: TodoItem) -> None:
        """Add an item behind the action's back, at the top."""
        self._attr_todo_items = [item, *self.items]

    def drop(self, uid: str) -> None:
        """Remove an item behind the action's back."""
        self._attr_todo_items = [entry for entry in self.items if entry.uid != uid]

    async def async_delete_todo_items(self, uids: list[str]) -> None:
        """Remove the items with these uids."""
        self.calls.append(("delete", list(uids)))
        self._attr_todo_items = [entry for entry in self.items if entry.uid not in uids]
        self.async_write_ha_state()


async def async_set_up_lists(hass: HomeAssistant, *lists: TodoListEntity) -> None:
    """Set up these lists, and Spook's actions on many items."""
    assert await async_setup_component(hass, "homeassistant", {})
    assert await async_setup_component(hass, "todo", {})
    await hass.data[DATA_COMPONENT].async_add_entities(lists)

    for module in (add_items, copy_items, move_items, set_items_status, shift_due):
        module.SpookService(hass).async_register()
    await hass.async_block_till_done()


async def async_call(
    hass: HomeAssistant,
    service: str,
    entity_id: str | list[str],
    **data: Any,
) -> dict[str, Any]:
    """Call one of the actions, and return its response."""
    return await hass.services.async_call(  # type: ignore[return-value]
        "todo",
        service,
        {"entity_id": entity_id, **data},
        blocking=True,
        return_response=True,
    )
