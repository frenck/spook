"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.core import callback
from homeassistant.helpers.llm import ToolResult

from ....house.things import ThingNotFoundError, async_find_thing
from ....llm_tools.base import (
    DEFAULT_LIMIT,
    MAX_LIMIT,
    READ_ONLY,
    AbstractSpookTool,
    ToolGroup,
    error,
)
from ....xray.model import async_get_xray
from ....xray.tools import (
    THING_DESCRIPTION,
    async_find_device,
    device_row,
    not_read_says,
    place_rows,
)
from ....xray.usage import async_get_xray_usage, async_impact

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext

    from ....xray.model import Model

_NEXT = (
    "Use spook__automation_reach for everything one automation touches, and "
    "spook__xray_single_points for the hubs the most depends on."
)


def _behind(gone_too: dict[str, Any], limit: int) -> dict[str, Any]:
    """Return what goes too when a hub goes, the short way."""
    uses = place_rows(gone_too["uses"])
    reached = place_rows(gone_too["reached"])
    return {
        "things": len(gone_too["devices"]),
        "another_network": len(gone_too["another_network"]),
        "total": len(uses),
        "uses": uses[:limit],
        "reached_total": len(reached),
        "reached": reached[:limit],
    }


@callback
def _entity_id(hass: HomeAssistant, model: Model, reference: str) -> str | None:
    """Return the entity a reference is the ID of, if X-ray knows it.

    Never by its name: two entities sharing a friendly name is ordinary.
    """
    if reference in model.entities:
        return reference
    try:
        found = async_find_thing(hass, reference, "entity")
    except ThingNotFoundError:
        return None
    return found.id if found.id in model.entities else None


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Show what uses one device or entity, and what breaks when it goes."""

    domain = DOMAIN
    name = "spook__xray_impact"
    group = ToolGroup.XRAY
    icon = "mdi:graph-outline"
    title = "What uses a device"
    description = (
        "Show which automations, scripts, scenes, groups, helpers, template "
        "helpers and dashboards use one device or entity, and what breaks if "
        "it goes away. Use it when someone asks what uses a device, plug or "
        "entity, what breaks if they remove, replace or delete it, or what "
        "depends on a hub; for where an action, label, area or floor is "
        "used, use spook__find_usages. A device counts with its twins, the "
        "same physical "
        "device seen by another integration. Each place says how it uses it: "
        "`names` lists the entities it names, with `device` when it names "
        "the device itself, and `through` the areas, floors and labels it "
        "reaches it through, like an automation that switches off the "
        "kitchen. A place reaches only what its steps can touch there: a "
        "moisture trigger on the kitchen does not reach its lamps. "
        "`roles` says what it does with it there: `starts` when it starts "
        "an automation, `checks` when a condition, a test of an if, choose "
        "or repeat, or a wait looks at it, `does` when an action or a scene "
        "works with it, and `shows` when a dashboard shows it. A tap action "
        "on a dashboard counts as `shows`, what only a template in its "
        "variables names has no `roles`, and a script an automation "
        "calls has roles of its own. No `roles` means none could be told, "
        "never that it is unused. Asked about an entity, a place that only names its device "
        "has `device` and not the entity: it may use another entity of it. "
        "For a hub, like a Zigbee coordinator, `behind` says what goes too "
        "when the hub goes. `things` connect through it in its own network, "
        "or are part of it: those go for certain. `another_network` connect "
        "through one of those in the network of another integration, like "
        "the lights behind a bridge that is a Wi-Fi client of an access "
        "point: those may find another way, so never call them broken for "
        "certain. `uses` lists the places that name any of them, each with "
        "`another_network` when all it names is that kind. `reached` lists "
        "the places that only reach one through an area, floor or label, "
        "with `behind` saying how many of what they reach that way is behind "
        "the hub, like 1 of 6: the rest keeps working. `unsure` says when part of a "
        "place cannot be read, and `not_read` what was not looked at, so "
        "never call something unused while either says more may use it. "
        "A template with any part X-ray does not follow, like a macro "
        "imported from another file or a filter it does not know, is "
        "`unsure`. Even then, an empty `uses` covers only what X-ray reads: "
        "what lives outside it, like Node-RED or AppDaemon, can use it too. "
        "Never advise deleting something on that alone."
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
                    "Maximum number of places to name, for what uses it and "
                    f"for what is behind it (default: {DEFAULT_LIMIT}, max: "
                    f"{MAX_LIMIT})."
                ),
                default=DEFAULT_LIMIT,
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=1, max=MAX_LIMIT)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Find the device or entity, and what uses it."""
        limit: int = args["limit"]
        reference = args["thing"].strip()
        # The usages first: the model read after them is the one of now, and
        # nothing else is awaited before the answer.
        usages = await async_get_xray_usage(hass).async_usages()
        model = await async_get_xray(hass).async_index()

        # An entity is asked about as that entity, not as its device, also
        # one without a device, and by its ID in another case.
        if (entity_id := _entity_id(hass, model, reference)) is not None:
            thing: dict[str, Any] = {"entity_id": entity_id}
            impact = async_impact(hass, model, usages, entity_id=entity_id)
        else:
            if isinstance(found := async_find_device(hass, model, reference), str):
                return error(found)
            thing = found.thing
            impact = async_impact(hass, model, usages, device_id=found.device_id)

        if impact is None:
            return error(f"X-ray does not know {reference!r} yet. Ask again.")

        uses = place_rows(impact["uses"])
        data: dict[str, Any] = {
            "thing": thing,
            "twins": [
                device_row(model, device_id) for device_id in impact["devices"][1:]
            ],
            "total": len(uses),
            "uses": uses[:limit],
        }
        gone_too = impact["behind"]
        if gone_too["devices"] or gone_too["another_network"]:
            data["behind"] = _behind(gone_too, limit)
        data["not_read"] = not_read_says(impact["not_read"])
        data["hint"] = _NEXT
        return ToolResult(data=data)
