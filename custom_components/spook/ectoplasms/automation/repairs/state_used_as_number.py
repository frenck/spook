"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components import automation
from homeassistant.const import EVENT_COMPONENT_LOADED

from ....references.extraction import config_to_judge
from ....templates.states_used_as_numbers import states_used_as_numbers
from . import AbstractSpookAutomationReferencesRepair

if TYPE_CHECKING:
    from typing import Any


class SpookRepair(AbstractSpookAutomationReferencesRepair):
    """Spook repair tries to find templates in automations using a state as a number.

    A state is text, so `{{ states('sensor.temperature') > 20 }}` raises
    every time it gets there, and the trigger, condition or step it is in
    fails every time. Only the template's own text is read, so looking
    again after a reload is enough.

    Read from the configuration as written, which for an automation on a
    blueprint is the one with its inputs filled in. An automation that
    failed to load is left alone: Home Assistant reports that one itself.
    """

    domain = automation.DOMAIN
    repair = "automation_state_used_as_number"
    inspect_events = {
        automation.EVENT_AUTOMATION_RELOADED,
        EVENT_COMPONENT_LOADED,
    }

    unavailable_entity_class = automation.UnavailableAutomationEntity
    entity_label = "automation"
    reference_label = "states_as_numbers"
    edit_url_pattern = "/config/automation/edit/{unique_id}"

    async def _async_compute_unknown_references(self, entity: Any) -> set[str]:
        """Return the states the templates in ``entity`` use as a number."""
        if not (raw_config := getattr(entity, "raw_config", None)):
            return set()
        return states_used_as_numbers(config_to_judge(entity, raw_config))
