"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio
from sqlalchemy.exc import SQLAlchemyError

from homeassistant.components.recorder import DOMAIN
from homeassistant.helpers.llm import ToolResult

from ....llm_tools.base import (
    DEFAULT_LIMIT,
    MAX_LIMIT,
    READ_ONLY,
    AbstractSpookTool,
    ToolGroup,
    error,
)
from ....recorder_database.database import async_statistics_problems, problem_words
from ....recorder_database.questions import RecorderDidNotAnswer, recorder_can_answer
from ....recorder_database.statistics_fixing import CLEARABLE, UNITS_CHANGED

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


def _fix_with(kind: str) -> str | None:
    """Return which of Spook's tools fixes this kind of problem, if one does.

    The words of Home Assistant send a person to the Statistics page. An
    agent can do the same fix from here, and has to be told with what.
    """
    if kind == UNITS_CHANGED:
        return (
            "Fix with spook__change_statistics_unit, one statistic_id at a "
            "time, or start over with spook__clear_statistics and the "
            "statistic_ids."
        )
    if kind == "no_state":
        return (
            "Fix with spook__clear_statistics, with the statistic_ids of those "
            "not known_to_home_assistant."
        )
    if kind in CLEARABLE:
        return "Fix with spook__clear_statistics, with the statistic_ids."
    return None


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Tell which long-term statistics are broken, and how to fix them."""

    domain = DOMAIN
    name = "spook__statistics_problems"
    group = ToolGroup.TROUBLESHOOTING
    icon = "spook:chart-line-alert"
    title = "Statistics problems"
    description = (
        "Broken long-term statistics, the ones the energy dashboard and "
        "statistics graphs draw, found by the same check as Home "
        "Assistant's Statistics page: a unit that changed, a state class "
        "that is gone, an entity that is not recorded, or statistics with no "
        "entity. "
        "Use it when the energy dashboard or a history graph shows wrong, "
        "missing or jumping values, a repair names statistics, or the "
        "Statistics page under Settings, Tools lists issues. "
        "Grouped by kind, each with what the problem is and the fix "
        "in Home Assistant's own words, and where to do it. A statistic "
        "without a state that is 'known_to_home_assistant' belongs to a "
        "disabled entity, one not set up yet, or an integration that imports "
        "it: never suggest deleting those."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "kind",
                description=(
                    "Only this kind, like 'units_changed' or 'no_state'. "
                    "Leave it out for all of them."
                ),
            ): str,
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of statistics per kind "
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
        """Run Home Assistant's check, and group what it found."""
        if not recorder_can_answer(hass):
            return error(
                "Spook could not look: the recorder is not ready, or is "
                "migrating its database. Ask again in a while."
            )

        try:
            problems = await async_statistics_problems(hass)
        except RecorderDidNotAnswer as reason:
            return error(f"Spook could not look: {reason}.")
        except SQLAlchemyError as failure:
            return error(
                "Spook could not look: the database refused the question "
                f"({type(failure).__name__})."
            )

        if (kind := args.get("kind")) is not None:
            problems = {kind: problems[kind]} if kind in problems else {}

        if not problems:
            return ToolResult(
                data={
                    "total": 0,
                    "kinds": {},
                    "hint": (
                        f"No statistics have the problem {kind!r}. Leave the "
                        "kind out to see them all."
                        if kind is not None
                        else "Home Assistant finds no problems with the "
                        "long-term statistics of this house."
                    ),
                }
            )

        limit = args["limit"]
        kinds: dict[str, Any] = {}
        for name, rows in sorted(problems.items()):
            group = {**problem_words(name), "total": len(rows), "items": rows[:limit]}

            steps = []
            if (fix_with := _fix_with(name)) is not None:
                steps.append(fix_with)
            if len(rows) > limit:
                steps.append(
                    f"{len(rows) - limit} more. Ask again with kind '{name}' "
                    f"and a higher limit (max {MAX_LIMIT})."
                )
            if steps:
                group["next"] = " ".join(steps)
            kinds[name] = group

        return ToolResult(
            data={"total": sum(len(rows) for rows in problems.values()), "kinds": kinds}
        )
