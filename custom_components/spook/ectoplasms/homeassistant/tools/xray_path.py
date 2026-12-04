"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.helpers.llm import ToolResult

from ....llm_tools import READ_ONLY, AbstractSpookTool, error
from ....xray import async_get_xray, chain_of, way_home
from ....xray_tools import THING_DESCRIPTION, async_find_device, device_row

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Show the way home of one device: the chain up to its hub."""

    domain = DOMAIN
    name = "spook__xray_path"
    title = "The way home of a device"
    description = (
        "Show how one device reaches the rest of the home: the chain up "
        "from the device to the hub it all ends at. From a part to the "
        "device it is part of, from a device to what it connects through, "
        "like a Zigbee sensor to a router to the coordinator. `chain` lists "
        "the devices in order, starting with this one, and `links` the link "
        "between each two: `from` connects `through`, is `part_of`, or is "
        "the `same_thing` as `to`. A device that connects through nothing "
        "itself goes on through its twin, the same physical device seen by "
        "another integration, and so does a hub: a light goes through its "
        "bridge, then through the router's view of that bridge to the "
        "access point. A `same_thing` link is where the chain changes "
        "network: what comes before it is the hub the device talks to. "
        "Use it to answer questions like 'how does "
        "this sensor reach Home Assistant' or 'which coordinator is this "
        "on'. A chain of one device connects through nothing."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Required("thing", description=THING_DESCRIPTION): probatio.All(
                str, probatio.Length(min=1)
            ),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Find the device, and walk up from it."""
        model = await async_get_xray(hass).async_index()
        if isinstance(found := async_find_device(hass, model, args["thing"]), str):
            return error(found)

        links = way_home(model, found.device_id)
        return ToolResult(
            data={
                "thing": found.thing,
                "chain": [
                    device_row(model, device_id)
                    for device_id in chain_of(found.device_id, links)
                ],
                "links": links,
            }
        )
