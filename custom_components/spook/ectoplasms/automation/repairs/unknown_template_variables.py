"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components import automation
from homeassistant.const import EVENT_COMPONENT_LOADED

from ....templates.unknown_variables import unknown_template_variables
from . import AbstractSpookAutomationReferencesRepair

if TYPE_CHECKING:
    from typing import Any

# What an automation made from a blueprint is written as.
_USE_BLUEPRINT = "use_blueprint"


class SpookRepair(AbstractSpookAutomationReferencesRepair):
    """Spook repair tries to find templates in automations reading what nothing gives.

    `{{ states('light.hall') != off }}` meant `'off'`. Home Assistant
    renders a name nothing gives a value as nothing and goes on, so the
    comparison always comes out the same, and nothing says so. What the
    template environment has is asked of Home Assistant at the time of the
    look, like for the unknown template functions.

    Only the templates a run renders, read with every name the automation
    or Home Assistant may give them. An automation on a blueprint is left
    alone: its templates are the blueprint's, and so are its variables. An
    automation that failed to load is left alone too: Home Assistant
    reports that one itself.
    """

    domain = automation.DOMAIN
    repair = "automation_unknown_template_variables"
    inspect_events = {
        automation.EVENT_AUTOMATION_RELOADED,
        EVENT_COMPONENT_LOADED,
    }

    unavailable_entity_class = automation.UnavailableAutomationEntity
    entity_label = "automation"
    reference_label = "variables"
    edit_url_pattern = "/config/automation/edit/{unique_id}"

    async def _async_compute_unknown_references(self, entity: Any) -> set[str]:
        """Return the names the templates in ``entity`` read that nothing gives."""
        if not (raw_config := getattr(entity, "raw_config", None)):
            return set()
        if (
            getattr(entity, "referenced_blueprint", None) is not None
            or _USE_BLUEPRINT in raw_config
        ):
            return set()
        return unknown_template_variables(self.hass, raw_config)
