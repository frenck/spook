"""Spook - Your homie."""

from __future__ import annotations

from homeassistant.components import script
from homeassistant.const import EVENT_COMPONENT_LOADED

from ....repairs import AbstractSpookEntityComponentUnknownReferencesRepair
from ....writing.lint_repairs import DOES_NOTHING, LintRepairMixin


class SpookRepair(LintRepairMixin, AbstractSpookEntityComponentUnknownReferencesRepair):
    """Spook repair tries to find settings in scripts that do nothing.

    A `max` with a mode that never counts runs, a `max_exceeded` with the
    restart mode that never refuses one, a `continue_on_timeout` on a wait
    without a timeout. Its own repair, apart from the parts that can never
    work, so it can be switched off on its own.
    """

    domain = script.DOMAIN
    repair = "script_settings_that_do_nothing"
    checks = DOES_NOTHING
    inspect_events = {EVENT_COMPONENT_LOADED}
    inspect_on_entity_added_or_removed = "script"

    unavailable_entity_class = script.UnavailableScriptEntity
    entity_label = "script"
    reference_label = "found"
    edit_url_pattern = "/config/script/edit/{unique_id}"
