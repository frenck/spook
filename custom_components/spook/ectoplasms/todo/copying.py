"""Spook - Your homie. Copying to-do items to another list, or moving them there.

Home Assistant has no way to get an item from one list onto another but to
add it again, by hand. A packing list kept as a template, a weekly
groceries list poured into the shopping list, what is left of today's list
going on tomorrow's: each took a loop of `todo.add_item` calls, and for a
move a `todo.remove_item` after, with nothing to stop the remove when an add
failed.
"""

from __future__ import annotations

import dataclasses
from datetime import datetime
from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.components.todo import (
    DOMAIN,
    TodoItem,
    TodoItemStatus,
    TodoListEntity,
    TodoListEntityFeature,
)
from homeassistant.components.todo.const import DATA_COMPONENT
from homeassistant.core import SupportsResponse
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import config_validation as cv
from homeassistant.util import dt as dt_util

from ...const import DOMAIN as SPOOK_DOMAIN
from ...controls.targets import async_ensure_may_control
from ...services import AbstractSpookBatchedEntityComponentService
from . import (
    ATTR_ITEMS,
    ATTR_SKIP_EXISTING,
    ATTR_STATUS,
    FIELD_FEATURES,
    ITEMS_SCHEMA,
    STATUS_FILTER_SCHEMA,
    async_create_item,
    async_run,
    current_item,
    described,
    due_field,
    in_order,
    open_titles,
    same_title,
    select_items,
)

if TYPE_CHECKING:
    from homeassistant.core import EntityServiceResponse, ServiceCall

ATTR_TO = "to"


@dataclasses.dataclass(frozen=True, slots=True)
class _Copy:
    """An item taken from a list, and where it is on the destination."""

    #: The item as it was when it was copied, or judged already there.
    item: TodoItem
    #: Its uid on the destination, None when the list does not show it yet.
    uid: str | None
    #: Not copied, because the destination has it open already.
    skipped: bool = False


def copy_for(destination: TodoListEntity, item: TodoItem) -> TodoItem:
    """Return the copy of an item that goes on the destination list.

    With its title, its description and its due, as far as the destination
    can keep them, and still to do. A due or a description it cannot keep is
    left off, rather than refusing the copy: the item itself is what the
    copy is for. A due time on a list that keeps dates only keeps its day:
    on a move, the day is all that would otherwise be lost with it.
    """
    supported = destination.supported_features or 0

    due = item.due
    if isinstance(due, datetime) and not supported & FIELD_FEATURES["due_datetime"]:
        due = dt_util.as_local(due).date()
    if (field := due_field(due)) is not None and not supported & FIELD_FEATURES[field]:
        due = None

    description = item.description
    if not supported & TodoListEntityFeature.SET_DESCRIPTION_ON_ITEM:
        description = None

    return TodoItem(
        summary=item.summary,
        status=TodoItemStatus.NEEDS_ACTION,
        due=due,
        description=description,
    )


