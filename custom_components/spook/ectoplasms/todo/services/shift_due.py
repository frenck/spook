"""Spook - Your homie."""

from __future__ import annotations

import dataclasses
from datetime import date, datetime, timedelta
from typing import TYPE_CHECKING, cast

import voluptuous as vol

from homeassistant.components.todo import (
    DOMAIN,
    TodoItem,
    TodoItemStatus,
    TodoListEntity,
    TodoListEntityFeature,
)
from homeassistant.core import SupportsResponse
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import config_validation as cv
from homeassistant.util import dt as dt_util

from ....const import DOMAIN as SPOOK_DOMAIN
from ....services import AbstractSpookBatchedEntityComponentService
from .. import (
    ATTR_ITEMS,
    ATTR_STATUS,
    ITEMS_SCHEMA,
    STATUS_FILTER_SCHEMA,
    async_update_each,
    described,
    due_field,
    ensure_can_hold,
    in_order,
    select_items,
)

if TYPE_CHECKING:
    from homeassistant.core import EntityServiceResponse, ServiceCall

ATTR_DURATION = "duration"


def _shifted(item: TodoItem, duration: timedelta) -> date | datetime:
    """Return when an item is due, moved by the duration.

    A time moves on the clock of Home Assistant's own time zone, the one
    `todo.update_item` reads it in: a week later at nine is at nine again,
    also across the night the clocks change. A list can hand its times over
    in a zone of its own, or in UTC, which has no such night.
    """
    due = item.due
    if isinstance(due, datetime):
        due = dt_util.as_local(due)
    return cast("date | datetime", due) + duration


class SpookService(AbstractSpookBatchedEntityComponentService[TodoListEntity]):
    """To-do list service that moves the due of many items, later or earlier.

    `todo.update_item` sets a due, on one item, to a moment given. Pushing
    every open chore a week out while someone is away took a loop with a
    template per item, and one for a due date and another for a due time.

    Batched, so every list is checked before any is changed: a due date
    that cannot move by part of a day refuses the whole call.
    """

    domain = DOMAIN
    service = "shift_due"
    required_features = [TodoListEntityFeature.UPDATE_TODO_ITEM]
    supports_response = SupportsResponse.OPTIONAL
    # A chore that is done keeps the date it was due, unless asked.
    schema = {
        vol.Optional(ATTR_ITEMS): ITEMS_SCHEMA,
        vol.Required(ATTR_DURATION): cv.time_period,
        vol.Optional(
            ATTR_STATUS, default=[TodoItemStatus.NEEDS_ACTION]
        ): STATUS_FILTER_SCHEMA,
    }

    async def async_handle_service(
        self,
        entities: list[TodoListEntity],
        call: ServiceCall,
    ) -> EntityServiceResponse:
        """Handle the service call, for all its lists at once."""
        entities = in_order(entities)
        duration: timedelta = call.data[ATTR_DURATION]

        shifts = [(entity, self._shifting(entity, call)) for entity in entities]

        def _change(item: TodoItem) -> TodoItem | None:
            """Return the item with its due moved, or None when it cannot be.

            Without a due by now there is nothing to move, and a due that
            became a date cannot take part of a day. One whose status no
            longer matches, like a chore ticked off meanwhile, is not moved.
            """
            if item.due is None or item.status not in call.data[ATTR_STATUS]:
                return None
            if due_field(item.due) == "due_date" and duration % timedelta(days=1):
                return None
            return dataclasses.replace(item, due=_shifted(item, duration))

        response: EntityServiceResponse = {}
        for entity, items in shifts:
            changed = await async_update_each(entity, items, _change, call.context)
            response[entity.entity_id] = {
                ATTR_ITEMS: [described(item.uid, item.summary) for item in changed],
            }

        return response

    @staticmethod
    def _shifting(entity: TodoListEntity, call: ServiceCall) -> list[TodoItem]:
        """Return the items of one list whose due moves, once they all can.

        An item without a due has nothing to move, and is left alone, also
        when it is named. Nothing moves at all for no time.
        """
        duration: timedelta = call.data[ATTR_DURATION]
        if not duration:
            return []

        items = [
            item
            for item in select_items(
                entity, call.data.get(ATTR_ITEMS), call.data[ATTR_STATUS]
            )
            if item.due is not None
        ]

        for item in items:
            field = due_field(item.due)
            ensure_can_hold(entity, [str(field)])

            # A date silently drops any part of a day added to it: an hour
            # later would change nothing, and still be reported as done.
            if field == "due_date" and duration % timedelta(days=1):
                raise ServiceValidationError(
                    translation_domain=SPOOK_DOMAIN,
                    translation_key="todo_due_whole_days",
                    translation_placeholders={
                        "item": str(item.summary),
                        "entity_id": entity.entity_id,
                    },
                )

        return items
