"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.helpers.llm import ToolResult

from ....llm_tools.base import (
    DEFAULT_LIMIT,
    MAX_LIMIT,
    READ_ONLY,
    AbstractSpookTool,
    ToolGroup,
)
from ....ui_helpers.tools import async_find_candidates, candidate_row

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Tell where a helper would replace a template made by hand."""

    domain = DOMAIN
    name = "spook__helper_candidates"
    group = ToolGroup.AUTOMATIONS
    icon = "mdi:code-braces-box"
    title = "Find templates a helper does better"
    description = (
        "Find templates in automations, scripts and template entities that "
        "do by hand what a helper does better. Use it when someone wants to "
        "simplify or clean up their templates, or asks whether a helper "
        "could replace one they have; for a template not saved yet, or a "
        "need, use spook__suggest_helper. Only what the template shows "
        "for certain: the time since an entity last changed, worked out from "
        "last_changed, which a restart resets (time in state helper); a "
        "template sensor that is one sensor times a factor plus an offset "
        "(calibration helper); one that is the sum, average, minimum or "
        "maximum of a few sensors (min/max helper). Each result names the "
        "helper, where the template is, the entities it reads and why. "
        "Templates made by a blueprint are left out. Nothing here is a "
        "problem: it is a suggestion, for the person to decide on."
    )
    prompt_hint = (
        "Use spook__helper_candidates to find templates a helper could replace."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of results to return "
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
        """Look at every template, off the event loop."""
        candidates = await async_find_candidates(hass)
        if not candidates:
            return ToolResult(
                data={
                    "total": 0,
                    "candidates": [],
                    "hint": (
                        "No template in the automations, scripts or template "
                        "entities clearly does what a helper does. That is "
                        "only about the shapes this knows; for anything "
                        "else, use spook__suggest_helper with the need."
                    ),
                }
            )

        data: dict[str, Any] = {
            "total": len(candidates),
            "candidates": [
                candidate_row(candidate) for candidate in candidates[: args["limit"]]
            ],
        }
        if len(candidates) > args["limit"]:
            data["next"] = (
                f"{len(candidates) - args['limit']} more. Ask again with a "
                f"higher limit (max {MAX_LIMIT})."
            )
        return ToolResult(data=data)
