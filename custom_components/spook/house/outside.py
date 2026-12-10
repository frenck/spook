"""Spook - Your homie. Which floors and areas of the house are outside.

People mark a floor or an area as outside: the garden, the porch, the shed,
the carport, the balcony. Spook keeps what they marked, see
`base/settings.py`. This is the one rule that reads it, so every answer
that says so says the same.

An area marked itself is outside "by area". Otherwise, an area on a floor
marked outside is outside "by floor": a floor marks all its areas. An ID
that Home Assistant no longer knows, left from while Spook was off, matches
nothing here, because only the floors and areas there are get asked about.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Final, Literal

from homeassistant.core import callback
from homeassistant.helpers import area_registry as ar, floor_registry as fr

from ..base.settings import async_get_settings

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.util.json import JsonObjectType

#: Why an area is outside: marked itself, or by the floor it is on.
type OutsideFrom = Literal["area", "floor"]

OUTSIDE_FROM_AREA: Final = "area"
OUTSIDE_FROM_FLOOR: Final = "floor"


@dataclass(frozen=True, slots=True)
class Outside:
    """The floors and areas marked outside, read once to ask many times."""

    floors: frozenset[str]
    areas: frozenset[str]

    def floor_is_outside(self, floor_id: str | None) -> bool:
        """Return whether a floor is marked outside."""
        return floor_id is not None and floor_id in self.floors

    def area_outside_from(
        self, area_id: str, floor_id: str | None
    ) -> OutsideFrom | None:
        """Return why an area is outside, or `None` when it is not.

        Marked itself goes first: it says the same, and says it of the area.
        """
        if area_id in self.areas:
            return OUTSIDE_FROM_AREA
        if self.floor_is_outside(floor_id):
            return OUTSIDE_FROM_FLOOR
        return None

    def area_fields(self, area_id: str, floor_id: str | None) -> JsonObjectType:
        """Return `outside` and `outside_from` of an area, for an answer."""
        outside_from = self.area_outside_from(area_id, floor_id)
        return {"outside": outside_from is not None, "outside_from": outside_from}


@callback
def async_outside(hass: HomeAssistant) -> Outside:
    """Return the floors and areas marked outside, as they are now."""
    settings = async_get_settings(hass)
    return Outside(floors=settings.outside_floors, areas=settings.outside_areas)


@callback
def async_places(hass: HomeAssistant) -> JsonObjectType:
    """Return every floor and area with whether it is outside.

    In Home Assistant's own order of floors, and of areas: the order
    somebody put them in on the areas page.
    """
    outside = async_outside(hass)
    return {
        "floors": [
            {
                "id": floor.floor_id,
                "name": floor.name,
                "level": floor.level,
                "icon": floor.icon,
                "outside": outside.floor_is_outside(floor.floor_id),
            }
            for floor in fr.async_get(hass).async_list_floors()
        ],
        "areas": [
            {
                "id": area.id,
                "name": area.name,
                "floor": area.floor_id,
                "icon": area.icon,
                **outside.area_fields(area.id, area.floor_id),
            }
            for area in ar.async_get(hass).async_list_areas()
        ],
    }
