"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components import script
from homeassistant.const import EVENT_COMPONENT_LOADED

from ....references.extraction import config_to_judge
from ....repairs import AbstractSpookEntityComponentUnknownReferencesRepair
from ....templates.states_compared_with_numbers import states_compared_with_numbers

if TYPE_CHECKING:
    from typing import Any


class SpookRepair(AbstractSpookEntityComponentUnknownReferencesRepair):
    """Spook repair tries to find templates in scripts comparing a state with a number.

    A state is text, so `{{ states('sensor.temperature') == 20 }}` is false
    every time, and `!=` true every time: the step it is in never does what
    it reads like, and never says so. Only the template's own text is read,
    so looking again after a reload is enough. A script that failed to load
    is left alone: Home Assistant reports that one itself.
    """

    domain = script.DOMAIN
    repair = "script_state_compared_with_number"
    inspect_events = {EVENT_COMPONENT_LOADED}
    inspect_on_entity_added_or_removed = "script"

    unavailable_entity_class = script.UnavailableScriptEntity
    entity_label = "script"
    reference_label = "states_compared"
    edit_url_pattern = "/config/script/edit/{unique_id}"

    async def _async_compute_unknown_references(self, entity: Any) -> set[str]:
        """Return the states the templates in ``entity`` compare with a number."""
        if not (raw_config := getattr(entity, "raw_config", None)):
            return set()
        return states_compared_with_numbers(config_to_judge(entity, raw_config))
