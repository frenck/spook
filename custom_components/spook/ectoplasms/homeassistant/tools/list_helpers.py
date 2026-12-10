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
from ....ui_helpers.tools import async_list_helpers

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """List the helpers of this house, and what each reads."""

    domain = DOMAIN
    name = "spook__list_helpers"
    group = ToolGroup.AUTOMATIONS
    icon = "mdi:tools"
    title = "List helpers"
    description = (
        "List the helpers in this house, Home Assistant's and Spook's, with "
        "the entities each one reads. Use it when someone asks which helpers "
        "there are, like toggles (input_boolean), counters, timers, number "
        "inputs, min/max, utility meters or template sensors, or what a "
        "helper is built from. For templates a helper could replace, use "
        "spook__helper_candidates. One row per helper entity: its entity ID, "
        "name, the helper's domain (like 'min_max' or 'spook_calibration') "
        "and its kind: 'ui' for one made in the helper dialog, 'config_entry' "
        "for one made with a config flow, 'yaml' for one from YAML, which "
        "only the YAML can change. A helper that reads nothing, like a "
        "toggle, has no 'reads'."
    )
    prompt_hint = "Use spook__list_helpers for the helpers a house has."
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "domain",
                description=(
                    "Only the helpers of this domain, like 'input_boolean', "
                    "'template' or 'spook_time_in_state'."
                ),
            ): str,
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of helpers to return "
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
        """List the helpers, by domain and entity ID."""
        rows = await async_list_helpers(hass)

        if (domain := args.get("domain")) is not None:
            domain = domain.strip().casefold()
            rows = [row for row in rows if row.domain == domain]

        if not rows:
            return ToolResult(
                data={
                    "total": 0,
                    "helpers": [],
                    "hint": (
                        f"This house has no helpers of the domain {domain!r}. "
                        "Leave the domain out to see them all."
                        if domain is not None
                        else "This house has no helpers. Use "
                        "spook__suggest_helper to find one for a need."
                    ),
                }
            )

        data: dict[str, Any] = {
            "total": len(rows),
            "helpers": [row.as_dict() for row in rows[: args["limit"]]],
        }
        if len(rows) > args["limit"]:
            data["next"] = (
                f"{len(rows) - args['limit']} more. Ask again with a domain, "
                f"or a higher limit (max {MAX_LIMIT})."
            )
        return ToolResult(data=data)
