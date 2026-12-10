"""Spook - Your homie."""

from __future__ import annotations

from functools import partial
from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.helpers import floor_registry as fr
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....house.place_ordering import named_first, resolve_named
from ....llm_tools.base import AbstractSpookTool, ToolGroup, error
from ....search.place_names import PlaceMatchError, async_match_floor, nothing_changed

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

# More floors than any house has.
_MAX_FLOORS: Final = 50


def _rows(floors: list[fr.FloorEntry]) -> list[JsonObjectType]:
    """Return the floors, in their order, the way the answer shows them."""
    return [
        {"floor_id": floor.floor_id, "name": floor.name, "level": floor.level}
        for floor in floors
    ]


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Put the floors in the order a person wants."""

    domain = DOMAIN
    name = "spook__order_floors"
    group = ToolGroup.ORGANIZING
    icon = "mdi:home-floor-1"
    title = "Order the floors"
    description = (
        "Put the floors of the house in the order the person wants, the way "
        "dragging them on the areas page under Settings > Areas does. Use it "
        "when someone wants to reorder, sort, rearrange or move up or down "
        "their floors, like the attic on top and the basement last. Name "
        "the floors in the wanted order, by name, alias or ID, in any case. "
        "Those go first; the floors not named keep their order, after them. "
        "Returns the order before and after. Refuses a name that is no "
        "floor, or an alias of more than one, with the floors there are, and "
        "a floor named twice. To order the areas on a floor, use "
        "spook__order_areas. To make floors, use spook__house_layout. An "
        "order that is already so changes nothing, and says so."
    )
    # Only the order changes, and the order before comes back to undo it.
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=True, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "floors",
                description=(
                    "The floors in the wanted order, top first as the page "
                    "shows them, by name, alias or ID, like ['Attic', "
                    "'First floor', 'Ground floor']."
                ),
            ): probatio.All([str], probatio.Length(min=1, max=_MAX_FLOORS)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Put the named floors first, in their order, unless they are already."""
        registry = fr.async_get(hass)
        current = list(registry.async_list_floors())

        if not current:
            return error(
                "This house has no floors yet. spook__house_layout makes them. "
                "Nothing was changed."
            )

        try:
            named = resolve_named(
                args["floors"],
                partial(async_match_floor, hass),
                lambda floor: floor.floor_id,
                "floor",
                [floor.name for floor in current],
            )
        except PlaceMatchError as err:
            return error(nothing_changed(str(err)))

        current_ids = [floor.floor_id for floor in current]
        wanted_ids = named_first(current_ids, [floor.floor_id for floor in named])

        if wanted_ids == current_ids:
            return ToolResult(
                data={
                    "action": "nothing_to_change",
                    "order": _rows(current),
                    "note": "The floors are in this order already. Nothing was changed.",
                }
            )

        registry.async_reorder(wanted_ids)

        return ToolResult(
            data={
                "action": "ordered",
                "order": _rows(list(registry.async_list_floors())),
                "order_before": _rows(current),
                "note": "The order before is here to go back to.",
            }
        )
