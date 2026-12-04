"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import voluptuous as vol

from homeassistant.components.todo import (
    DOMAIN,
    TodoItem,
    TodoItemStatus,
    TodoListEntity,
    TodoListEntityFeature,
)
from homeassistant.core import SupportsResponse
from homeassistant.helpers import config_validation as cv
from homeassistant.util import dt as dt_util

from ....services import AbstractSpookBatchedEntityComponentService
from .. import (
    ATTR_ITEMS,
    ATTR_SKIP_EXISTING,
    FIELD_FEATURES,
    async_create_item,
    described,
    ensure_can_hold,
    in_order,
    open_titles,
    same_title,
)

if TYPE_CHECKING:
    from homeassistant.core import EntityServiceResponse, ServiceCall

ATTR_DUE_DATE = "due_date"
ATTR_DUE_DATETIME = "due_datetime"
ATTR_DESCRIPTION = "description"


class SpookService(AbstractSpookBatchedEntityComponentService[TodoListEntity]):
    """To-do list service that adds many items at once.

    `todo.add_item` adds one. A recipe's ten ingredients on the shopping
    list took a loop of ten calls, and one more check per item to keep what
    is already on it from being added twice.

    Batched, so every list is checked before anything is added to any of
    them: a due date one of them cannot keep refuses the whole call.
    """

    domain = DOMAIN
    service = "add_items"
    required_features = [TodoListEntityFeature.CREATE_TODO_ITEM]
    supports_response = SupportsResponse.OPTIONAL
    # The fields read the way `todo.add_item` reads them.
    schema = {
        vol.Required(ATTR_ITEMS): vol.All(
            cv.ensure_list,
            [vol.All(cv.string, str.strip, vol.Length(min=1))],
            vol.Length(min=1),
        ),
        vol.Exclusive(ATTR_DUE_DATE, "due"): cv.date,
        vol.Exclusive(ATTR_DUE_DATETIME, "due"): vol.All(cv.datetime, dt_util.as_local),
        vol.Optional(ATTR_DESCRIPTION): cv.string,
        vol.Optional(ATTR_SKIP_EXISTING, default=False): cv.boolean,
    }

    async def async_handle_service(
        self,
        entities: list[TodoListEntity],
        call: ServiceCall,
    ) -> EntityServiceResponse:
        """Handle the service call, for all its lists at once."""
        entities = in_order(entities)
        fields = [field for field in FIELD_FEATURES if field in call.data]
        for entity in entities:
            ensure_can_hold(entity, fields)

        response: EntityServiceResponse = {}
        for entity in entities:
            response[entity.entity_id] = {
                ATTR_ITEMS: await self._async_add(entity, call),
            }

        return response

    async def _async_add(
        self, entity: TodoListEntity, call: ServiceCall
    ) -> list[dict[str, Any]]:
        """Add the items to one list, in the order given, and return them."""
        skip_existing: bool = call.data[ATTR_SKIP_EXISTING]
        # What is on the list still to do, and what this call already
        # added: the same thing twice in one recipe goes on once.
        present = set(open_titles(entity)) if skip_existing else set()

        added = []
        for summary in call.data[ATTR_ITEMS]:
            if skip_existing:
                if same_title(summary) in present:
                    continue
                present.add(same_title(summary))

            item = TodoItem(
                summary=summary,
                status=TodoItemStatus.NEEDS_ACTION,
                due=call.data.get(ATTR_DUE_DATE, call.data.get(ATTR_DUE_DATETIME)),
                description=call.data.get(ATTR_DESCRIPTION),
            )
            uid = await async_create_item(entity, item, call.context)
            added.append(described(uid, summary))

        return added
