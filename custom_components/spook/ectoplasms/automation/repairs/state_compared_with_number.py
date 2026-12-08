"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components import automation
from homeassistant.const import EVENT_COMPONENT_LOADED

from ....references.extraction import config_to_judge
from ....templates.states_compared_with_numbers import states_compared_with_numbers
from . import AbstractSpookAutomationReferencesRepair

if TYPE_CHECKING:
    from typing import Any


class SpookRepair(AbstractSpookAutomationReferencesRepair):
    """Spook repair tries to find templates in automations comparing a state with a number.

    A state is text, so `{{ states('sensor.temperature') == 20 }}` is false
    every time, and `!=` true every time: the trigger, condition or step it
    is in never does what it reads like, and never says so. Only the
    template's own text is read, so looking again after a reload is enough.

    Read from the configuration as written, which for an automation on a
    blueprint is the one with its inputs filled in. An automation that
    failed to load is left alone: Home Assistant reports that one itself.
    """

    domain = automation.DOMAIN
    repair = "automation_state_compared_with_number"
    inspect_events = {
        automation.EVENT_AUTOMATION_RELOADED,
        EVENT_COMPONENT_LOADED,
    }

    unavailable_entity_class = automation.UnavailableAutomationEntity
    entity_label = "automation"
    reference_label = "states_compared"
    edit_url_pattern = "/config/automation/edit/{unique_id}"

    async def _async_compute_unknown_references(self, entity: Any) -> set[str]:
        """Return the states the templates in ``entity`` compare with a number."""
        if not (raw_config := getattr(entity, "raw_config", None)):
            return set()
        return states_compared_with_numbers(config_to_judge(entity, raw_config))
