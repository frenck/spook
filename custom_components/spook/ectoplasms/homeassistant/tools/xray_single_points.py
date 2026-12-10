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
from ....xray.model import async_get_xray
from ....xray.tools import device_row, not_read_says
from ....xray.usage import async_get_xray_usage, async_not_read, async_single_points

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext

_NEXT = (
    "Use spook__xray_impact on one of these for the places that break, and "
    "spook__xray_neighbours for what hangs on it."
)


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Show the hubs the most of the home depends on."""

    domain = DOMAIN
    name = "spook__xray_single_points"
    group = ToolGroup.XRAY
    icon = "mdi:hub-outline"
    title = "What the home depends on most"
    description = (
        "Show the devices the most depends on. Use it when someone asks "
        "about a single point of failure, which hub, coordinator or bridge "
        "matters most, or which hub should have a spare; for what goes down "
        "when one given hub dies, use spook__xray_impact. Those are hubs "
        "like a Zigbee "
        "coordinator, a bridge or an access point, with how many devices "
        "go for certain with each (`behind`: what connects through it in "
        "its own network, parts and twins included, by the hub Home "
        "Assistant registers each device behind, not by a route) and how many "
        "automations, scripts, scenes, groups, helpers and dashboards name "
        "one of those (`places`, by kind). What connects through another "
        "network, like the lights behind a bridge that is a Wi-Fi client of "
        "an access point, may find another way: it is counted apart, in "
        "`another_network` and `places_another_network`, never added in. "
        "Most places first: a hub with many devices nothing uses matters "
        "less than one with a few that every morning routine needs. Places "
        "that only reach those devices through an area, floor or label are "
        "counted apart, in `places_reached`: only what their steps can touch "
        "there counts, so a moisture trigger on a room of lamps reaches none "
        "of them. A count is what X-ray found by what it can read, "
        "never all there is: `not_read` says what it could not read, a "
        "template X-ray cannot follow all of counts only what it names for "
        "certain, and what lives outside what X-ray reads, like Node-RED, "
        "is not in it. So a hub with no places is none found, not unused."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of hubs to name "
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
        """Rank the hubs."""
        limit: int = args["limit"]
        # The usages first: the model read after them is the one of now, and
        # nothing else is awaited before the answer.
        usages = await async_get_xray_usage(hass).async_usages()
        model = await async_get_xray(hass).async_index()

        hubs = async_single_points(hass, model, usages)
        return ToolResult(
            data={
                "total": len(hubs),
                "hubs": [
                    {
                        **device_row(model, hub["device_id"]),
                        "behind": hub["behind"],
                        "places": hub["places"],
                        "by_kind": hub["by_kind"],
                        "another_network": hub["another_network"],
                        "places_another_network": hub["places_another_network"],
                        "places_reached": hub["places_reached"],
                    }
                    for hub in hubs[:limit]
                ],
                "not_read": not_read_says(async_not_read(hass, usages).as_dict()),
                "hint": _NEXT,
            }
        )
