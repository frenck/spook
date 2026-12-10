"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from homeassistant.components.zone import DOMAIN, ENTITY_ID_HOME
from homeassistant.helpers.llm import ToolResult

from ....llm_tools.base import READ_ONLY, AbstractSpookTool, ToolGroup
from ....llm_tools.zones import row

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """List the zones of this house, and who is in each."""

    domain = DOMAIN
    name = "spook__list_zones"
    group = ToolGroup.PEOPLE_AND_ACCESS
    icon = "mdi:map-marker-radius-outline"
    title = "List zones"
    description = (
        "List the zones of Home Assistant, the home zone included: name, "
        "latitude, longitude, radius in meters, whether it is passive (used "
        "in automations, but never a place a person is in), its icon, and "
        "who is in it now. "
        "Use it when someone asks which zones or places exist, where a zone "
        "is, how big it is, or who is in which zone. "
        "Also where each comes from: 'home' for the home "
        "zone, which follows the location of the house; 'ui' for a zone "
        "made in the UI, which spook__update_zone can change; 'yaml' for "
        "one from YAML, which only the YAML can change. Use "
        "spook__create_zone to add one, spook__list_people for where "
        "everyone is."
    )
    annotations = READ_ONLY
    about_people = True

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """List the zones by name, the home zone first."""
        zones = sorted(
            hass.states.async_all(DOMAIN),
            key=lambda state: (
                state.entity_id != ENTITY_ID_HOME,
                state.name.casefold(),
                state.entity_id,
            ),
        )

        return ToolResult(
            data={
                "total": len(zones),
                "zones": [row(hass, state) for state in zones],
            }
        )
