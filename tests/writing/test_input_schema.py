"""The editor gets input structure without defaults or secret values."""

from __future__ import annotations

from typing import TYPE_CHECKING
from unittest.mock import patch

import probatio
import pytest

from homeassistant.components.light import LIGHT_TURN_ON_SCHEMA
from homeassistant.setup import async_setup_component

from custom_components.spook.writing.input_schema import input_schema

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


async def test_registered_light(hass: HomeAssistant) -> None:
    """Keep the closed mapping through the registered light service wrappers."""
    assert await async_setup_component(hass, "light", {})
    service = hass.services.async_services_for_domain("light")["turn_on"]
    schema = await hass.async_add_executor_job(input_schema, service.schema)
    assert schema
    assert schema["additionalProperties"] is False
    pairs = schema["allOf"][-1]["not"]["anyOf"]
    assert any(
        set(pair["required"]) == {"brightness", "brightness_pct"} for pair in pairs
    )
    assert {"entity_id", "brightness_pct", "rgb_color"} <= schema["properties"].keys()


@pytest.mark.parametrize(
    "validator",
    [
        probatio.Schema({"name": str}, extra=probatio.ALLOW_EXTRA),
        probatio.Schema({"name": str}, extra=probatio.REMOVE_EXTRA),
        probatio.Schema({"name": str, str: int}),
        probatio.Schema({"name": str, probatio.Match("^custom_"): str}),
    ],
)
def test_open(validator: probatio.Schema) -> None:
    """Known properties do not imply that other keys are forbidden."""
    schema = input_schema(validator)
    assert schema
    assert "additionalProperties" not in schema


@pytest.mark.parametrize(
    "fields",
    [
        {"properties": {"name": {}}, "patternProperties": {"^custom_": {}}},
        {"properties": {"name": {}, 1: {}}},
        {"properties": {"name": {}}, "additionalProperties": None},
    ],
)
def test_incomplete(fields: dict[str, object]) -> None:
    """A filtered or incomplete set of names cannot exclude other keys."""
    node = {"type": "object", "additionalProperties": False, **fields}
    with patch("probatio.to_json_schema", return_value=node):
        assert input_schema(dict) == {"type": "object", "properties": {"name": {}}}


def test_light() -> None:
    """Keep useful constraints even when a sibling validator is opaque."""
    schema = input_schema(LIGHT_TURN_ON_SCHEMA)
    assert schema
    fields = schema["properties"]
    assert fields["brightness_pct"] == {"type": "number", "minimum": 0, "maximum": 100}
    assert fields["rgb_color"]["prefixItems"][0] == {
        "type": "integer",
        "minimum": 0,
        "maximum": 255,
    }


def test_nested_fields() -> None:
    """Only return structural hints for nested and secret fields."""
    schema = input_schema(
        probatio.Schema(
            {
                "rows": [
                    {
                        probatio.Optional(
                            "name", default="private", description="private"
                        ): str,
                        probatio.Secret("token"): probatio.In(["private"]),
                        "mode": probatio.Any("on", "off"),
                    }
                ],
            }
        )
    )
    assert schema
    assert "private" not in str(schema)
    assert schema["properties"]["rows"]["items"]["additionalProperties"] is False
    fields = schema["properties"]["rows"]["items"]["properties"]
    assert fields["token"] == {}
    assert fields["name"] == {"type": "string"}
    assert fields["mode"] == {"anyOf": [{"const": "on"}, {"const": "off"}]}


def test_unavailable() -> None:
    """An oversized, opaque or failing schema provides no hints."""
    assert input_schema(probatio.In(["a" * 65537])) is None
    assert input_schema(lambda value: value) is None
    with patch("probatio.to_json_schema", side_effect=RuntimeError):
        assert input_schema(str) is None


def test_conditional_exclusions() -> None:
    """Dropping a constraint inside a negation could invent a conflict."""
    node = {
        "type": "object",
        "properties": {"a": {}, "b": {}},
        "allOf": [
            {"not": {"required": ["a", "b"], "if": {"const": "private"}}},
            {"not": {"anyOf": [{"required": ["a", "unknown"]}]}},
        ],
    }
    with patch("probatio.to_json_schema", return_value=node):
        schema = input_schema(dict)
    assert schema
    assert schema["allOf"] == [{}, {}]
