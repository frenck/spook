"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio
import voluptuous as vol

from homeassistant.components.script import DOMAIN
from homeassistant.const import ATTR_ENTITY_ID
from homeassistant.core import split_entity_id, valid_entity_id
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....llm_tools.base import AbstractSpookTool, ToolGroup, error

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


def _when(args: dict[str, Any]) -> tuple[str, dict[str, Any]] | ToolResult:
    """Return the action to call and its time, or why there is none.

    `script.run_in` for a duration, `script.run_at` for a time. Read here,
    so a time that is no time says so in words about the tool's own fields.
    """
    if ("duration" in args) == ("at" in args):
        return error("Give either duration or at, one of the two.")

    try:
        if "duration" in args:
            return "run_in", {"duration": cv.positive_time_period(args["duration"])}

        return "run_at", {"at": cv.datetime(args["at"])}
    # A date that is no date, like 30 February, gets past the parser and
    # trips over the calendar with a ValueError instead.
    except (vol.Invalid, ValueError) as err:
        return error(f"That time cannot be read: {err}")


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Start a script once, later, restarts of Home Assistant included."""

    domain = DOMAIN
    name = "spook__schedule_script_run"
    group = ToolGroup.AUTOMATIONS
    icon = "spook:script-text-clock"
    title = "Schedule a script run"
    description = (
        "Start one script once, later: after a duration, or at a time. "
        "Use it when someone wants to run a script later, in some minutes "
        "or at a set time, set a reminder, or delay or postpone something "
        "once, without writing an automation. "
        "The "
        "same as the script.run_in and script.run_at actions. The run is "
        "written down, so it survives a restart of Home Assistant; one whose "
        "time passed while Home Assistant was down starts once it is back, "
        "unless skip_if_missed is true. A script has at most one scheduled "
        "run: scheduling another replaces it. Good for 'remind me again in "
        "20 minutes' or 'warm up the house at 6'. Use "
        "spook__list_scheduled_script_runs to see what is scheduled, "
        "spook__cancel_scheduled_script_run to drop one."
    )
    # A run replaced is gone, and the script does whatever it does.
    annotations = ToolAnnotations(
        read_only=False, destructive=True, idempotent=False, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "entity_id",
                description="The script, by its entity ID, like 'script.wake_up'.",
            ): str,
            probatio.Optional(
                "duration",
                description=(
                    "How long from now to start it, as HH:MM:SS, like "
                    "'00:20:00'. Give this or at, not both."
                ),
            ): str,
            probatio.Optional(
                "at",
                description=(
                    "When to start it, like '2026-12-24 18:00:00'. A time "
                    "without a time zone is in the time zone of Home "
                    "Assistant. Give this or duration, not both."
                ),
            ): str,
            probatio.Optional(
                "variables",
                description="Variables to hand the script when it starts.",
            ): dict,
            probatio.Optional(
                "skip_if_missed",
                description=(
                    "Drop the run when Home Assistant is not running at its "
                    "time, rather than start it once Home Assistant is back "
                    "(default: false)."
                ),
                default=False,
            ): bool,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Schedule the run through `script.run_in` or `script.run_at`.

        The actions check the time and the variables, and refuse with an
        error that says why. Going through them keeps one set of rules.
        """
        entity_id = args["entity_id"].strip().lower()

        if not valid_entity_id(entity_id) or split_entity_id(entity_id)[0] != DOMAIN:
            return error(
                f"{entity_id!r} is not a script. Scripts have entity IDs that "
                "start with 'script.', like 'script.wake_up'."
            )

        if (state := hass.states.get(entity_id)) is None:
            return error(f"There is no script {entity_id}.")

        if isinstance(when := _when(args), ToolResult):
            return when

        service, data = when
        data.update(
            {
                ATTR_ENTITY_ID: entity_id,
                "variables": args.get("variables", {}),
                "skip_if_missed": args["skip_if_missed"],
            }
        )

        try:
            response = await hass.services.async_call(
                DOMAIN,
                service,
                data,
                blocking=True,
                context=llm_context.context,
                return_response=True,
            )
        except (HomeAssistantError, vol.Invalid) as err:
            return error(f"The run of {entity_id} could not be scheduled: {err}")

        scheduled = (response or {}).get(entity_id)
        if not isinstance(scheduled, dict):
            # Home Assistant passes over a script that is out of reach.
            return error(
                f"{entity_id} is {state.state}, so there is no script to "
                "schedule a run of."
            )

        return ToolResult(
            data={
                "entity_id": entity_id,
                "action": "scheduled",
                "runs_at": scheduled["runs_at"],
                "note": (
                    "The run is written down, and survives a restart. "
                    "Scheduling this script again moves it."
                ),
            }
        )
