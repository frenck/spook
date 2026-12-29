"""Structural hints for editors from the home's Probatio validators."""

from __future__ import annotations

import inspect
import json
from typing import Any, Final

import probatio

from homeassistant.helpers import config_validation as cv

_MAX_DEPTH: Final = 16
_MAX_BYTES: Final = 64 * 1024
_BOUNDS: Final = {
    "minimum",
    "maximum",
    "exclusiveMinimum",
    "exclusiveMaximum",
    "minItems",
    "maxItems",
    "minLength",
    "maxLength",
}


def _object_fields(node: dict[str, Any], depth: int) -> dict[str, Any]:
    """Keep a closed mapping only when all its accepted names survive."""
    properties = {
        name: _structure(child, depth + 1)
        for name, child in node["properties"].items()
        if isinstance(name, str)
    }
    # Probatio uses schema-valued additionalProperties for dynamic keys.
    if (
        node.get("type") == "object"
        and node.get("additionalProperties") is False
        and "patternProperties" not in node
        and len(properties) == len(node["properties"])
    ):
        return {"properties": properties, "additionalProperties": False}
    return {"properties": properties}


def _exclusions(schema: dict[str, Any]) -> list[dict[str, Any]]:
    """Only keep unconditional exclusions between known field names."""
    properties = schema.get("properties", {})
    pairs = []
    for clause in schema.get("allOf", []):
        excluded = clause.get("not")
        if clause.get("writeOnly") or not isinstance(excluded, dict):
            continue
        choices = excluded["anyOf"] if excluded.keys() == {"anyOf"} else [excluded]
        for choice in choices:
            if choice.keys() != {"required"}:
                continue
            match choice["required"]:
                case [str() as first, str() as second] if (
                    first in properties and second in properties
                ):
                    pairs.append({"required": [first, second]})
    return pairs


def _structure(node: dict[str, Any], depth: int) -> dict[str, Any]:
    """Keep structural keywords only, dropping annotations and private values."""
    if depth >= _MAX_DEPTH or node.get("writeOnly"):
        return {}
    result = {key: value for key, value in node.items() if key in _BOUNDS}
    if "type" in node:
        result["type"] = node["type"]
    if "properties" in node:
        result.update(_object_fields(node, depth))
    if "required" in node:
        result["required"] = node["required"]
    if isinstance(node.get("items"), dict):
        result["items"] = _structure(node["items"], depth + 1)
    for key in ("prefixItems", "anyOf", "allOf", "oneOf"):
        if key in node:
            result[key] = [_structure(child, depth + 1) for child in node[key]]
    if "enum" in node and all(
        isinstance(value, str | int | float | None) for value in node["enum"]
    ):
        result["enum"] = node["enum"]
    if "const" in node and isinstance(node["const"], str | int | float | None):
        result["const"] = node["const"]
    return result


def core_validator(validator: Any) -> Any:
    """Return the schema behind a validator that Home Assistant wrote as a function.

    Home Assistant 2027.1 wraps some schemas in a function, to point at the key
    that was written or to leave the draft as it is. Such a function names one
    schema. With more of them it chooses, so there is no single one to describe.
    """
    if not inspect.isfunction(validator):
        return validator
    schemas = [
        value
        for value in inspect.getclosurevars(validator).globals.values()
        if isinstance(value, probatio.Schema | probatio.All)
    ]
    return schemas[0] if len(schemas) == 1 else validator


def _prepares_input(validator: Any) -> bool:
    """Tell if an integration's own function gets the input before the schema does.

    Such a function can move or rename fields, so the schema behind it doesn't say
    what may be written. For example, `media_player.play_media` accepts `media` and
    unpacks it into the two fields that its schema requires. Home Assistant's own
    helpers in that place check which keys are there.
    """
    while isinstance(validator, probatio.All):
        validator = validator.validators[0]
    return inspect.isfunction(validator) and validator.__module__ != cv.__name__


def input_schema(validator: Any) -> dict[str, Any] | None:
    """Export one validator off the event loop, tolerating custom integrations."""
    try:
        raw = probatio.to_json_schema(validator)
        if _prepares_input(validator):
            raw.pop("required", None)
            raw.pop("additionalProperties", None)
        schema = _structure(raw, 0)
        if "allOf" in schema and (pairs := _exclusions(raw)):
            schema["allOf"] = [clause for clause in schema["allOf"] if clause]
            schema["allOf"].append({"not": {"anyOf": pairs}})
        if schema and len(json.dumps(schema, allow_nan=False)) <= _MAX_BYTES:
            return schema
    except Exception:  # noqa: BLE001  # pylint: disable=broad-exception-caught
        # A validator's default factory can raise during Probatio conversion.
        return None
    return None
