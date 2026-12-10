"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.zone import DOMAIN
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....llm_tools.base import AbstractSpookTool, ToolGroup, error
from ....llm_tools.zones import (
    ENTITY_ID_DESCRIPTION,
    HOME,
    LATITUDE,
    LONGITUDE,
    NOT_HOME_ZONE,
    RADIUS,
    UI,
    lookup,
    row,
    same_name,
    source,
    stored_id,
    writing,
)
from ....ui_helpers.managing import async_get_storage_collection

if TYPE_CHECKING:
    from homeassistant.components.zone import Zone
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext

# What can change about a zone, as the zones page edits it.
_FIELDS = ("name", "latitude", "longitude", "radius", "passive", "icon")


def _refusal(hass: HomeAssistant, entity: Zone, changes: dict[str, Any]) -> str | None:
    """Return why this change is not made to this zone, None if it is."""
    if (zone_source := source(entity)) == HOME:
        return NOT_HOME_ZONE

    if zone_source != UI:
        return (
            f"{entity.entity_id} is set up in YAML, in the configuration "
            "files of Home Assistant. Only the YAML can change it, and a "
            "restart or a reload of the zones then picks it up."
        )

    if not changes:
        return f"Nothing to change: give at least one of {', '.join(_FIELDS)}."

    if "name" in changes:
        return _name_refusal(hass, entity, changes["name"])

    return None


def _name_refusal(hass: HomeAssistant, entity: Zone, name: str) -> str | None:
    """Return why a zone cannot take this name, None if it can."""
    if not name:
        return "A zone needs a name."

    if (existing := same_name(hass, name, besides=entity.entity_id)) is not None:
        return f"There is a zone named {name!r} already: {existing}. Pick another name."

    return None


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Change a zone made in the UI."""

    domain = DOMAIN
    name = "spook__update_zone"
    group = ToolGroup.PEOPLE_AND_ACCESS
    icon = "mdi:map-marker-radius-outline"
    title = "Update a zone"
    description = (
        "Change a zone that was made in the UI: its name, center, radius in "
        "meters, whether it is passive, or its icon. "
        "Use it when someone wants to rename, move or resize a zone, or "
        "make its radius bigger or smaller because presence or geofencing "
        "triggers too early or too late. "
        "Only what is given "
        "changes. Not the home zone, which is the location of the house and "
        "changes in the general settings, and not a zone from YAML, which "
        "only the YAML can change. spook__list_zones says where each zone "
        "comes from. Renaming a zone changes the state of the people in it, "
        "and automations that compare that state by name stop matching."
    )
    # Only what is given changes, and the same change twice is the same zone.
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=True, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required("entity_id", description=ENTITY_ID_DESCRIPTION): str,
            probatio.Optional("name", description="The new name."): probatio.All(
                str, probatio.Length(min=1)
            ),
            probatio.Optional(
                "latitude", description="The latitude of the new center."
            ): LATITUDE,
            probatio.Optional(
                "longitude", description="The longitude of the new center."
            ): LONGITUDE,
            probatio.Optional(
                "radius", description="The new radius in meters."
            ): RADIUS,
            probatio.Optional(
                "passive",
                description=(
                    "Passive: only for automations, never a place a person is shown in."
                ),
                # Pylint reads the validator factory as the validator itself.
                # pylint: disable-next=no-value-for-parameter
            ): probatio.All(probatio.Boolean(), bool),
            probatio.Optional(
                "icon",
                description="A Material Design icon, like 'mdi:briefcase'.",
            ): str,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Change the zone in the collection the zones page and zone.update use.

        Spook's `zone.update` action moves the home zone by moving the
        house. That is too big a change to make on the side of a zone, so
        this refuses it, and says where it is done instead.
        """
        if isinstance(entity := lookup(hass, args["entity_id"]), ToolResult):
            return entity

        changes = {field: args[field] for field in _FIELDS if field in args}
        if "name" in changes:
            changes["name"] = changes["name"].strip()

        # One at a time: the name check and the write belong together, or
        # two calls at once both find the name free.
        async with writing(hass):
            if (refusal := _refusal(hass, entity, changes)) is not None:
                return error(refusal)

            try:
                collection = async_get_storage_collection(hass, DOMAIN)
                # Removed in the UI while this call waited for the lock.
                if (stored := collection.data.get(stored_id(entity))) is None:
                    return error(
                        f"{entity.entity_id} was removed just now. "
                        "spook__list_zones lists the zones there are."
                    )
                before = dict(stored)
                after = await collection.async_update_item(stored_id(entity), changes)
            except probatio.Invalid as err:
                return error(f"Home Assistant did not take the change: {err}.")
            except HomeAssistantError as err:
                return error(f"The zone could not be changed: {err}")

        state = hass.states.get(entity.entity_id)
        return ToolResult(
            data={
                "action": "updated",
                "changed": after != before,
                "zone": None if state is None else row(hass, state),
            }
        )
