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
from ....xray.model import async_get_xray
from ....xray.tools import device_row, not_read_says, unsure_says
from ....xray.usage import (
    async_find_place,
    async_get_xray_usage,
    async_not_read,
    async_reach,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext

    from ....xray.model import Model

_NEXT = (
    "Use spook__xray_impact for who else uses one of these devices, and "
    "spook__xray_path for how a device reaches its hub."
)


def _how(way_in: str) -> str:
    """Return how a device is reached, the way a model reads it."""
    if way_in == "device":
        return "names the device"
    if way_in == "entity":
        return "names one of its entities"
    kind, _, way_id = way_in.partition(":")
    return f"through {kind} {way_id}"


def _entity_row(model: Model, row: dict[str, Any]) -> dict[str, Any]:
    """Return an entity it touches, with the room it is in by name.

    Without its icon: that is for the panel to draw, an agent draws nothing.
    """
    area = model.areas.get(row["area"]) if row["area"] else None
    return {
        **{key: value for key, value in row.items() if key != "icon"},
        "area": area.name if area is not None else None,
    }


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Show every device, entity and room one automation or script touches."""

    domain = DOMAIN
    name = "spook__automation_reach"
    group = ToolGroup.XRAY
    icon = "spook:automation-action"
    title = "What an automation touches"
    description = (
        "Show everything one automation or script touches. Use it when "
        "someone asks what an automation or script controls, affects or "
        "depends on, or what stops it working when a bridge, hub or "
        "coordinator goes down. For what uses a device or entity, the other "
        "way round, use spook__xray_impact instead. It lists the entities it "
        "names, the devices those belong to or that it names itself, the "
        "areas, floors and labels it targets with the devices those reach, "
        "and the hubs all of those connect through, like a Zigbee "
        "coordinator, with how many of its devices lean on each, and per "
        "device the `hubs` it connects through, nearest first, by device "
        "ID: empty when it hangs on nothing. Through an "
        "area, floor or label it touches only what its steps can: a moisture "
        "trigger on the kitchen touches the moisture sensors there, not the "
        "lamps. A device "
        "counts once with its twins. Each entity, device, area, floor and "
        "label has `roles`, what it does with it: `starts` when it starts the "
        "automation, `checks` when a condition, a test of an if, choose or "
        "repeat, or a wait looks at it, and `does` when an action works with "
        "it. What only a template in its variables names has no `roles`. No "
        "`roles` means none could be told, never that it is unused. `calls` are the scripts it calls "
        "as written, each with `known` false when that script is gone: ask "
        "this tool about one for what it touches, which is not counted here. "
        "A script picked by a template is not in `calls`: that is `unsure`. "
        "`gone_named` lists, in one place, what it names that is gone: "
        "deleted, removed or missing. Each has its `kind` (`entity`, "
        "`device`, `area`, `floor` or `label`; a gone script is an "
        "`entity`), its `id` as the configuration writes it, and its "
        "`roles`. A gone entity also stays in `entities` with `known` "
        "false, and a gone script in `calls`. "
        "`unsure` says when part of it cannot be "
        "read, like a template that works out its target when it runs: it "
        "may touch more than listed."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Required(
                "automation",
                description=(
                    "The automation or script: its entity ID, like "
                    "'automation.morning', or its name."
                ),
            ): probatio.All(str, probatio.Length(min=1)),
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of devices and entities to name "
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
        """Find the automation or script, and everything it touches."""
        limit: int = args["limit"]
        reference: str = args["automation"]
        # The usages first: the model read after them is the one of now, and
        # nothing else is awaited before the answer.
        usages = await async_get_xray_usage(hass).async_usages()
        model = await async_get_xray(hass).async_index()

        found = async_find_place(usages, reference)
        if not found:
            return error(
                f"There is no automation or script {reference.strip()!r}. Use "
                "spook__search to find one by name."
            )
        if len(found) > 1:
            return error(
                f"More than one automation or script is called {reference.strip()!r}: "
                f"{', '.join(key[1] for key in found)}. Ask with the entity ID."
            )

        reach = async_reach(hass, model, usages, found[0])
        place = reach["place"]
        devices = [
            {
                **device_row(model, device_id),
                "how": [_how(way) for way in reached["how"]],
                "roles": reached["roles"],
                "hubs": reached["hubs"],
            }
            for device_id, reached in sorted(
                reach["devices"].items(),
                key=lambda item: model.devices[item[0]].name.casefold(),
            )
        ]
        data: dict[str, Any] = {
            "automation": {
                "kind": place["kind"],
                "id": place["id"],
                "name": place["name"],
            },
            "entities": {
                "total": len(reach["entities"]),
                "entities": [
                    _entity_row(model, row) for row in reach["entities"][:limit]
                ],
            },
            "devices": {"total": len(devices), "devices": devices[:limit]},
            "ways": reach["ways"],
            "calls": reach["calls"],
            "gone_named": reach["gone_named"],
            "hubs": [
                {**device_row(model, hub), "devices": count}
                for hub, count in reach["hubs"].items()
            ],
        }
        if place["off"] is not None:
            data["automation"]["off"] = place["off"]
        if place["blueprint"] is not None:
            data["automation"]["blueprint"] = place["blueprint"]
        if place["unsure"]:
            data["unsure"] = unsure_says(place["unsure"])
        # What other places leave open is no part of what this one reaches.
        data["not_read"] = not_read_says(
            async_not_read(hass, usages).as_dict(), unsure_places=False
        )
        data["hint"] = _NEXT
        return ToolResult(data=data)
