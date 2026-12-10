"""Spook - Your homie."""

from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any, override

import probatio
import voluptuous as vol

from homeassistant.components.timer import DOMAIN, _format_timedelta
from homeassistant.components.timer.const import (
    STATUS_ACTIVE,
    STATUS_IDLE,
    STATUS_PAUSED,
)
from homeassistant.const import ATTR_ENTITY_ID, CONF_MODE
from homeassistant.core import split_entity_id, valid_entity_id
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.llm import ToolAnnotations, ToolResult
from homeassistant.util import dt as dt_util

from ....llm_tools.base import AbstractSpookTool, ToolGroup, error
from ..services.set_remaining import (
    CONF_REMAINING,
    MODE_AT_LEAST,
    MODE_AT_MOST,
    MODE_EXACT,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant, State
    from homeassistant.helpers.llm import LLMContext


def _time_left(state: State) -> str | None:
    """Return how long the timer has left now, as H:MM:SS.

    A running timer's `remaining` is what it had when it last started or
    changed, so that one is worked out from when it finishes.
    """
    if state.state == STATUS_ACTIVE and (end := state.attributes.get("finishes_at")):
        left = dt_util.parse_datetime(end) - dt_util.utcnow().replace(microsecond=0)
        return _format_timedelta(max(left, timedelta()))

    return state.attributes.get("remaining")


def _refusal(entity_id: str, state: State) -> ToolResult | None:
    """Return why this timer has no time left to set, or None if it has."""
    if state.state == STATUS_IDLE:
        # Said here in words, rather than as the action's refusal, which an
        # assistant could read as something being broken.
        return error(
            f"{entity_id} is idle: it is not running or paused, so it has "
            "no time left to set. Start it with the timer.start action, "
            "which takes a duration."
        )

    if state.state not in (STATUS_ACTIVE, STATUS_PAUSED):
        return error(
            f"{entity_id} is {state.state}, so there is no timer to set "
            "the time left of right now."
        )

    return None


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Set how long a running or paused timer has left."""

    domain = DOMAIN
    name = "spook__set_timer_remaining"
    group = ToolGroup.AUTOMATIONS
    icon = "mdi:timer-outline"
    title = "Set the time a timer has left"
    description = (
        "Set how long a running or paused timer has left, the same as the "
        "timer.set_remaining action. "
        "Use it when someone wants to add time to, extend, shorten or "
        "change a running or paused countdown timer. "
        "Mode exact sets it to that, at_least "
        "only ever adds time, at_most only ever takes time off. A paused "
        "timer stays paused, and resumes from the new time once started. "
        "Good for 'give the oven timer five more minutes' or 'make the "
        "hallway timer run at least another ten minutes'. An idle timer has "
        "no time left to set: start it with the timer.start action instead."
    )
    # Only the moment the timer finishes moves. Not idempotent: the same
    # call a few seconds later moves that moment again.
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=False, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "entity_id",
                description="The timer, by its entity ID, like 'timer.oven'.",
            ): str,
            probatio.Required(
                CONF_REMAINING,
                description=(
                    "How long the timer should have left, as HH:MM:SS, like "
                    "'00:05:00'. At least one second."
                ),
            ): str,
            probatio.Optional(
                CONF_MODE,
                description=(
                    "exact (the default), at_least (only adds time) or "
                    "at_most (only takes time off)."
                ),
                default=MODE_EXACT,
            ): probatio.In([MODE_EXACT, MODE_AT_LEAST, MODE_AT_MOST]),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Set the time left through `timer.set_remaining`.

        The action checks the time and the timer, and refuses with an error
        that says why. Going through it keeps one set of rules.
        """
        entity_id = args["entity_id"].strip().lower()

        if not valid_entity_id(entity_id) or split_entity_id(entity_id)[0] != DOMAIN:
            return error(
                f"{entity_id!r} is not a timer. Timers have entity IDs that "
                "start with 'timer.', like 'timer.oven'."
            )

        if (state := hass.states.get(entity_id)) is None:
            return error(f"There is no timer {entity_id}.")

        if (refusal := _refusal(entity_id, state)) is not None:
            return refusal

        try:
            await hass.services.async_call(
                DOMAIN,
                "set_remaining",
                {
                    ATTR_ENTITY_ID: entity_id,
                    CONF_REMAINING: args[CONF_REMAINING],
                    CONF_MODE: args[CONF_MODE],
                },
                blocking=True,
                context=llm_context.context,
            )
        except (HomeAssistantError, vol.Invalid) as err:
            return error(f"The time left of {entity_id} could not be set: {err}")

        state = hass.states.get(entity_id)
        if state is None:
            return error(f"{entity_id} went away while its time was being set.")

        return ToolResult(
            data={
                "entity_id": entity_id,
                "state": state.state,
                "remaining": _time_left(state),
                "finishes_at": state.attributes.get("finishes_at"),
                "duration": state.attributes.get("duration"),
            }
        )
