"""Structural hints for editors from the home's Probatio validators."""

from __future__ import annotations

import json
from typing import Any, Final

import probatio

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


def input_schema(validator: Any) -> dict[str, Any] | None:
    """Export one validator off the event loop, tolerating custom integrations."""
    try:
        schema = _structure(probatio.to_json_schema(validator), 0)
        if schema and len(json.dumps(schema, allow_nan=False)) <= _MAX_BYTES:
            return schema
    except Exception:  # noqa: BLE001  # pylint: disable=broad-exception-caught
        # A validator's default factory can raise during Probatio conversion.
        return None
    return None
