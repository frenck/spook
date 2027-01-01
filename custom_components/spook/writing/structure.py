"""Structural YAML completions from Home Assistant's automation validators."""

from __future__ import annotations

import inspect
from typing import Any

from homeassistant.components.automation.config import PLATFORM_SCHEMA
from homeassistant.components.script import config as script_config
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.script import SCRIPT_MODE_CHOICES
from homeassistant.helpers.selector import SELECTORS

from .input_schema import core_validator, input_schema


def _properties(validator: Any) -> dict[str, Any]:
    """Only field names are sent to the editor."""
    schema = input_schema(validator)
    return schema["properties"] if schema and "properties" in schema else {}


def _choose_fields() -> list[str]:
    """Home Assistant wraps a choice's item schema in a list validator."""
    schema = getattr(
        cv.ACTION_TYPE_SCHEMAS.get(cv.SCRIPT_ACTION_CHOOSE), "schema", None
    )
    if not isinstance(schema, dict):
        return []
    validate = schema.get("choose")
    if not inspect.isfunction(validate):
        return []
    item = inspect.getclosurevars(validate).nonlocals.get("item_schema")
    return list(_properties(item)) if item is not None else []


def _script_fields() -> list[str]:
    """Read the schema shared by all user-defined script fields."""
    # Home Assistant Core 2027.1 checks the fields with a schema of their own.
    # Before, they are part of the schema of the script. The fallback can go
    # once Spook requires Core 2027.1 or later.
    validator = getattr(
        script_config, "_SCRIPT_FIELDS_SCHEMA", script_config.SCRIPT_ENTITY_SCHEMA
    )
    schema = getattr(validator, "schema", None)
    if not isinstance(schema, dict):
        return []
    fields = schema.get("fields")
    return list(_properties(fields.get(cv.string))) if isinstance(fields, dict) else []


def editor_structure() -> dict[str, Any]:
    """Describe managed roots and action siblings without validating a draft."""
    automation = _properties(PLATFORM_SCHEMA)
    # Managed documents store their ID separately. hide_entity is deprecated.
    automation.pop("id", None)
    automation.pop("hide_entity", None)

    fields = {
        kind: _properties(core_validator(validator))
        for kind, validator in cv.ACTION_TYPE_SCHEMAS.items()
    }
    # The condition dispatcher selects a validator after reading the condition.
    fields[cv.SCRIPT_ACTION_CHECK_CONDITION] = _properties(cv.CONDITION_BASE_SCHEMA)
    actions = {}
    for key, kind in cv.ACTIONS_MAP.items():
        if key in {"service", "service_template"}:
            continue
        omitted = {key, "service_template", "data_template", "event_data_template"}
        if kind == cv.SCRIPT_ACTION_CALL_SERVICE:
            omitted.add("entity_id")
        actions[key] = [name for name in fields.get(kind, {}) if name not in omitted]

    repeat = fields.get(cv.SCRIPT_ACTION_REPEAT, {}).get("repeat", {})
    return {
        "automation": list(automation),
        "script": list(_properties(script_config.SCRIPT_ENTITY_SCHEMA)),
        "field": _script_fields(),
        "selectors": {
            name: list(_properties(getattr(selector, "CONFIG_SCHEMA", None)))
            for name, selector in SELECTORS.items()
        },
        "actions": actions,
        "repeat": list(repeat.get("properties", {})),
        "choose": _choose_fields(),
        "modes": list(SCRIPT_MODE_CHOICES),
    }
