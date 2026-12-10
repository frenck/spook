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
    error,
)
from ....xray.model import async_get_xray, neighbours
from ....xray.tools import THING_DESCRIPTION, async_find_device, device_row

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext

_NEXT = (
    "Use spook__xray_path for the whole way up to the hub, and "
    "spook__xray_between for how two devices hang together."
)


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Show what one device is directly connected to, the way X-ray does."""

    domain = DOMAIN
    name = "spook__xray_neighbours"
    group = ToolGroup.XRAY
    icon = "spook:mesh-node-multiple"
    title = "What a device is connected to"
    description = (
        "Show the devices one device is directly connected to, and how. "
        "Use it when someone asks what a device is connected to or paired "
        "with, what hangs on a bridge, hub or coordinator, or what a plug is "
        "part of. "
        "Each link has a kind and a direction: `from` connects `through` "
        "`to` (like a Zigbee sensor through its coordinator, or a device "
        "through a bridge), `from` is `part_of` `to` (like a channel of a "
        "relay), or `from` is the `same_thing` as `to` (the same physical "
        "device seen by another integration, like a plug the router also "
        "sees). What it connects through comes first, then what connects "
        "through it, its parts, and its twins. A `through` link is the hub "
        "Home Assistant registers the device behind; the hops in between "
        "are not known, so it is no route: `spook__xray_path` has the route "
        "as the device's network knows it."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Required("thing", description=THING_DESCRIPTION): probatio.All(
                str, probatio.Length(min=1)
            ),
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of connected devices to name "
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
        """Find the device, and name what is right next to it."""
        limit: int = args["limit"]
        model = await async_get_xray(hass).async_index()
        if isinstance(found := async_find_device(hass, model, args["thing"]), str):
            return error(found)

        every_link = neighbours(model, found.device_id)
        links = every_link[:limit]
        named = {
            other
            for link in links
            for other in (link["from"], link["to"])
            if other != found.device_id
        }
        return ToolResult(
            data={
                "thing": found.thing,
                "total": len(every_link),
                "links": links,
                "devices": {other: device_row(model, other) for other in sorted(named)},
                "hint": _NEXT,
            }
        )
