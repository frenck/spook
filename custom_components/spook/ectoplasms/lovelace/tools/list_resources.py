"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.components.lovelace import DOMAIN
from homeassistant.helpers.llm import ToolResult

from ....dashboard_extraction import views_and_strategy
from ....dashboard_resources import find_duplicates, is_yaml_managed
from ....dashboard_tools import dashboards
from ....llm_tools import DEFAULT_LIMIT, MAX_LIMIT, READ_ONLY, AbstractSpookTool, error
from ..dashboards import async_dashboard_configs

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

_CUSTOM_PREFIX: Final = "custom:"

# What a file of a custom card ends in, besides its name.
_FILE_ENDINGS: Final = (".js", ".mjs", ".css")


def _collect_custom_types(node: Any, found: set[str]) -> None:
    """Collect the custom cards, rows, badges and strategies a node uses."""
    if isinstance(node, list):
        for item in node:
            _collect_custom_types(item, found)
        return
    if not isinstance(node, dict):
        return

    if isinstance(kind := node.get("type"), str) and kind.startswith(_CUSTOM_PREFIX):
        found.add(kind.removeprefix(_CUSTOM_PREFIX))
    for value in node.values():
        _collect_custom_types(value, found)


def _file_name(url: str) -> str:
    """Return the name of the file a resource loads, without its ending."""
    name = url.partition("?")[0].rstrip("/").rpartition("/")[2].lower()
    for ending in _FILE_ENDINGS:
        name = name.removesuffix(ending)
    return name


def _named_alike(file_name: str, custom_type: str) -> bool:
    """Return whether a file and a custom type carry the same name.

    Like `button-card.js` for `custom:button-card`, `mushroom.js` for
    `custom:mushroom-light-card`, or `mini-graph-card-bundle.js` for
    `custom:mini-graph-card`.
    """
    return (
        file_name == custom_type
        or custom_type.startswith(f"{file_name}-")
        or file_name.startswith(f"{custom_type}-")
    )


async def _async_custom_types_in_use(hass: HomeAssistant) -> dict[str, set[str]]:
    """Return every custom type the dashboards use, and the dashboards using it.

    Read from what the dashboards show, like the repairs read them: the
    views and the strategy, not the templates kept at the root for a card
    to fill in.
    """
    in_use: dict[str, set[str]] = {}
    async for _dashboard, url_path, config in async_dashboard_configs(
        dashboards(hass) or {}
    ):
        found: set[str] = set()
        _collect_custom_types(views_and_strategy(config), found)
        for custom_type in found:
            in_use.setdefault(custom_type, set()).add(url_path)
    return in_use


def _rows(
    items: list[dict[str, Any]], in_use: dict[str, set[str]]
) -> tuple[list[JsonObjectType], list[str]]:
    """Return a row per resource, and the custom types no file is named like."""
    loaded_twice = {url for urls in find_duplicates(items).values() for url in urls}
    matched: set[str] = set()
    rows: list[JsonObjectType] = []

    for item in items:
        file_name = _file_name(item["url"])
        cards = sorted(
            custom_type
            for custom_type in in_use
            if _named_alike(file_name, custom_type)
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
    title = "List dashboard resources"
    description = (
        "List the dashboard resources: the files a dashboard loads for "
        "custom cards and styles, from the Marketplace, HACS or "
        "/local. Each with its URL and type, whether it is loaded twice, "
        "the custom cards named like its file and the dashboards using "
        "those. Matching a card to a file by its name is a guess, said as "
        "one. Custom cards the dashboards use that no file is named like "
        "come apart: they can come from an integration, or from nowhere. "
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
        in_use = await _async_custom_types_in_use(hass)

        rows, unmatched = _rows(items, in_use)

        data: dict[str, Any] = {
            "mode": "yaml" if is_yaml_managed(resources) else "storage",
            "total": len(rows),
            "resources": rows[: args["limit"]],
        }
        if unmatched:
            data["custom_types_without_a_file_named_like_them"] = [
                {"type": f"{_CUSTOM_PREFIX}{name}", "used_by": sorted(in_use[name])}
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
