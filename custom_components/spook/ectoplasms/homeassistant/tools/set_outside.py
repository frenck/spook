"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.helpers import area_registry as ar, floor_registry as fr
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....base.settings import async_get_settings
from ....house.outside import async_outside
from ....llm_tools.base import AbstractSpookTool, ToolGroup, error
from ....search.place_names import (
    PlaceMatchError,
    async_match_area,
    async_match_floor,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

    from ....base.settings import OutsideKind

_ONE_OF_THE_TWO: Final = (
    "Give a floor or an area, one of the two. A floor and an area can have "
    "the same name, like Garden, so the kind is never guessed. Nothing was "
    "changed."
)


def _unknown(kind: OutsideKind, value: str, known: list[str]) -> str:
    """Return why a floor or area is not found, with the ones there are."""
    return (
        f"No {kind} is called {value}, by ID, name or alias. The {kind}s "
        f"there are: {', '.join(known) or 'none'}. Nothing was changed."
    )


def _what_is_asked(args: dict[str, Any]) -> tuple[OutsideKind, str] | None:
    """Return the kind and the name asked for; None unless exactly one is."""
    floor, area = args.get("floor"), args.get("area")
    if floor is not None and area is None:
        return "floor", floor
    if area is not None and floor is None:
        return "area", area
    return None


def _find(hass: HomeAssistant, kind: OutsideKind, value: str) -> tuple[str, str] | str:
    """Return the ID and name of the floor or area named, or why not.

    By ID, name or alias. An alias of more than one is refused with the
    ones it matches, rather than guessed.
    """
    try:
        if kind == "floor":
            floor, _ = async_match_floor(hass, value)
            if floor is not None:
                return floor.floor_id, floor.name
            known = [entry.name for entry in fr.async_get(hass).async_list_floors()]
        else:
            area, _ = async_match_area(hass, value)
            if area is not None:
                return area.id, area.name
            known = [entry.name for entry in ar.async_get(hass).async_list_areas()]
    except PlaceMatchError as err:
        return str(err)

    return _unknown(kind, value, known)


def _floor_answer(hass: HomeAssistant, floor_id: str, name: str) -> JsonObjectType:
    """Return a floor as it is now, with the areas it makes outside."""
    outside = async_outside(hass)
    return {
        "kind": "floor",
        "floor_id": floor_id,
        "name": name,
        "outside": outside.floor_is_outside(floor_id),
        "areas": [
            {
                "area_id": area.id,
                "name": area.name,
                **outside.area_fields(area.id, area.floor_id),
            }
            for area in ar.async_get(hass).async_list_areas()
            if area.floor_id == floor_id
        ],
    }


def _area_answer(hass: HomeAssistant, area_id: str, name: str) -> JsonObjectType:
    """Return an area as it is now: outside or not, and by what."""
    area = ar.async_get(hass).async_get_area(area_id)
    floor_id = area.floor_id if area is not None else None
    return {
        "kind": "area",
        "area_id": area_id,
        "name": name,
        **async_outside(hass).area_fields(area_id, floor_id),
    }


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Mark a floor or an area as outside, or not."""

    domain = DOMAIN
    name = "spook__set_outside"
    group = ToolGroup.ORGANIZING
    icon = "spook:garden"
    title = "Mark as outside"
    description = (
        "Mark a floor or an area of the house as outside, or take that "
        "back. Use it when someone says a place is outdoors or outside, "
        "like the garden, yard, porch, shed, carport, balcony or terrace. "
        "Give either floor or area, never both: a floor and an area can "
        "share a name, so name the kind. Each by ID, name or alias, any "
        "case. A floor marked outside makes every area on it outside too; "
        "such an area has outside_from floor, an area marked itself has "
        "outside_from area. Taking an area back while its floor is outside "
        "leaves it outside by its floor. A name that is an alias of more "
        "than one is refused, with the ones it matches. Spook remembers it "
        "for the whole house; spook__manifest, spook__describe and "
        "spook__xray_overview show it. Something that is already so "
        "changes nothing, and says so."
    )
    # Marking it again does the same, and taking it back is one call.
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=True, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "floor",
                description=(
                    "The floor, by ID, name or alias, like 'Garden'. Leave "
                    "out when marking an area."
                ),
            ): str,
            probatio.Optional(
                "area",
                description=(
                    "The area, by ID, name or alias, like 'Porch'. Leave out "
                    "when marking a floor."
                ),
            ): str,
            probatio.Required(
                "outside",
                description="True to mark it outside, false to take that back.",
            ): bool,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Find the floor or area, and mark it, unless it already is."""
        asked = _what_is_asked(args)
        if asked is None:
            return error(_ONE_OF_THE_TWO)

        kind, value = asked
        found = _find(hass, kind, value)
        if isinstance(found, str):
            return error(found)

        place_id, name = found
        settings = async_get_settings(hass)
        marked = settings.outside_floors if kind == "floor" else settings.outside_areas
        wanted: bool = args["outside"]
        unchanged = (place_id in marked) == wanted
        settings.async_set_outside(kind, place_id, outside=wanted)

        data = (
            _floor_answer(hass, place_id, name)
            if kind == "floor"
            else _area_answer(hass, place_id, name)
        )
        data["action"] = "nothing_to_change" if unchanged else "changed"
        # Taken back, and still outside: by its floor. Said before "that
        # way already", which would claim it is not outside.
        if kind == "area" and not wanted and data["outside"]:
            data["note"] = (
                "The area is outside by its floor, not marked itself"
                if unchanged
                else "The area is no longer marked itself, and is still "
                "outside by its floor"
            ) + ". To change that, take the floor back."
        elif unchanged:
            data["note"] = f"The {kind} is that way already. Nothing was changed."
        return ToolResult(data=data)
