"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio
from sqlalchemy.exc import SQLAlchemyError

from homeassistant.components.recorder import DOMAIN
from homeassistant.helpers.llm import ToolResult

from ....llm_tools.base import MAX_LIMIT, READ_ONLY, AbstractSpookTool, ToolGroup, error
from ....recorder_database.database import async_database_usage, biggest, per_domain
from ....recorder_database.questions import RecorderDidNotAnswer, recorder_can_answer

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext

# The few that matter are at the top. Twenty is enough to see the pattern.
_DEFAULT_LIMIT = 20


def _rows(
    rows: list[tuple[str | None, int, int | None]], key: str, count: str, limit: int
) -> list[dict[str, Any]]:
    """Return the biggest rows, without bytes when nobody knows them."""
    return [
        {key: name, count: rows_counted} | ({} if size is None else {"bytes": size})
        for name, rows_counted, size in biggest(rows)[:limit]
    ]


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Tell what fills the recorder's database."""

    domain = DOMAIN
    name = "spook__database_usage"
    group = ToolGroup.TROUBLESHOOTING
    icon = "mdi:database-outline"
    title = "Database usage"
    description = (
        "What fills the recorder's database: its size, the biggest tables, "
        "and the entities and long-term statistics that take the most, with "
        "totals per domain. "
        "Use it when someone asks why the database (home-assistant_v2.db) "
        "is so big, what takes the disk space, or how to make the recorder "
        "or history smaller. "
        "Biggest first, by bytes when Home Assistant "
        "reports them, by rows when it does not. An entity with many states "
        "is one that changes often: excluding it from the recorder, or "
        "fewer updates from its integration, makes the database smaller."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of entities, statistics and domains to "
                    f"return (default: {_DEFAULT_LIMIT}, max: {MAX_LIMIT})."
                ),
                default=_DEFAULT_LIMIT,
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=1, max=MAX_LIMIT)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Ask the recorder, and put the biggest first."""
        if not recorder_can_answer(hass):
            return error(
                "Spook could not look: the recorder is not ready, or is "
                "migrating its database. Ask again in a while."
            )

        try:
            usage = await async_database_usage(hass)
        except RecorderDidNotAnswer as reason:
            return error(f"Spook could not look: {reason}.")
        except SQLAlchemyError as failure:
            return error(
                "Spook could not look: the database refused the question "
                f"({type(failure).__name__})."
            )

        limit = args["limit"]
        domains = per_domain(usage.entities)
        data: dict[str, Any] = {
            "database": usage.database,
            "tables": (
                None
                if usage.tables is None
                else sorted(usage.tables, key=lambda table: -table["bytes"])
            ),
            "domains": [
                {key: value for key, value in row.items() if value is not None}
                for row in domains[:limit]
            ],
            "entities": _rows(usage.entities, "entity_id", "states", limit),
            "statistics": _rows(usage.statistics, "statistic_id", "rows", limit),
        }

        if not usage.entities and not usage.statistics:
            data["hint"] = "The recorder has not written any states or statistics yet."

        if usage.counted_by == "spook":
            data["note"] = (
                "This Home Assistant has no database report of its own (it "
                "came with 2026.12), so Spook counted the rows. There are "
                "no sizes per table or entity, and the database size only "
                "on SQLite."
            )

        if max(len(domains), len(usage.entities), len(usage.statistics)) > limit:
            data["next"] = (
                f"{len(usage.entities)} entities, {len(usage.statistics)} "
                f"statistics and {len(domains)} domains in all. Ask again "
                f"with a higher limit (max {MAX_LIMIT}) for more."
            )

        return ToolResult(data=data)
