"""Spook - Your homie."""

from __future__ import annotations

from homeassistant.components import automation
from homeassistant.const import (
    EVENT_COMPONENT_LOADED,
    EVENT_SERVICE_REGISTERED,
    EVENT_SERVICE_REMOVED,
)

from ....writing.lint_repairs import CANNOT_WORK, LintRepairMixin
from . import AbstractSpookAutomationReferencesRepair


class SpookRepair(LintRepairMixin, AbstractSpookAutomationReferencesRepair):
    """Spook repair tries to find parts of automations that can never work.

    A step that fails every time it runs, as it asks a response of an action
    that gives none, or calls one that only gives a response without taking
    it. A light action with a colour temperature key lights no longer take.
    A numeric state trigger or condition no value can ever meet. Each loads
    fine, and only fails, or never fires, once it is needed.

    Whether an action gives a response is only known once it is there, so
    an action coming or going is a reason to look again. One that is not
    there (yet) is left alone: the unknown actions repair reports that.

    A numeric state trigger with `above` over `below` never loads: Home
    Assistant reports that one itself, and this one leaves it alone.
    """

    domain = automation.DOMAIN
    repair = "automation_parts_that_cannot_work"
    checks = CANNOT_WORK
    inspect_events = {
        automation.EVENT_AUTOMATION_RELOADED,
        EVENT_COMPONENT_LOADED,
        EVENT_SERVICE_REGISTERED,
        EVENT_SERVICE_REMOVED,
    }

    unavailable_entity_class = automation.UnavailableAutomationEntity
    entity_label = "automation"
    reference_label = "found"
    edit_url_pattern = "/config/automation/edit/{unique_id}"
