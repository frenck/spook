"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.helpers.entity_component import DATA_INSTANCES
from homeassistant.helpers.llm import ToolResult

from ....dry_run import DryRunError, async_dry_run, kind_of
from ....llm_tools.base import (
    DEFAULT_LIMIT,
    MAX_LIMIT,
    READ_ONLY,
    AbstractSpookTool,
    ToolGroup,
    error,
)
from ....writing.draft_checking import DraftError, draft_config

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


def _written_config(hass: HomeAssistant, entity_id: str) -> dict[str, Any] | None:
    """Return the configuration of a loaded automation or script, as written.

    One made from a blueprint comes filled in, the way Home Assistant loaded
    it. One that did not load has none.
    """
    domain = kind_of(entity_id)
    component = hass.data.get(DATA_INSTANCES, {}).get(domain)
    entity = None if component is None else component.get_entity(entity_id)
    config = getattr(entity, "raw_config", None)
    return config if isinstance(config, dict) else None


def _what_to_walk(
    hass: HomeAssistant, args: dict[str, Any]
) -> tuple[str, dict[str, Any]]:
    """Return what kind of thing to walk, and its configuration as written.

    Raises `DryRunError` with what is wrong with the question. Both an
    entity and a draft is a question about two things: no schema says so,
    as a model reads an exclusive pair in a schema badly.
    """
    if "entity_id" in args and "draft" in args:
        message = "Give the entity_id of an automation or script, or a draft, not both."
        raise DryRunError(message)

    if (entity_id := args.get("entity_id")) is not None:
        if (kind := kind_of(entity_id)) is None:
            message = "Give an automation or a script, like automation.x."
            raise DryRunError(message)
        if (config := _written_config(hass, entity_id)) is None:
            message = (
                f"{entity_id} is not loaded, so there is nothing to walk. "
                "spook__diagnose_automation says why an automation is not."
            )
            raise DryRunError(message)
    elif (draft := args.get("draft")) is not None:
        kind = draft["kind"]
        config = draft_config(draft["config"])
    else:
        message = "Give the entity_id of an automation or script, or a draft."
        raise DryRunError(message)

    if args.get("trigger") is not None and kind != "automation":
        message = "Only an automation has a trigger. Give a script variables."
        raise DryRunError(message)
    return kind, config


