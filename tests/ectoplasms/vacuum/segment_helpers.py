"""Robot vacuums with a map of rooms, for the actions and tools that list them."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components.vacuum import (
    Segment,
    StateVacuumEntity,
    VacuumEntityFeature,
)
from homeassistant.helpers import area_registry as ar, entity_registry as er

from custom_components.spook.ectoplasms.vacuum.services import get_segments
from tests.controls.entity_settings_helpers import async_set_up_entities

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

DOWNSTAIRS = "vacuum.downstairs"
UPSTAIRS = "vacuum.upstairs"
HANDHELD = "vacuum.handheld"

# The rooms on the map of the robot downstairs.
KITCHEN = Segment(id="1", name="Kitchen")
LIVING_ROOM = Segment(id="2", name="Living room")
HALLWAY = Segment(id="3", name="Hallway", group="Ground floor")


class MappingRobot(StateVacuumEntity):
    """A robot vacuum that cleans by room, from a map of its own."""

    _attr_should_poll = False

    def __init__(
        self,
        name: str,
        segments: list[Segment],
        features: VacuumEntityFeature = VacuumEntityFeature.CLEAN_AREA,
    ) -> None:
        """Initialize the robot, with the rooms on its map."""
        self._attr_name = name
        self._attr_unique_id = name
        self._attr_supported_features = features | VacuumEntityFeature.STATE
        self.segments = segments
        self.asked = 0

    async def async_get_segments(self) -> list[Segment]:
        """Return the rooms on the map, and count being asked."""
        self.asked += 1
        return list(self.segments)


async def async_set_up_robots(hass: HomeAssistant) -> dict[str, MappingRobot]:
    """Set up a robot with its rooms mapped, one never mapped, and one without rooms.

    Downstairs, the kitchen is its own area, the living room and the
    hallway are one, and the hallway is in the dining room too. The robot
    upstairs was never set up. The handheld one cannot clean by room.
    """
    robots = {
        DOWNSTAIRS: MappingRobot("downstairs", [KITCHEN, LIVING_ROOM, HALLWAY]),
        UPSTAIRS: MappingRobot("upstairs", [Segment(id="a", name="Bedroom")]),
        HANDHELD: MappingRobot("handheld", [], features=VacuumEntityFeature.START),
    }
    await async_set_up_entities(hass, {"vacuum": list(robots.values())})

    areas = ar.async_get(hass)
    kitchen = areas.async_create("Kitchen")
    living = areas.async_create("Living room")
    dining = areas.async_create("Dining room")
    er.async_get(hass).async_update_entity_options(
        DOWNSTAIRS,
        "vacuum",
        {
            "area_mapping": {
                kitchen.id: ["1"],
                living.id: ["2", "3"],
                dining.id: ["3"],
            },
            "last_seen_segments": [
                {"id": "1", "name": "Kitchen", "group": None},
                {"id": "2", "name": "Living room", "group": None},
                {"id": "3", "name": "Hallway", "group": "Ground floor"},
            ],
        },
    )

    assert get_segments.SpookService(hass).async_register()
    await hass.async_block_till_done()
    return robots
