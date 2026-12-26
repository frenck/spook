"""Spook - Your homie."""

from __future__ import annotations

from homeassistant.components import script
from homeassistant.const import (
    EVENT_COMPONENT_LOADED,
    EVENT_SERVICE_REGISTERED,
    EVENT_SERVICE_REMOVED,
)

from ....repairs import AbstractSpookEntityComponentUnknownReferencesRepair
from ....writing.lint_repairs import CANNOT_WORK, LintRepairMixin


class SpookRepair(LintRepairMixin, AbstractSpookEntityComponentUnknownReferencesRepair):
    """Spook repair tries to find parts of scripts that can never work.

    A step that fails every time it runs, as it asks a response of an action
    that gives none, or calls one that only gives a response without taking
    it. A light action with a colour temperature key lights no longer take.
    A numeric state condition, or wait for one, no value can ever meet.

    Whether an action gives a response is only known once it is there, so
    an action coming or going is a reason to look again. One that is not
    there (yet) is left alone: the unknown actions repair reports that.
    """

    domain = script.DOMAIN
    repair = "script_parts_that_cannot_work"
    checks = CANNOT_WORK
    inspect_events = {
        EVENT_COMPONENT_LOADED,
        EVENT_SERVICE_REGISTERED,
        EVENT_SERVICE_REMOVED,
    }
    inspect_on_entity_added_or_removed = "script"

    unavailable_entity_class = script.UnavailableScriptEntity
    entity_label = "script"
    reference_label = "found"
    edit_url_pattern = "/config/script/edit/{unique_id}"
