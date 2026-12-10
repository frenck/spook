"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.helpers.llm import ToolResult

from ....house.tools import async_counts, async_floors_and_areas, async_integrations
from ....llm_tools.base import MAX_LIMIT, READ_ONLY, AbstractSpookTool, ToolGroup

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext

# A house has more integrations than most lists have rows, and the map is
# only a map when it is whole. Still capped, for the house with hundreds.
_DEFAULT_LIMIT = 100


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Map the house: floors, areas, integrations and how many of everything."""

    domain = DOMAIN
    name = "spook__manifest"
    group = ToolGroup.HOME_AT_A_GLANCE
    icon = "mdi:file-document-outline"
    title = "Map of the house"
    description = (
        "The starting point for a house: what it has, on one page. Its floors "
        "with the areas on each (and how many devices each area has, and "
        "whether a floor or area is outside, like a garden, porch or shed; "
        "every floor is listed, one cut by the limit says how many areas it "
        "left out), the integrations set up in the UI with their number of config "
        "entries, and how many entities, devices, automations, scripts, "
        "scenes, helpers, dashboards and people there are. Use it when "
        "someone asks what is in their house, how it is set up, which rooms, "
        "floors or integrations it has, or for an overview or inventory; "
        "call it first, to know what a house has and what things are "
        "called. For what is unreachable, the hubs devices connect through "
        "and the devices in no room yet, use spook__xray_overview. For what "
        "is broken right now, use spook__health. For Spook's repair issues, "
        "use spook__overview."
    )
    prompt_hint = "Use spook__manifest for the layout of a house you do not know yet."
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of areas, and of integrations, to return "
                    f"(default: {_DEFAULT_LIMIT}, max: {MAX_LIMIT})."
                ),
                default=_DEFAULT_LIMIT,
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=1, max=MAX_LIMIT)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Put the map together."""
        limit = args["limit"]
        layout = async_floors_and_areas(hass, limit)
        integrations = async_integrations(hass)

        data: dict[str, Any] = {
            "location_name": hass.config.location_name,
            "counts": {
                "floors": layout.floor_count,
                "areas": layout.area_count,
                "integrations": len(integrations),
                **await async_counts(hass),
            },
            "floors": layout.floors,
            "integrations": integrations[:limit],
        }

        if not layout.area_count:
            data["areas_note"] = (
                "This house has no areas, so no device or entity is placed anywhere."
            )

        more = []
        if layout.areas_left_out:
            more.append(f"{layout.areas_left_out} more areas")
        if len(integrations) > limit:
            data["integrations_left_out"] = len(integrations) - limit
            more.append(f"{len(integrations) - limit} more integrations")
        if more:
            data["next"] = (
                f"{' and '.join(more)}. Ask again with a higher limit (max {MAX_LIMIT})"
            )
            # A floor is there with what was left of it, and its own areas
            # are one call away, without the floors before it taking room.
            if any(
                floor.get("areas_left_out") and floor["floor_id"] is not None
                for floor in layout.floors
            ):
                data["next"] += (
                    ", or use spook__describe with the floor_id of a floor "
                    "with areas_left_out for the areas of that floor"
                )
            data["next"] += "."

        return ToolResult(data=data)