class AbstractCopyService(AbstractSpookBatchedEntityComponentService[TodoListEntity]):
    """Shared half of copying to-do items to another list, and moving them.

    The lists targeted are where the items come from. Batched, so every one
    of them is checked before anything is copied, and so items from two
    lists going to the same one are added one after the other, not at once.
    """

    domain = DOMAIN
    supports_response = SupportsResponse.OPTIONAL
    schema = {
        vol.Required(ATTR_TO): cv.entity_domain(DOMAIN),
        vol.Optional(ATTR_ITEMS): ITEMS_SCHEMA,
        vol.Optional(ATTR_STATUS): STATUS_FILTER_SCHEMA,
        vol.Optional(ATTR_SKIP_EXISTING, default=False): cv.boolean,
    }

    #: Whether what was copied is removed from the list it came from.
    remove: bool = False

    async def async_handle_service(
        self,
        entities: list[TodoListEntity],
        call: ServiceCall,
    ) -> EntityServiceResponse:
        """Handle the service call, for all the lists it takes from at once."""
        entities = in_order(entities)
        destination = await self._async_destination(entities, call)

        taking = [
            (
                source,
                select_items(
                    source, call.data.get(ATTR_ITEMS), call.data.get(ATTR_STATUS)
                ),
            )
            for source in entities
        ]

        # What is open on the destination, and what this call put there, by
        # title: with the uid it has there.
        present = open_titles(destination) if call.data[ATTR_SKIP_EXISTING] else None

        copied = [
            (source, await self._async_copy(source, items, destination, present, call))
            for source, items in taking
        ]

        if self.remove:
            copied = await self._async_remove(destination, copied, call)

        return {
            source.entity_id: {
                ATTR_ITEMS: [described(copy.uid, copy.item.summary) for copy in copies],
            }
            for source, copies in copied
        }

    async def _async_copy(
        self,
        source: TodoListEntity,
        items: list[TodoItem],
        destination: TodoListEntity,
        present: dict[str, str | None] | None,
        call: ServiceCall,
    ) -> list[_Copy]:
        """Copy the items of one list over, and return what was copied."""
        statuses = call.data.get(ATTR_STATUS)

        copies: list[_Copy] = []
        for item in items:
            # As the list holds it now: a list of a service refreshes after
            # every copy made, and brings what changed elsewhere.
            fresh = current_item(source, item.uid)
            if fresh is None or (statuses and fresh.status not in statuses):
                continue

            # A copy of it, taken before anything is awaited: an integration
            # can change its own item in place, and the look before removal
            # compares against what was copied, not against itself.
            fresh = dataclasses.replace(fresh)

            title = same_title(fresh.summary)
            if present is not None and title in present:
                # Already where it is going. Moved, it still leaves the
                # source, as long as it is still there then.
                if self.remove:
                    copies.append(_Copy(fresh, present[title], skipped=True))
                continue

            uid = await async_create_item(
                destination, copy_for(destination, fresh), call.context
            )
            copies.append(_Copy(fresh, uid))
            if present is not None:
                present[title] = uid

        return copies

    @staticmethod
    async def _async_remove(
        destination: TodoListEntity,
        copied: list[tuple[TodoListEntity, list[_Copy]]],
        call: ServiceCall,
    ) -> list[tuple[TodoListEntity, list[_Copy]]]:
        """Remove what was copied from where it came from, and return that.

        Only once every copy is there: a copy that failed raised before
        this, and removed nothing. Each item is looked at once more right
        before. One that changed since it was copied stays: the copy has
        what it said before, and removing it would lose the change. One
        skipped because the destination had it stays when the destination
        no longer has it open. That is as far as Spook can see: a change
        made elsewhere between that look and the removal is not.
        """
        still_open = open_titles(destination)

        removed: list[tuple[TodoListEntity, list[_Copy]]] = []
        for source, copies in copied:
            going: list[_Copy] = []
            for copy in copies:
                if current_item(source, copy.item.uid) != copy.item:
                    continue
                if not copy.skipped:
                    going.append(copy)
                    continue

                # Skipped, it only leaves while the destination has it open,
                # and is said to be at the open one there now.
                title = same_title(copy.item.summary)
                if title in still_open:
                    going.append(_Copy(copy.item, still_open[title], skipped=True))

            if going:
                await async_run(
                    source,
                    "async_delete_todo_items",
                    {"uids": [str(copy.item.uid) for copy in going]},
                    call.context,
                )
            removed.append((source, going))

        return removed

    async def _async_destination(
        self, sources: list[TodoListEntity], call: ServiceCall
    ) -> TodoListEntity:
        """Return the list the items go to, once it is clear they may.

        Home Assistant checks the lists targeted. This one is not targeted,
        so who called is checked for it here, the same way: adding items to
        a list is controlling it.
        """
        to: str = call.data[ATTR_TO]
        await async_ensure_may_control(self.hass, call, [to])

        if to in {source.entity_id for source in sources}:
            raise ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="todo_copy_to_itself",
                translation_placeholders={"entity_id": to},
            )

        destination = self.hass.data[DATA_COMPONENT].get_entity(to)
        if destination is None or not destination.available:
            raise ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="todo_list_not_found",
                translation_placeholders={"entity_id": to},
            )

        if not (destination.supported_features or 0) & (
            TodoListEntityFeature.CREATE_TODO_ITEM
        ):
            raise ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="todo_list_cannot_add",
                translation_placeholders={"entity_id": to},
            )

        return destination
