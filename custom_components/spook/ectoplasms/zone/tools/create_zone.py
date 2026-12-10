"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.zone import DOMAIN
from homeassistant.const import CONF_ID
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....llm_tools.base import AbstractSpookTool, ToolGroup, error
from ....llm_tools.zones import LATITUDE, LONGITUDE, RADIUS, row, same_name, writing
from ....ui_helpers.managing import async_get_storage_collection

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Add a zone, the way the zones page does."""

    domain = DOMAIN
    name = "spook__create_zone"
    group = ToolGroup.PEOPLE_AND_ACCESS
    icon = "mdi:map-marker-radius-outline"
    title = "Create a zone"
    description = (
        "Add a zone to Home Assistant, like work, school or the gym: a "
        "circle on the map, by its center and radius in meters. "
        "Use it when someone wants a new place on the map for presence, "
        "tracking or geofencing, like knowing when someone gets to work or "
        "leaves school. "
        "People are "
        "then seen in it, and automations can trigger on it. The same as "
        "adding one under Settings > Areas, labels & zones > Zones. A zone "
        "by the same name is not added twice: use spook__update_zone to "
        "change that one. Use spook__list_zones first to see what is there. "
        "Not for the home zone: that is the location of the house itself."
    )
    # It only adds. Asked twice, the second one is refused by its name.
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=False, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required("name", description="The name of the zone."): (
                probatio.All(str, probatio.Length(min=1))
            ),
            probatio.Required(
                "latitude", description="The latitude of the center."
            ): LATITUDE,
            probatio.Required(
                "longitude", description="The longitude of the center."
            ): LONGITUDE,
            probatio.Optional(
                "radius",
                description="The radius in meters (default: 100).",
            ): RADIUS,
            probatio.Optional(
                "passive",
                description=(
                    "Passive: only for automations, never a place a person "
                    "is shown in (default: false)."
                ),
                # Pylint reads the validator factory as the validator itself.
                # pylint: disable-next=no-value-for-parameter
            ): probatio.All(probatio.Boolean(), bool),
            probatio.Optional(
                "icon",
                description=(
                    "A Material Design icon, like 'mdi:briefcase' (default: "
                    "the zone icon)."
                ),
            ): str,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Add the zone to the collection the zones page and zone.create use."""
        name = args["name"].strip()
        if not name:
            return error("A zone needs a name.")

        # One at a time: the name check and the write belong together, or
        # two calls at once both find the name free.
        async with writing(hass):
            if (existing := same_name(hass, name)) is not None:
                return error(
                    f"There is a zone named {name!r} already: {existing}. Use "
                    "spook__update_zone to change it, or pick another name."
                )

            try:
                collection = async_get_storage_collection(hass, DOMAIN)
                item = await collection.async_create_item({**args, "name": name})
            except probatio.Invalid as err:
                return error(f"Home Assistant did not take the zone: {err}.")
            except HomeAssistantError as err:
                return error(f"The zone could not be added: {err}")

        entity_id = er.async_get(hass).async_get_entity_id(
            DOMAIN, DOMAIN, item[CONF_ID]
        )
        if entity_id is None or (state := hass.states.get(entity_id)) is None:
            return error(
                "The zone was saved, but Home Assistant has not set it up. "
                "spook__list_zones shows whether it turns up."
            )

        return ToolResult(
            data={
                "action": "created",
                "changed": True,
                "zone": row(hass, state),
            }
        )
