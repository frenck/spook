"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.helpers.llm import ToolResult

from ....llm_tools.base import READ_ONLY, AbstractSpookTool, ToolGroup, error
from ....xray.links import async_get_links
from ....xray.links.link import route_known, route_of
from ....xray.model import async_get_xray, chain_of, one_thing, way_home
from ....xray.tools import (
    KNOWN_DESCRIPTION,
    MEASURED_DESCRIPTION,
    NETWORKS_DESCRIPTION,
    NODE_DESCRIPTION,
    THING_DESCRIPTION,
    async_find_device,
    device_row,
    link_row,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext

    from ....xray.links.link import Link


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Show the way home of one device: the chain up to its hub."""

    domain = DOMAIN
    name = "spook__xray_path"
    group = ToolGroup.XRAY
    icon = "mdi:map-marker-path"
    title = "The way home of a device"
    description = (
        "Show how one device reaches the rest of the home: the chain up "
        "from the device to the hub it all ends at, the way Home "
        "Assistant's registry has it. Use it when someone asks how a device "
        "reaches Home Assistant, which coordinator, bridge or router it is "
        "on, which access point, mesh repeater or switch port it is on, "
        "whether it is on "
        "Wi-Fi or a cable, or what its Zigbee, Z-Wave or Thread route "
        "through the mesh is. "
        "From a part to the device it is part "
        "of, from a device to what it connects through, like a Zigbee "
        "sensor to its coordinator. `chain` lists the devices in order, "
        "starting with this one, and `links` the link between each two: "
        "`from` connects `through`, is `part_of`, or is the `same_thing` as "
        "`to`. A `through` link is the hub Home Assistant registers the "
        "device behind; the hops in between are not known. "
        "A device that connects through nothing itself goes on "
        "through its twin, the same physical device seen by another "
        "integration, and so does a hub: a light goes through its bridge, "
        "then through the router's view of that bridge to the access "
        "point. A `same_thing` link is where the chain changes network: "
        "what comes before it is the hub the device talks to. A chain of "
        "one device connects through nothing. The chain is not the way "
        "over the air: `route` is, hop by hop, as the device's network "
        "knows it, like a Zigbee sensor to a router plug to the "
        "coordinator, each hop with its `strength`. `route_known` says "
        "whether that route reaches Home Assistant. A route over Wi-Fi or "
        "a cable ends at the router, like its gateway, never at Home "
        "Assistant: there `route_known` is false and that is how such a "
        "network is, not a problem. An empty route means "
        "no network Spook reads knows it, not that there is none: like a "
        "device of a Zigbee2MQTT nobody asked for its routes, a Z-Wave device whose last message did not "
        "get there, or a network Spook could not read right now. "
        "`spook__xray_weak_links` lists the hop where that Z-Wave message "
        "broke, when Z-Wave says, if it is among the weakest it returns. "
        f"{NETWORKS_DESCRIPTION} {KNOWN_DESCRIPTION} {MEASURED_DESCRIPTION} "
        f"{NODE_DESCRIPTION}"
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
        route: list[Link] = []
        if (readers := async_get_links(hass)) is not None:
            found_links = await readers.async_read()
            route = route_of(found_links.links, one_thing(model, found.device_id))

        return ToolResult(
            data={
                "thing": found.thing,
                "chain": [
                    device_row(model, device_id)
                    for device_id in chain_of(found.device_id, links)
                ],
                "links": links,
                "route": [link_row(model, link) for link in route],
                "route_known": route_known(route),
            }
        )
