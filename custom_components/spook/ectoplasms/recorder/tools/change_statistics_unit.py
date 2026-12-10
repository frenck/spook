"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.recorder import DOMAIN
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....llm_tools.base import AbstractSpookTool, ToolGroup, error
from ....recorder_database.statistics_fixing import (
    NOT_WHAT_WAS_SHOWN,
    UNITS_CHANGED,
    async_look_in_time,
    async_set_unit,
    unit_refusal,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Give statistics the unit their entity reports now, after showing it."""

    domain = DOMAIN
    name = "spook__change_statistics_unit"
    group = ToolGroup.TROUBLESHOOTING
    icon = "mdi:ruler"
    title = "Change the unit of statistics"
    description = (
        "Give the long-term statistics of one statistic ID the unit its "
        "entity reports now, the fix Home Assistant's Statistics page offers "
        "when the unit changed to one the old statistics cannot be converted "
        "from. "
        "Use it when a statistics problem says the unit of a sensor "
        "changed, like after an integration update, and its long-term "
        "history, graphs or energy dashboard stopped working. "
        "Only for that problem: refused otherwise. The values stay as "
        "they are, only their unit changes, so use it when the old values "
        "were in the new unit all along. Otherwise clear them with "
        "spook__clear_statistics. Two steps: without confirm it changes "
        "nothing, and returns the statistic, the old and the new unit, how "
        "much history it holds, where the energy dashboard uses it and the "
        "other places using its entity ID, with a confirm token. Show that "
        "to the person. Only after they agree, call again with confirm set "
        "to that token. It refuses when anything shown changed since."
    )
    # The old unit is not kept anywhere: changing it back takes knowing it.
    annotations = ToolAnnotations(
        read_only=False, destructive=True, idempotent=False, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "statistic_id",
                description="The statistic ID, like 'sensor.water_meter'.",
            ): probatio.All(str, probatio.Length(min=1)),
            probatio.Optional(
                "confirm",
                description=(
                    "The confirm token of the preview the person saw and "
                    "agreed to, to change it. Left out, it only previews."
                ),
            ): str,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Preview the change, or make it once that is confirmed."""
        statistic_id: str = args["statistic_id"].strip()
        look = await async_look_in_time(hass, [statistic_id], "Nothing was changed.")
        if isinstance(look, str):
            return error(look)

        # Asked on the confirming call too: the entity can have changed back.
        if (refusal := unit_refusal(look, statistic_id)) is not None:
            return error(f"{refusal} Nothing was changed.")

        # Checked for by the refusal just now.
        problem = look.problem(statistic_id, UNITS_CHANGED) or {}
        change = {
            "from_unit": problem.get("metadata_unit"),
            "to_unit": problem.get("state_unit"),
        }

        token = look.token("unit")
        confirm: str | None = args.get("confirm")

        if confirm is None:
            return ToolResult(
                data={
                    "action": "nothing_changed",
                    **change,
                    **look.as_dict(),
                    "confirm": token,
                    "next": (
                        "Show the person the statistic, the old and the new "
                        "unit, and what uses it. Tell them the values are not "
                        "converted. Only when they agree, call again with "
                        "confirm set to this confirm token."
                    ),
                }
            )

        if confirm != token:
            return error(NOT_WHAT_WAS_SHOWN)

        if (
            failure := await async_set_unit(
                hass,
                statistic_id,
                problem.get("state_unit"),
                problem.get("state_unit_class"),
            )
        ) is not None:
            return error(failure)

        return ToolResult(
            data={
                "action": "changed",
                **change,
                **look.as_dict(),
                "next": (
                    "The old statistics now carry the unit the entity reports, "
                    "values as they were, and new ones are added to them "
                    "again from the next five minutes."
                ),
            }
        )
