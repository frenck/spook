"""Spook - Your homie. Copying to-do items to another list, or moving them there.

Home Assistant has no way to get an item from one list onto another but to
add it again, by hand. A packing list kept as a template, a weekly
groceries list poured into the shopping list, what is left of today's list
going on tomorrow's: each took a loop of `todo.add_item` calls, and for a
move a `todo.remove_item` after, with nothing to stop the remove when an add
failed.
"""

from __future__ import annotations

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

from ...const import DOMAIN as SPOOK_DOMAIN
from ...services import AbstractSpookBatchedEntityComponentService
from ...targets import async_ensure_may_control
from . import (
    ATTR_ITEMS,
    ATTR_SKIP_EXISTING,
    ATTR_STATUS,
    FIELD_FEATURES,
    ITEMS_SCHEMA,
    STATUS_FILTER_SCHEMA,
    async_create_item,
    async_run,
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


def copy_for(destination: TodoListEntity, item: TodoItem) -> TodoItem:
    """Return the copy of an item that goes on the destination list.

    With its title, its description and its due, as far as the destination
    can keep them, and still to do. A due or a description it cannot keep is
    left off, rather than refusing the copy: the item itself is what the
    copy is for.
    """
    supported = destination.supported_features or 0

    due = item.due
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

        skip_existing: bool = call.data[ATTR_SKIP_EXISTING]
        # What is open on the destination, and what this call put there, by
        # title: with the uid it has there.
        present = open_titles(destination) if skip_existing else {}

        copied: list[tuple[TodoListEntity, list[tuple[TodoItem, str | None]]]] = []
        for source, items in taking:
            copies: list[tuple[TodoItem, str | None]] = []
            for item in items:
                title = same_title(item.summary)
                if skip_existing and title in present:
                    # Already where it is going. Moved, it still leaves
                    # the source, and is said to be at the one there.
                    if self.remove:
                        copies.append((item, present[title]))
                    continue

                uid = await async_create_item(
                    destination, copy_for(destination, item), call.context
                )
                copies.append((item, uid))
                if skip_existing:
                    present[title] = uid
            copied.append((source, copies))

        # Only once every copy is there. A copy that failed raised before
        # this, and left every item where it was: on the source, and
        # possibly on the destination too, but never on neither. An item
        # skipped because the destination has it goes too.
        if self.remove:
            for source, copies in copied:
                if uids := [str(item.uid) for item, _ in copies]:
                    await async_run(
                        source, "async_delete_todo_items", {"uids": uids}, call.context
                    )

        return {
            source.entity_id: {
                ATTR_ITEMS: [described(uid, item.summary) for item, uid in copies],
            }
            for source, copies in copied
        }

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
