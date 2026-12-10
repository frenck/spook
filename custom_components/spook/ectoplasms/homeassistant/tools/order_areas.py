"""Spook - Your homie."""

from __future__ import annotations

from collections import defaultdict
from functools import partial
from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.helpers import area_registry as ar, floor_registry as fr
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....house.place_ordering import named_first, resolve_named
from ....llm_tools.base import MAX_LIMIT, AbstractSpookTool, ToolGroup, error
from ....search.place_names import PlaceMatchError, async_match_area, nothing_changed

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType


def _new_order(
    current: list[ar.AreaEntry], named: list[ar.AreaEntry]
) -> tuple[list[str], list[str | None]]:
    """Return the IDs of all areas in their new order, and the floors touched.

    Home Assistant keeps one list of all the areas, and the page shows
    each floor's in the order they have among each other. So the named
    ones move only among the areas of their own floor: each floor keeps
    the places it has in the list, and gets them filled in its new order.
    """
    per_floor: defaultdict[str | None, list[str]] = defaultdict(list)
    for area in current:
        per_floor[area.floor_id].append(area.id)

    named_per_floor: defaultdict[str | None, list[str]] = defaultdict(list)
    for area in named:
        named_per_floor[area.floor_id].append(area.id)

    queues = {
        floor_id: iter(named_first(area_ids, named_per_floor.get(floor_id, [])))
        for floor_id, area_ids in per_floor.items()
    }
    return [next(queues[area.floor_id]) for area in current], list(named_per_floor)


def _per_floor(
    hass: HomeAssistant, areas: list[ar.AreaEntry], floor_ids: list[str | None]
) -> list[JsonObjectType]:
    """Return the order of the areas on each of these floors."""
    floor_registry = fr.async_get(hass)
    rows: list[JsonObjectType] = []
    for floor_id in floor_ids:
        floor = floor_registry.async_get_floor(floor_id) if floor_id else None
        rows.append(
            {
                "floor_id": floor_id,
                "floor": floor.name if floor is not None else None,
                "areas": [area.name for area in areas if area.floor_id == floor_id],
            }
        )
    return rows


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Put the areas of a floor in the order a person wants."""

    domain = DOMAIN
    name = "spook__order_areas"
    group = ToolGroup.ORGANIZING
    icon = "mdi:texture-box"
    title = "Order the areas"
    description = (
        "Put the areas on a floor in the order the person wants, the way "
        "dragging them on the areas page under Settings > Areas does. Use it "
        "when someone wants to reorder, sort or rearrange their rooms or "
        "areas, like the living room first and the storage room last. Name "
        "the areas in the wanted order, by name, alias or ID, in any case. "
        "An area only moves among the areas of its own floor, and the areas "
        "on no floor among each other: named areas of several floors are "
        "ordered per floor. On each floor, the named ones go first; those "
        "not named keep their order, after them. Never moves an area to "
        "another floor: spook__house_layout does that. Returns the order "
        "per floor before and after. Refuses a name that is no area, or an "
        "alias of more than one, with the areas there are, and an area "
        "named twice. To order the floors, use spook__order_floors. An "
        "order that is already so changes nothing, and says so."
    )
    # Only the order changes, and the order before comes back to undo it.
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=True, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "areas",
                description=(
                    "The areas in the wanted order, first on top, by name, "
                    "alias or ID, like ['Living room', 'Kitchen', 'Hall']."
                ),
            ): probatio.All([str], probatio.Length(min=1, max=MAX_LIMIT)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Order the named areas on their floors, unless they are already."""
        registry = ar.async_get(hass)
        current = list(registry.async_list_areas())

        if not current:
            return error(
                "This house has no areas yet. spook__house_layout makes them. "
                "Nothing was changed."
            )

        try:
            named = resolve_named(
                args["areas"],
                partial(async_match_area, hass),
                lambda area: area.id,
                "area",
                [area.name for area in current],
            )
        except PlaceMatchError as err:
            return error(nothing_changed(str(err)))

        wanted_ids, floor_ids = _new_order(current, named)
        before = _per_floor(hass, current, floor_ids)

        if wanted_ids == [area.id for area in current]:
            return ToolResult(
                data={
                    "action": "nothing_to_change",
                    "order": before,
                    "note": "The areas are in this order already. Nothing was changed.",
                }
            )

        registry.async_reorder(wanted_ids)

        return ToolResult(
            data={
                "action": "ordered",
                "order": _per_floor(hass, list(registry.async_list_areas()), floor_ids),
                "order_before": before,
                "note": "The order before is here to go back to.",
            }
        )
