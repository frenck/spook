"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.helpers.llm import ToolResult

from ....llm_tools.base import READ_ONLY, AbstractSpookTool, ToolGroup, error
from ....xray.model import async_get_xray, between, chain_of
from ....xray.tools import THING_DESCRIPTION, async_find_device, device_row

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Show how two devices hang together: the shortest chain between them."""

    domain = DOMAIN
    name = "spook__xray_between"
    group = ToolGroup.XRAY
    icon = "mdi:transit-connection-variant"
    title = "How two devices hang together"
    description = (
        "Show how two devices hang together: the shortest chain of links "
        "from one to the other. Use it when someone asks how two devices are "
        "connected or related, like 'do these two sensors share a "
        "coordinator' or 'what does this plug have to do with that router'. "
        "`chain` lists the devices in order, from "
        "the first to the second, and `links` the link between each two: "
        "`from` connects `through`, is `part_of`, or is the `same_thing` as "
        "`to`. The same physical device seen by two integrations counts as "
        "linked. When they do not hang together at all, `connected` is "
        "false and there is no chain."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Required("from", description=THING_DESCRIPTION): probatio.All(
                str, probatio.Length(min=1)
            ),
            probatio.Required(
                "to", description="The other device, the same way."
            ): probatio.All(str, probatio.Length(min=1)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Find both devices, and the shortest chain between them."""
        model = await async_get_xray(hass).async_index()
        if isinstance(start := async_find_device(hass, model, args["from"]), str):
            return error(start)
        if isinstance(end := async_find_device(hass, model, args["to"]), str):
            return error(end)

        links = between(model, start.device_id, end.device_id)
        if links is None:
            return ToolResult(
                data={"from": start.thing, "to": end.thing, "connected": False}
            )

        return ToolResult(
            data={
                "from": start.thing,
                "to": end.thing,
                "connected": True,
                "chain": [
                    device_row(model, device_id)
                    for device_id in chain_of(start.device_id, links)
                ],
                "links": links,
            }
        )
