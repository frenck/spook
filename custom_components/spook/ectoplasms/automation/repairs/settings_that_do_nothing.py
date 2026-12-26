"""Spook - Your homie."""

from __future__ import annotations

from homeassistant.components import automation
from homeassistant.const import EVENT_COMPONENT_LOADED

from ....writing.lint_repairs import DOES_NOTHING, LintRepairMixin
from . import AbstractSpookAutomationReferencesRepair


class SpookRepair(LintRepairMixin, AbstractSpookAutomationReferencesRepair):
    """Spook repair tries to find settings in automations that do nothing.

    A `max` with a mode that never counts runs, a `max_exceeded` with the
    restart mode that never refuses one, a `continue_on_timeout` on a wait
    without a timeout. Nothing breaks, but whoever wrote it expects
    something to happen that never does. Its own repair, apart from the
    parts that can never work, so it can be switched off on its own.
    """

    domain = automation.DOMAIN
    repair = "automation_settings_that_do_nothing"
    checks = DOES_NOTHING
    inspect_events = {
        automation.EVENT_AUTOMATION_RELOADED,
        EVENT_COMPONENT_LOADED,
    }

    unavailable_entity_class = automation.UnavailableAutomationEntity
    entity_label = "automation"
    reference_label = "found"
    edit_url_pattern = "/config/automation/edit/{unique_id}"
