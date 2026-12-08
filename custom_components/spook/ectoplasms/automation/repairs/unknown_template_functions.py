"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components import automation
from homeassistant.const import EVENT_COMPONENT_LOADED

from ....references.extraction import config_to_judge
from ....templates.unknown_functions import unknown_template_functions
from . import AbstractSpookAutomationReferencesRepair

if TYPE_CHECKING:
    from typing import Any


class SpookRepair(AbstractSpookAutomationReferencesRepair):
    """Spook repair tries to find templates in automations calling what does not exist.

    `{{ state('light.hall') }}` meant `states`. Jinja raises on a call like
    that every time it gets there, so the trigger, condition or step it is
    in fails every time. What a template can call is asked of Home
    Assistant's template environment at the time of the look. An
    integration that adds a function of its own loads after the
    automations, and the look when it does finds it there.

    Read from the configuration as written, which for an automation on a
    blueprint is the one with its inputs filled in. An automation that
    failed to load is left alone: Home Assistant reports that one itself.
    """

    domain = automation.DOMAIN
    repair = "automation_unknown_template_functions"
    inspect_events = {
        automation.EVENT_AUTOMATION_RELOADED,
        EVENT_COMPONENT_LOADED,
    }

    unavailable_entity_class = automation.UnavailableAutomationEntity
    entity_label = "automation"
    reference_label = "functions"
    edit_url_pattern = "/config/automation/edit/{unique_id}"

    async def _async_compute_unknown_references(self, entity: Any) -> set[str]:
        """Return the names the templates in ``entity`` call that nothing has."""
        if not (raw_config := getattr(entity, "raw_config", None)):
            return set()
        return unknown_template_functions(
            self.hass, config_to_judge(entity, raw_config)
        )
