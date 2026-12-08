"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components import script
from homeassistant.const import EVENT_COMPONENT_LOADED

from ....references.extraction import config_to_judge
from ....repairs import AbstractSpookEntityComponentUnknownReferencesRepair
from ....templates.unknown_functions import unknown_template_functions

if TYPE_CHECKING:
    from typing import Any


class SpookRepair(AbstractSpookEntityComponentUnknownReferencesRepair):
    """Spook repair tries to find templates in scripts calling what does not exist.

    `{{ state('light.hall') }}` meant `states`. Jinja raises on a call like
    that every time it gets there, so the step it is in fails every time.
    What a template can call is asked of Home Assistant's template
    environment at the time of the look. An integration that adds a
    function of its own loads after the scripts, and the look when it does
    finds it there. A script that failed to load is left alone: Home
    Assistant reports that one itself.
    """

    domain = script.DOMAIN
    repair = "script_unknown_template_functions"
    inspect_events = {EVENT_COMPONENT_LOADED}
    inspect_on_entity_added_or_removed = "script"

    unavailable_entity_class = script.UnavailableScriptEntity
    entity_label = "script"
    reference_label = "functions"
    edit_url_pattern = "/config/script/edit/{unique_id}"

    async def _async_compute_unknown_references(self, entity: Any) -> set[str]:
        """Return the names the templates in ``entity`` call that nothing has."""
        if not (raw_config := getattr(entity, "raw_config", None)):
            return set()
        return unknown_template_functions(
            self.hass, config_to_judge(entity, raw_config)
        )