def _trigger(trigger: dict[str, Any] | None) -> dict[str, Any] | None:
    """Return the trigger asked for, its data also when it came in as a JSON string.

    Its data is an object without fixed properties, which Gemini gets as
    one string, like the variables.
    """
    if trigger is None or "data" not in trigger:
        return trigger
    return {**trigger, "data": draft_config(trigger["data"])}


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Say what an automation or script would do right now, without running it."""

    domain = DOMAIN
    name = "spook__dry_run"
    group = ToolGroup.AUTOMATIONS
    icon = "mdi:shoe-print"
    title = "Dry run an automation or script"
    description = (
        "Walk an automation or script, saved or a draft, the way a run would "
        "take it right now, and run nothing: no action is called, no event "
        "fired, nothing changes. Use it when someone asks what an automation "
        "or script would do now, whether it would work, what if a sensor "
        "were wet, or wants to test or simulate it safely. For one trigger "
        "or condition, use spook__test_trigger or spook__test_condition "
        "instead. Per step: the conditions with the values "
        "they saw, the branch taken, the variables set, and each action call "
        "with its data rendered, invalid data, an action that does not exist, "
        "and the entities it reaches, each judged against its state now: "
        "already (a run changes nothing there), changes (with before and "
        "after), every_run (a toggle, a notification: it changes something "
        "every time), or unknown with why. changes_nothing says whether a "
        "run right now would change nothing at all. Every entity already "
        "where the run takes it is what an idempotent automation leaves "
        "behind after its first run; every_run never is. A notification "
        "with a fixed notification_id is judged by what is shown now. A "
        "phone notification cleared by its tag, or replaced by it on an "
        "Android phone told alert_once, is safe to repeat but unknown: the "
        "phone is not seen. A tagged one that still alerts is every_run, "
        "with a note. "
        "Whatever Spook does not know, like trigger data not given, an "
        "action's response, or the state of an entity an earlier step "
        "changes, is said to be unknown, never guessed. A delay or a wait "
        "is walked with its duration or timeout rendered; once a step waits, "
        "every later read of a state or of the clock is unknown, and a wait "
        "that may time out with continue_on_timeout false ends the walk as "
        "cannot_tell. A wait template already true now passes at once. "
        "A repeat is walked round by round, each step with its rounds, for "
        "as many as are known. A script it calls is walked too: runs says "
        "how that went, and the paths of its steps start with that of the "
        "call. One started with script.turn_on runs in the background, so "
        "what it and the rest change is unknown to each other. A script that "
        "calls itself, or a loop that goes on too long, ends the walk as "
        "cannot_tell. steps_left_out counts the steps not listed. Steps it "
        "does not walk yet, like parallel steps, an event, a scene, a device "
        "action, or a call that runs another automation, end the walk as "
        "cannot_tell with why. Paths are those of Home Assistant's traces, "
        "except in a called script. Checking a draft with a device trigger, condition or action "
        "can install what that integration needs first, as the editor does. "
        "With assume, the walk reads states you pretend instead of the real "
        "ones, everywhere it reads them, and the house stays as it is: what "
        "would it do if the leak sensor were wet. The answer says which "
        "assumptions the walk read, which it never read, and which entity "
        "Home Assistant has no state for (not assumed: read as missing)."
    )
    prompt_hint = (
        "Use spook__dry_run for what an automation or script would do right "
        "now, without running it."
    )
    annotations = READ_ONLY
    # Conditions and trigger data can say where people are.
    about_people = True
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "entity_id",
                description=(
                    "The automation or script to dry run, like "
                    "'automation.evening_lights'. Give this or draft."
                ),
            ): str,
            probatio.Optional(
                "draft",
                description=(
                    "A draft to dry run instead, as {'kind': 'automation' or "
                    "'script', 'config': the JSON object it would be saved as}."
                ),
            ): {
                probatio.Required("kind"): probatio.In(["automation", "script"]),
                probatio.Required("config"): dict,
            },
            probatio.Optional(
                "trigger",
                description=(
                    "For an automation: the trigger that starts the run, by "
                    "its index or its ID, with the data it would carry, like "
                    "{'id': 'arrived', 'data': {'to_state': 'home'}}. A state "
                    "can be a state or {'state', 'attributes'}. Without it, "
                    "anything that reads the trigger is unknown."
                ),
            ): {
                probatio.Optional("index"): probatio.All(
                    probatio.Coerce(int), probatio.Range(min=0)
                ),
                probatio.Optional("id"): str,
                probatio.Optional("data"): dict,
            },
            probatio.Optional(
                "variables",
                description=(
                    "The fields of a script, or variables for an automation "
                    "run, the way a call would hand them over."
                ),
            ): dict,
            probatio.Optional(
                "assume",
                description=(
                    "States to pretend instead of the real ones, by entity ID, "
                    "like {'binary_sensor.kitchen_leak': 'on'}. A state can be "
                    "a state, or {'state', 'attributes'}: attributes given go "
                    "over the real ones. Nothing in the house changes."
                ),
            ): dict,
            probatio.Optional(
                "skip_conditions",
                description=(
                    "Leave an automation's conditions out, like running its "
                    "actions from the editor."
                ),
                default=False,
            ): bool,
            probatio.Optional(
                "limit",
                description=(
                    "How many entities to list per call, the rest counted "
                    f"(default: {DEFAULT_LIMIT}, max: {MAX_LIMIT})."
                ),
                default=DEFAULT_LIMIT,
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=1, max=MAX_LIMIT)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Find what to walk, then walk it."""
        try:
            kind, config = _what_to_walk(hass, args)
            answer = await async_dry_run(
                hass,
                kind,
                config,
                entity_id=args.get("entity_id"),
                trigger=_trigger(args.get("trigger")),
                variables=draft_config(args.get("variables") or {}),
                skip_conditions=args["skip_conditions"],
                limit=args["limit"],
                assume=draft_config(args.get("assume") or {}),
            )
        except (DraftError, DryRunError) as err:
            return error(str(err))
        return ToolResult(data=answer)
