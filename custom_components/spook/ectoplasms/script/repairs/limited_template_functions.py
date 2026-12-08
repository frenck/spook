"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components import script
from homeassistant.const import EVENT_COMPONENT_LOADED

from ....references.extraction import config_to_judge
from ....repairs import AbstractSpookEntityComponentUnknownReferencesRepair
from ....templates.limited_functions import limited_template_functions

if TYPE_CHECKING:
    from typing import Any


class SpookRepair(AbstractSpookEntityComponentUnknownReferencesRepair):
    """Spook repair tries to find limited templates in scripts calling what they may not.

    The `event_type` of an event trigger in a `wait_for_trigger`, or a
    templated `enabled` of a condition, are rendered in Home Assistant's
    limited environment, where `{{ states('sensor.mode') }}` raises every
    time. The wait then ends right away, or the step with the condition
    fails. What the limited environment refuses is asked of Home Assistant
    at the time of the look. A script that failed to load is left alone:
    Home Assistant reports that one itself.
    """

    domain = script.DOMAIN
    repair = "script_limited_template_functions"
    inspect_events = {EVENT_COMPONENT_LOADED}
    inspect_on_entity_added_or_removed = "script"

    unavailable_entity_class = script.UnavailableScriptEntity
    entity_label = "script"
    reference_label = "limited_functions"
    edit_url_pattern = "/config/script/edit/{unique_id}"

    async def _async_compute_unknown_references(self, entity: Any) -> set[str]:
        """Return what the limited templates in ``entity`` use that raises there."""
        if not (raw_config := getattr(entity, "raw_config", None)):
            return set()
        return limited_template_functions(
            self.hass, config_to_judge(entity, raw_config)
        )
