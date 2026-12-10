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
from ....xray.model import (
    KIND_HUB,
    KIND_SERVICE,
    STATE_DEVICE_UNAVAILABLE,
    async_get_xray,
    async_overview,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

_NEXT = (
    "Use spook__list_devices_and_entities with an area to see what is in it, "
    "and spook__search to find one thing by name. For what is wrong in an "
    "area with unavailable devices, since when and why, use "
    "spook__xray_problems with that area."
)


def _area_row(
    area: dict[str, Any], devices: dict[str, dict[str, Any]]
) -> JsonObjectType:
    """Return an area the way a model reads it: how full, and what is wrong.

    A plug the router sees too is two devices, and one thing.
    """
    row: JsonObjectType = {
        "id": area["id"],
        "name": area["name"],
        "outside": area["outside"],
        "outside_from": area["outside_from"],
        "devices": len(area["devices"]),
        "things": len(
            {
                devices[device_id]["twin_of"] or device_id
                for device_id in area["devices"]
            }
        ),
    }
    if unavailable := [
        devices[device_id]["name"]
        for device_id in area["devices"]
        # A service is drawn nowhere, so it is not one to go and look at.
        if devices[device_id]["state"] == STATE_DEVICE_UNAVAILABLE
        and devices[device_id]["kind"] != KIND_SERVICE
    ]:
        row["unavailable"] = unavailable
    return row


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Show how the home hangs together, the way X-ray in Spook's panel does."""

    domain = DOMAIN
    name = "spook__xray_overview"
    group = ToolGroup.XRAY
    icon = "spook:xray"
    title = "X-ray of the home"
    description = (
        "Show how the devices of the home hang together, and what of it is "
        "unreachable. Use it when someone asks which devices are unavailable "
        "or offline in which room, what hangs on the Zigbee stick or another "
        "hub, which rooms have the most devices, or what is not in a room "
        "yet, before looking at one area or device. It gives the floors, the "
        "areas on each with how many devices they hold and which of those "
        "are unavailable, the hubs other devices connect through (like a "
        "Zigbee coordinator or a bridge) with how many do, and the devices "
        "in no area yet. Each floor and area says whether it is outside, "
        "like a garden, porch or shed; an area's outside_from says if it "
        "was marked itself (area) or is outside by its floor (floor). Devices that are one physical thing seen by several "
        "integrations, like a plug that the router also sees, count once in "
        "`things`, and as many times as they are seen in `devices`. For what "
        "a house has in all, its integrations and how many automations, "
        "dashboards and people, start with spook__manifest."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of devices to name in no area, and of "
                    f"hubs (default: {DEFAULT_LIMIT}, max: {MAX_LIMIT})."
                ),
                default=DEFAULT_LIMIT,
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=1, max=MAX_LIMIT)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Read the home in X-ray, and say it the short way."""
        limit: int = args["limit"]
        model = await async_get_xray(hass).async_index()
        overview = async_overview(hass, model)
        devices = {row["id"]: row for row in overview["devices"]}
        areas = {area["id"]: area for area in overview["areas"]}

        floors = [
            {
                "id": floor["id"],
                "name": floor["name"],
                "level": floor["level"],
                "outside": floor["outside"],
                "areas": [
                    _area_row(areas[area_id], devices) for area_id in floor["areas"]
                ],
            }
            for floor in overview["floors"]
        ]
        without_floor = [
            _area_row(area, devices)
            for area in overview["areas"]
            if area["floor"] is None
        ]

        hubs = sorted(
            (row for row in devices.values() if row["kind"] == KIND_HUB),
            key=lambda row: -len(model.devices[row["id"]].behind),
        )
        same_things = {
            frozenset((row["id"], *row["same_as"]))
            for row in devices.values()
            if row["same_as"]
        }

        data: JsonObjectType = {
            "floors": floors,
            "areas_without_floor": without_floor,
            "hubs": {
                "total": len(hubs),
                "items": [
                    {
                        "id": row["id"],
                        "name": row["name"],
                        "integration": row["integration"],
                        "integration_name": row["integration_name"],
                        "area": model.devices[row["id"]].area_id,
                        "connected": len(model.devices[row["id"]].behind),
                    }
                    for row in hubs[:limit]
                ],
            },
            "no_area": {
                "total": len(overview["no_room"]),
                "items": [
                    {
                        "id": device_id,
                        "name": devices[device_id]["name"],
                        "integration": devices[device_id]["integration"],
                        "integration_name": devices[device_id]["integration_name"],
                    }
                    for device_id in overview["no_room"][:limit]
                ],
            },
            "counts": {
                **overview["counts"],
                "things_seen_by_several_integrations": len(same_things),
            },
            "hint": _NEXT,
        }
        return ToolResult(data=data)
