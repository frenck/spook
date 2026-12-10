"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.recorder import DOMAIN
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....llm_tools.base import DEFAULT_LIMIT, AbstractSpookTool, ToolGroup, error
from ....recorder_database.statistics_fixing import (
    NOT_WHAT_WAS_SHOWN,
    async_clear,
    async_look_in_time,
    clear_refusal,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext

    from ....recorder_database.statistics_fixing import StatisticsLook


def _after_clearing(look: StatisticsLook) -> str:
    """Return what happens now that the statistics are gone."""
    words = (
        "Their history is gone. An entity that is still recorded, with a "
        "state class, starts new statistics from now."
    )
    if any(
        "no_state" in look.kinds(statistic_id) for statistic_id in look.statistic_ids
    ):
        words += (
            " Spook's repair about orphaned statistics drops them at its next "
            "look, within a few minutes."
        )
    if look.used_by or look.energy:
        words += (
            " The places using them show nothing from before now. "
            "spook__find_usages finds them for one entity ID."
        )
    return words


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Clear broken long-term statistics, after showing what goes."""

    domain = DOMAIN
    name = "spook__clear_statistics"
    group = ToolGroup.TROUBLESHOOTING
    icon = "spook:chart-line-off"
    title = "Clear statistics"
    description = (
        "Delete the long-term statistics of one or more statistic IDs, the "
        "fix Home Assistant's Statistics page offers for the problems "
        "spook__statistics_problems lists: statistics without an entity, "
        "of an entity no longer recorded, or whose state class, mean type or "
        "unit changed. "
        "Use it when someone wants to delete, purge or clean up old or "
        "broken long-term statistics, the history of removed sensors, or "
        "fix the statistics problems of the energy dashboard. "
        "Refused for a statistic without such a problem, and "
        "for one without a state that Home Assistant still knows or that "
        "looked abandoned only briefly. Two steps: without confirm it deletes "
        "nothing, and returns each statistic with its problem, how much "
        "history it holds and since when, where the energy dashboard uses it "
        "and the other places using its entity ID, with a confirm token. "
        "Show that to the person. Only after they agree, call again with "
        "confirm set to that token. It refuses when anything shown changed "
        "since. The history does not come back."
    )
    prompt_hint = "Use spook__clear_statistics to delete broken long-term statistics."
    # Cleared history does not come back.
    annotations = ToolAnnotations(
        read_only=False, destructive=True, idempotent=False, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "statistic_ids",
                description=(
                    "The statistic IDs to clear, like 'sensor.old_meter', "
                    f"at most {DEFAULT_LIMIT}."
                ),
            ): probatio.All([str], probatio.Length(min=1, max=DEFAULT_LIMIT)),
            probatio.Optional(
                "confirm",
                description=(
                    "The confirm token of the preview the person saw and "
                    "agreed to, to clear it. Left out, it only previews."
                ),
            ): str,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Preview what goes, or clear it once that is confirmed."""
        look = await async_look_in_time(
            hass, args["statistic_ids"], "Nothing was cleared."
        )
        if isinstance(look, str):
            return error(look)

        # Asked on the confirming call too: a sensor can have come back.
        refusals = {
            statistic_id: refusal
            for statistic_id in look.statistic_ids
            if (refusal := clear_refusal(look, statistic_id)) is not None
        }
        if refusals:
            return error(
                " ".join(refusals.values())
                + " Nothing was cleared. Leave those out to clear the rest."
            )

        token = look.token("clear")
        confirm: str | None = args.get("confirm")

        if confirm is None:
            return ToolResult(
                data={
                    "action": "nothing_cleared",
                    **look.as_dict(),
                    "confirm": token,
                    "next": (
                        "Show the person each statistic, its problem, how much "
                        "history goes, and what uses it. Only when they agree, "
                        "call again with confirm set to this confirm token."
                    ),
                }
            )

        if confirm != token:
            return error(NOT_WHAT_WAS_SHOWN)

        if (failure := await async_clear(hass, look.statistic_ids)) is not None:
            return error(failure)

        return ToolResult(
            data={
                "action": "cleared",
                **look.as_dict(),
                "next": _after_clearing(look),
            }
        )
