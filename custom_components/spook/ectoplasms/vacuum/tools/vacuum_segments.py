"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, cast, override

import probatio
import voluptuous as vol

from homeassistant.components.vacuum import DOMAIN, VacuumEntityFeature
from homeassistant.const import (
    ATTR_ENTITY_ID,
    ATTR_SUPPORTED_FEATURES,
    ENTITY_MATCH_ALL,
)
from homeassistant.core import split_entity_id, valid_entity_id
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import area_registry as ar
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....llm_tools.base import AbstractSpookTool, ToolGroup, error

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


def _segment(area_registry: ar.AreaRegistry, segment: dict[str, Any]) -> dict[str, Any]:
    """Return a segment with the names of its areas, and the IDs of those gone."""
    row: dict[str, Any] = {**segment, "areas": []}
    for area_id in segment["area_ids"]:
        if area := area_registry.async_get_area(area_id):
            row["areas"].append(area.name)
        else:
            # A deleted area stays in the mapping: said, not dropped.
            row.setdefault("unknown_areas", []).append(area_id)
    return row


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """List the rooms of a vacuum's map, and the areas they stand for."""

    domain = DOMAIN
    name = "spook__vacuum_segments"
    group = ToolGroup.HOME_AT_A_GLANCE
    icon = "spook:robot-vacuum-map"
    title = "List the rooms a vacuum can clean"
    description = (
        "List the segments of robot vacuums that clean by room: the rooms "
        "or zones of the vacuum's own map, with the Home Assistant areas "
        "each one is set up to stand for. "
        "Use it when someone asks which rooms the robot vacuum or mop can "
        "clean, or why asking it to clean the kitchen or another room does "
        "not work. "
        "The same as the "
        "vacuum.get_segments action. An area with segments is one the "
        "vacuum.clean_area action, and asking to clean that room, can send "
        "it to. A segment without areas is not set up yet: that is done in "
        "the vacuum's entity settings. `unknown_areas` lists the area IDs a "
        "segment is set up for that no longer exist: an area that was "
        "deleted, which cleaning that room no longer reaches. Vacuums that "
        "cannot clean by room are left out."
    )
    # The vacuum may ask its cloud for its map.
    annotations = ToolAnnotations(
        read_only=True, destructive=False, idempotent=True, open_world=True
    )
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "entity_id",
                description=(
                    "Only this vacuum, like 'vacuum.downstairs'. Leave it out "
                    "for every vacuum."
                ),
            ): str,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """List the segments through `vacuum.get_segments`."""
        entity_id = ENTITY_MATCH_ALL
        if "entity_id" in args:
            entity_id = args["entity_id"].strip().lower()
            if (
                not valid_entity_id(entity_id)
                or split_entity_id(entity_id)[0] != DOMAIN
            ):
                return error(
                    f"{entity_id!r} is not a vacuum. Vacuums have entity IDs "
                    "that start with 'vacuum.', like 'vacuum.downstairs'."
                )
            if hass.states.get(entity_id) is None:
                return error(f"There is no vacuum {entity_id}.")
        elif not any(
            VacuumEntityFeature.CLEAN_AREA
            & state.attributes.get(ATTR_SUPPORTED_FEATURES, 0)
            for state in hass.states.async_all(DOMAIN)
        ):
            # Home Assistant refuses an action that reaches nothing, in words
            # that are about the action rather than the house.
            return error("No vacuum in this home can clean by room.")

        try:
            response = await hass.services.async_call(
                DOMAIN,
                "get_segments",
                {ATTR_ENTITY_ID: entity_id},
                blocking=True,
                context=llm_context.context,
                return_response=True,
            )
        except (HomeAssistantError, vol.Invalid) as err:
            return error(f"vacuum.get_segments was refused: {err}")

        # Names, which a model can say. The IDs stay, for clean_area.
        area_registry = ar.async_get(hass)
        vacuums: dict[str, Any] = {}
        answers = cast("dict[str, dict[str, Any]]", response)
        for vacuum, answer in answers.items():
            segments = [
                _segment(area_registry, segment) for segment in answer["segments"]
            ]
            vacuums[vacuum] = {
                "segments": segments,
                "set_up": answer["area_mapping"] is not None,
            }

        return ToolResult(data={"vacuums": vacuums})
