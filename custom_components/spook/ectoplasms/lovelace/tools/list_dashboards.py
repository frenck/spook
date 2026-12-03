"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.lovelace import DOMAIN
from homeassistant.helpers.llm import ToolResult

from ....dashboard_tools import (
    STORAGE,
    card_count,
    dashboards,
    mode_of,
    title_of,
    view_type,
    views_of,
    yaml_file_of,
)
from ....llm_tools import DEFAULT_LIMIT, MAX_LIMIT, READ_ONLY, AbstractSpookTool, error
from ..dashboards import async_dashboard_configs

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

    from ..dashboards import Dashboard


def _row(
    hass: HomeAssistant,
    dashboard: Dashboard,
    url_path: str,
    config: dict[str, Any] | None,
    *,
    unreadable: bool,
) -> JsonObjectType:
    """Return one dashboard, and its views in a line each."""
    mode = mode_of(dashboard)
    row: JsonObjectType = {
        "url_path": url_path,
        "title": title_of(dashboard, config),
        "mode": mode,
    }
    if mode != STORAGE:
        row["file"] = yaml_file_of(hass, dashboard)

    if unreadable:
        row["error"] = "Could not be read, so its views are unknown."
        return row
    if config is None:
        row["note"] = (
            "No configuration of its own: Home Assistant makes it up each "
            "time it opens."
        )
        return row

    if isinstance(strategy := config.get("strategy"), dict):
        row["strategy"] = strategy.get("type")
        row["note"] = "Drawn by a strategy, which makes its views as it opens."
        return row

    row["views"] = [
        {
            "index": index,
            "path": view.get("path"),
            "title": view.get("title"),
            "type": view_type(view),
            "cards": card_count(view),
        }
        for index, view in enumerate(views_of(config))
        if isinstance(view, dict)
    ]
    return row


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """List the dashboards of this house, and their views."""

    domain = DOMAIN
    name = "spook__list_dashboards"
    title = "List dashboards"
    description = (
        "List the dashboards in this house with their views. One row per "
        "dashboard: its URL path, title and mode, 'storage' for one made "
        "and edited in the UI, or 'yaml' for one read from a YAML file, "
        "which only that file changes. Each view with its position, path, "
        "title, type and how many cards it shows. A dashboard drawn by a "
        "strategy, or one Home Assistant makes up itself, has no views of "
        "its own. Look inside a view with spook__get_dashboard."
    )
    prompt_hint = "Use spook__list_dashboards to find a dashboard and its views."
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of dashboards to return "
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
        """Read every dashboard the way the repairs do, and list it."""
        if (found := dashboards(hass)) is None:
            return error("The dashboards of Home Assistant are not loaded.")

        unreadable: set[str] = set()
        rows = [
            _row(
                hass,
                dashboard,
                url_path,
                config,
                unreadable=url_path in unreadable,
            )
            async for dashboard, url_path, config in async_dashboard_configs(
                found, unreadable=unreadable
            )
        ]

        if not rows:
            return ToolResult(
                data={
                    "total": 0,
                    "dashboards": [],
                    "hint": "This house has no dashboards at all, not even "
                    "the Overview.",
                }
            )

        rows.sort(key=lambda row: str(row["url_path"]))
        data: dict[str, Any] = {
            "total": len(rows),
            "dashboards": rows[: args["limit"]],
            "next": (
                "spook__get_dashboard with a dashboard and a view shows its cards."
            ),
        }
        if len(rows) > args["limit"]:
            data["next"] = (
                f"{len(rows) - args['limit']} more. Ask again with a higher "
                f"limit (max {MAX_LIMIT})."
            )
        return ToolResult(data=data)
