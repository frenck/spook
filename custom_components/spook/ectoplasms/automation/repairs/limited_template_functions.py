"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components import automation
from homeassistant.const import EVENT_COMPONENT_LOADED

from ....references.extraction import config_to_judge
from ....templates.limited_functions import limited_template_functions
from . import AbstractSpookAutomationReferencesRepair

if TYPE_CHECKING:
    from typing import Any


class SpookRepair(AbstractSpookAutomationReferencesRepair):
    """Spook repair tries to find limited templates in automations calling what they may not.

    `trigger_variables`, the `event_type` of an event trigger or a templated
    `enabled` are rendered in Home Assistant's limited environment, where
    `{{ states('sensor.mode') }}` raises every time. The triggers are then
    not set up, the trigger is skipped, or the condition fails. What the
    limited environment refuses is asked of Home Assistant at the time of
    the look.

    Read from the configuration as written, which for an automation on a
    blueprint is the one with its inputs filled in. An automation that
    failed to load is left alone: Home Assistant reports that one itself.
    """

    domain = automation.DOMAIN
    repair = "automation_limited_template_functions"
    inspect_events = {
        automation.EVENT_AUTOMATION_RELOADED,
        EVENT_COMPONENT_LOADED,
    }

    unavailable_entity_class = automation.UnavailableAutomationEntity
    entity_label = "automation"
    reference_label = "limited_functions"
    edit_url_pattern = "/config/automation/edit/{unique_id}"

    async def _async_compute_unknown_references(self, entity: Any) -> set[str]:
        """Return what the limited templates in ``entity`` use that raises there."""
        if not (raw_config := getattr(entity, "raw_config", None)):
            return set()
        return limited_template_functions(
            self.hass, config_to_judge(entity, raw_config)
        )
