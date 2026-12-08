"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components import script
from homeassistant.const import EVENT_COMPONENT_LOADED

from ....references.extraction import config_to_judge
from ....repairs import AbstractSpookEntityComponentUnknownReferencesRepair
from ....templates.states_used_as_numbers import states_used_as_numbers

if TYPE_CHECKING:
    from typing import Any


class SpookRepair(AbstractSpookEntityComponentUnknownReferencesRepair):
    """Spook repair tries to find templates in scripts using a state as a number.

    A state is text, so `{{ states('sensor.temperature') > 20 }}` raises
    every time it gets there, and the step it is in fails every time. Only
    the template's own text is read, so looking again after a reload is
    enough. A script that failed to load is left alone: Home Assistant
    reports that one itself.
    """

    domain = script.DOMAIN
    repair = "script_state_used_as_number"
    inspect_events = {EVENT_COMPONENT_LOADED}
    inspect_on_entity_added_or_removed = "script"

    unavailable_entity_class = script.UnavailableScriptEntity
    entity_label = "script"
    reference_label = "states_as_numbers"
    edit_url_pattern = "/config/script/edit/{unique_id}"

    async def _async_compute_unknown_references(self, entity: Any) -> set[str]:
        """Return the states the templates in ``entity`` use as a number."""
        if not (raw_config := getattr(entity, "raw_config", None)):
            return set()
        return states_used_as_numbers(config_to_judge(entity, raw_config))
