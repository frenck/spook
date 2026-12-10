"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.lovelace import DOMAIN
from homeassistant.helpers.llm import ToolResult

from ....dashboards.resource_usage import (
    CUSTOM_PREFIX,
    async_custom_types_in_use,
    file_name_of,
    named_alike,
)
from ....dashboards.resources import find_duplicates, is_yaml_managed
from ....llm_tools.base import (
    DEFAULT_LIMIT,
    MAX_LIMIT,
    READ_ONLY,
    AbstractSpookTool,
    ToolGroup,
    error,
)
from ....usage.finding import dashboards_not_read

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType


def _rows(
    items: list[dict[str, Any]], in_use: dict[str, set[str]]
) -> tuple[list[JsonObjectType], list[str]]:
    """Return a row per resource, and the custom types no file is named like."""
    loaded_twice = {url for urls in find_duplicates(items).values() for url in urls}
    matched: set[str] = set()
    rows: list[JsonObjectType] = []

    for item in items:
        file_name = file_name_of(item["url"])
        cards = sorted(
            custom_type for custom_type in in_use if named_alike(file_name, custom_type)
        )
        matched.update(cards)

        row: JsonObjectType = {"url": item["url"], "type": item.get("type")}
        if item["url"] in loaded_twice:
            row["loaded_twice"] = True
        if cards:
            row["cards_named_like_it"] = cards
            row["used_by"] = sorted(set().union(*(in_use[card] for card in cards)))
        rows.append(row)

    return rows, sorted(set(in_use) - matched)


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """List the dashboard resources, and the dashboards using them."""

    domain = DOMAIN
    name = "spook__list_resources"
    group = ToolGroup.DASHBOARDS
    icon = "mdi:file-code-outline"
    title = "List dashboard resources"
    description = (
        "List the dashboard resources: the files a dashboard loads for custom "
        "cards and styles, from the Marketplace, HACS or /local. Use it when "
        "someone asks which custom cards, JavaScript modules or CSS styles "
        "their dashboards load, where a custom card is used, or why one loads "
        "twice. Each with its URL and type, whether it is loaded twice, the "
        "custom cards named like its file and the dashboards using those. "
        "Matching a card to a file by its name is a guess, said as one. Custom "
        "cards the dashboards use that no file is named like come apart: they "
        "can come from an integration, or from nowhere. "
        "spook__dashboard_problems has what Spook's repairs found."
    )
    prompt_hint = (
        "Use spook__list_resources for the custom cards a house loads and "
        "where they are used."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of resources to return "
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
        """Read the resources, then which dashboards use what they load."""
        if (lovelace := hass.data.get(DOMAIN)) is None or (
            resources := getattr(lovelace, "resources", None)
        ) is None:
            return error("The dashboard resources of Home Assistant are not loaded.")

        # Stored resources load the first time somebody asks for them,
        # normally the dashboard. Read straight, they could be none yet.
        await resources.async_get_info()
        items = [item for item in resources.async_items() or [] if item.get("url")]
        unreadable: set[str] = set()
        in_use = await async_custom_types_in_use(hass, unreadable=unreadable)

        rows, unmatched = _rows(items, in_use)

        data: dict[str, Any] = {
            "mode": "yaml" if is_yaml_managed(resources) else "storage",
            "total": len(rows),
            "resources": rows[: args["limit"]],
        }
        # A dashboard that would not load uses cards nobody knows of: said,
        # so the person does not take the list for all of it.
        if not_read := dashboards_not_read(unreadable):
            data["not_looked_at"] = list(not_read)
        if unmatched:
            data["custom_types_without_a_file_named_like_them"] = [
                {"type": f"{CUSTOM_PREFIX}{name}", "used_by": sorted(in_use[name])}
                for name in unmatched
            ]

        if not rows:
            data["hint"] = (
                "This house loads no dashboard resources: its dashboards use "
                "only the cards Home Assistant has, or cards an integration "
                "loads itself."
            )
        elif len(rows) > args["limit"]:
            data["next"] = (
                f"{len(rows) - args['limit']} more. Ask again with a higher "
                f"limit (max {MAX_LIMIT})."
            )
        else:
            data["next"] = (
                "Which card a file holds is guessed from its name. "
                "spook__dashboard_problems has files that are missing."
            )
        return ToolResult(data=data)
