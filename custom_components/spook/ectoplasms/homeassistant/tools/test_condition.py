"""Spook - Your homie."""

from __future__ import annotations

from contextvars import copy_context
from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.condition import (
    async_from_config,
    async_validate_condition_config,
)
from homeassistant.helpers.condition.conditions import DisabledConditionChecker
from homeassistant.helpers.llm import ToolResult
from homeassistant.helpers.trace import suppress_template_error_logging, trace_get

from ....llm_tools.base import READ_ONLY, AbstractSpookTool, ToolGroup, error
from ....runs.trace_errors import safe_error_message
from ....writing.draft_checking import DraftError, draft_config

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.condition import ConditionChecker
    from homeassistant.helpers.llm import LLMContext


def _check(
    checker: ConditionChecker, variables: dict[str, Any] | None
) -> dict[str, Any]:
    """Return what one condition says right now, and the template errors on the way.

    Run in a context of its own: the trace the errors are read from is a
    context variable, and the conversation calling this may have one of its
    own that should not be wiped.

    The errors quote the template and the value it read, which can be a
    token or a code. Both go through what cleans the errors of a run.
    """

    def _in_own_context() -> dict[str, Any]:
        trace = trace_get()
        try:
            with suppress_template_error_logging():
                result = checker.async_check(variables=variables)
        except HomeAssistantError as err:
            return {"result": None, "error": safe_error_message(str(err))}

        # A disabled condition says nothing, and Home Assistant skips it
        # when it checks a list. Not a result nobody could decide.
        if isinstance(checker, DisabledConditionChecker):
            return {
                "result": None,
                "skipped": True,
                "note": "It is disabled, so Home Assistant skips it.",
            }

        answer: dict[str, Any] = {"result": result}
        if template_errors := [
            safe_error_message(template_error)
            for elements in trace.values()
            for element in elements
            for template_error in element.template_errors
        ]:
            answer["template_errors"] = template_errors
        return answer

    return copy_context().run(_in_own_context)


def _kind(config: dict[str, Any]) -> str:
    """Return what kind of condition this is, the way a person would name it."""
    return str(config.get("condition", "unknown"))


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Say whether a condition passes right now."""

    # What is home, who is where: answers can tell as much.
    about_people = True

    domain = DOMAIN
    name = "spook__test_condition"
    group = ToolGroup.AUTOMATIONS
    icon = "spook:automation-condition"
    title = "Test a condition"
    description = (
        "Say whether a condition, written the way an automation writes it, "
        "passes right now, with Home Assistant's own condition code. Use it "
        "when someone asks whether a condition holds, why an automation's "
        "condition stops it, or wants to try a state, time or template "
        "condition before saving; to walk a whole automation or script, use "
        "spook__dry_run. Runs "
        "nothing and changes nothing. Give a list to test each one on its "
        "own too: the answer says which of them hold, and the result is "
        "whether all do, like the conditions of an automation. A disabled "
        "condition is skipped, like an automation skips it. Any other "
        "result of null means Home Assistant could not decide, with the "
        "error."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Required(
                "condition",
                description=(
                    "One condition, or a list of them, as the JSON an "
                    "automation holds, like {'condition': 'state', "
                    "'entity_id': 'sun.sun', 'state': 'below_horizon'}."
                ),
            ): probatio.Any(dict, [dict]),
            probatio.Optional(
                "variables",
                description=(
                    "Variables the templates in the condition can read, like "
                    "the trigger of an automation would give them."
                ),
            ): dict,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Validate each condition, then check it."""
        given = args["condition"]
        configs: list[dict[str, Any]] = given if isinstance(given, list) else [given]
        if not configs:
            return error("Give at least one condition.")

        # Wrapped like a draft by some conversation agents, so read the same.
        try:
            variables = draft_config(args.get("variables") or {})
        except DraftError as err:
            return error(f"The variables could not be read. {err}")

        checked: list[dict[str, Any]] = []
        for index, config in enumerate(configs):
            try:
                validated = await async_validate_condition_config(
                    hass, cv.CONDITION_SCHEMA(config)
                )
                checker = await async_from_config(hass, validated)
            except (probatio.Invalid, HomeAssistantError) as err:
                return error(
                    f"Condition {index} is not one Home Assistant takes: {err}"
                )

            try:
                checked.append(
                    {"index": index, "condition": _kind(config)}
                    | _check(checker, variables)
                )
            finally:
                checker.async_unload()

        results = [
            condition["result"] for condition in checked if not condition.get("skipped")
        ]
        if False in results:
            result: bool | None = False
        elif None in results:
            result = None
        else:
            result = True

        if not isinstance(given, list):
            del checked[0]["index"]
            return ToolResult(data=checked[0])
        return ToolResult(data={"result": result, "conditions": checked})
