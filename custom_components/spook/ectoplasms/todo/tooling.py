"""Spook - Your homie. What the assistant tools for to-do lists share.

Each goes through one of Spook's to-do actions. Those check the list, the
items and who asked, and refuse with an error that says why: going through
them keeps one set of rules.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import probatio
import voluptuous as vol

from homeassistant.components.todo import DOMAIN
from homeassistant.const import ATTR_ENTITY_ID
from homeassistant.core import split_entity_id, valid_entity_id
from homeassistant.exceptions import HomeAssistantError

from ...llm_tools.base import error

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext, ToolResult

ENTITY_ID_PARAMETER = probatio.Required(
    "entity_id",
    description="The to-do list, by its entity ID, like 'todo.shopping_list'.",
)

ITEMS_PARAMETER_DESCRIPTION = (
    "The items, by title or uid, exactly as on the list. Leave this out for every item."
)


def todo_list(hass: HomeAssistant, value: str) -> str | ToolResult:
    """Return the entity ID of a to-do list, or why it is not one."""
    entity_id = value.strip().lower()

    if not valid_entity_id(entity_id) or split_entity_id(entity_id)[0] != DOMAIN:
        return error(
            f"{entity_id!r} is not a to-do list. To-do lists have entity IDs "
            "that start with 'todo.', like 'todo.shopping_list'."
        )

    if hass.states.get(entity_id) is None:
        return error(f"There is no to-do list {entity_id}.")

    return entity_id


async def async_run_action(
    hass: HomeAssistant,
    llm_context: LLMContext,
    service: str,
    entity_id: str,
    data: dict[str, Any],
) -> dict[str, Any] | ToolResult:
    """Call one of the to-do actions on one list, and return its response.

    Its response for that list, or why there is none.
    """
    try:
        response = await hass.services.async_call(
            DOMAIN,
            service,
            {ATTR_ENTITY_ID: entity_id, **data},
            blocking=True,
            context=llm_context.context,
            return_response=True,
        )
    except (HomeAssistantError, vol.Invalid) as err:
        return error(f"todo.{service} on {entity_id} was refused: {err}")

    result = (response or {}).get(entity_id)
    if not isinstance(result, dict):
        # Home Assistant passes over a list that is unavailable.
        state = hass.states.get(entity_id)
        return error(
            f"{entity_id} is {state.state if state else 'gone'}, so nothing "
            "was changed on it."
        )

    return result
