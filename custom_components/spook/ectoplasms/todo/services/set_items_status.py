"""Spook - Your homie."""

from __future__ import annotations

import dataclasses
from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.components.todo import (
    DOMAIN,
    TodoItem,
    TodoListEntity,
    TodoListEntityFeature,
)
from homeassistant.core import SupportsResponse

from ....services import AbstractSpookBatchedEntityComponentService
from .. import (
    ATTR_ITEMS,
    ATTR_STATUS,
    ITEMS_SCHEMA,
    STATUSES,
    async_update_each,
    described,
    in_order,
    select_items,
)

if TYPE_CHECKING:
    from homeassistant.core import EntityServiceResponse, ServiceCall


class SpookService(AbstractSpookBatchedEntityComponentService[TodoListEntity]):
    """To-do list service that ticks off, or opens up again, many items at once.

    `todo.update_item` changes one. Ticking off the whole shopping list, or
    resetting a packing list for the next trip, took a loop over every item.
    The shopping list has `shopping_list.incomplete_all` for the latter, and
    no other list has anything.

    Batched, so every list is checked before any is changed: an item named
    that is not on one of them refuses the whole call.
    """

    domain = DOMAIN
    service = "set_items_status"
    required_features = [TodoListEntityFeature.UPDATE_TODO_ITEM]
    supports_response = SupportsResponse.OPTIONAL
    schema = {
        vol.Optional(ATTR_ITEMS): ITEMS_SCHEMA,
        vol.Required(ATTR_STATUS): vol.In(STATUSES),
    }

    async def async_handle_service(
        self,
        entities: list[TodoListEntity],
        call: ServiceCall,
    ) -> EntityServiceResponse:
        """Handle the service call, for all its lists at once."""
        entities = in_order(entities)
        status = call.data[ATTR_STATUS]

        # An item already where it should be is left alone: no call to the
        # list, which for a list of a service is a request over the internet.
        changes = [
            (
                entity,
                [
                    item
                    for item in select_items(entity, call.data.get(ATTR_ITEMS), None)
                    if item.status != status
                ],
            )
            for entity in entities
        ]

        def _change(item: TodoItem) -> TodoItem | None:
            """Return the item with the status, or None when it has it now."""
            if item.status == status:
                return None
            return dataclasses.replace(item, status=status)

        response: EntityServiceResponse = {}
        for entity, items in changes:
            changed = await async_update_each(entity, items, _change, call.context)
            response[entity.entity_id] = {
                ATTR_ITEMS: [described(item.uid, item.summary) for item in changed],
            }

        return response
