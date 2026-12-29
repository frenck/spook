"""The editor gets input structure without defaults or secret values."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any
from unittest.mock import patch

import probatio
import pytest

from homeassistant.components.light import LIGHT_TURN_ON_SCHEMA
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.trigger.entity_trigger import (
    ENTITY_STATE_TRIGGER_SCHEMA_WITH_BEHAVIOR,
)
from homeassistant.setup import async_setup_component

from custom_components.spook.writing.input_schema import core_validator, input_schema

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


def test_wrapped_defaults() -> None:
    """A required marker with a default does not require user input."""
    validator = probatio.All(
        probatio.Schema(
            {
                probatio.Required("name"): str,
                probatio.Required("enabled", default=False): bool,
                probatio.Required("options", default=dict): {},
            }
        ),
        dict,
    )
    assert validator({"name": "hall"}) == {
        "name": "hall",
        "enabled": False,
        "options": {},
    }
    schema = input_schema(validator)
    assert schema
    assert schema["required"] == ["name"]
    assert "default" not in str(schema)


def test_a_function_before_the_schema() -> None:
    """The schema behind it doesn't tell which fields can be written."""

    def unpack(value: dict[str, Any]) -> dict[str, Any]:
        media = value.pop("media", {})
        return value | media

    fields = probatio.Schema({probatio.Required("kind"): str, "volume": int})
    validator = probatio.All(unpack, fields)
    assert validator({"media": {"kind": "music"}}) == {"kind": "music"}
    schema = input_schema(validator)
    assert schema
    assert set(schema["properties"]) == {"kind", "volume"}
    assert "required" not in schema
    assert "additionalProperties" not in schema


def test_a_check_before_the_schema() -> None:
    """Home Assistant's check of the keys leaves the fields as they are."""
    schema = input_schema(
        probatio.All(
            cv.has_at_least_one_key("kind", "volume"),
            probatio.Schema({probatio.Required("kind"): str, "volume": int}),
        )
    )
    assert schema
    assert schema["required"] == ["kind"]
    assert schema["additionalProperties"] is False


def test_alternative_requirements() -> None:
    """Keep each alternative's requirements local to that branch."""
    schema = input_schema(
        probatio.Any(
            {probatio.Required("above"): int},
            {probatio.Required("below"): int},
        )
    )
    assert schema
    assert "required" not in schema
    assert [option["required"] for option in schema["anyOf"]] == [["above"], ["below"]]


def test_state_condition_requirements() -> None:
    """Both state condition branches supply match when the user omits it."""
    for validator in (
        cv.STATE_CONDITION_STATE_SCHEMA,
        cv.STATE_CONDITION_ATTRIBUTE_SCHEMA,
    ):
        row = {"condition": "state", "entity_id": "light.hall", "state": "on"}
        assert validator(row)["match"] == "all"
        schema = input_schema(validator)
        assert schema
        assert set(schema["required"]) == {"condition", "entity_id", "state"}
        assert "match" in schema["properties"]


def test_trigger_options_defaults() -> None:
    """The target is required, while options and their behavior have defaults."""
    validator = ENTITY_STATE_TRIGGER_SCHEMA_WITH_BEHAVIOR
    assert (
        validator({"target": {"entity_id": "light.hall"}})["options"]["behavior"]
        == "each"
    )
    schema = input_schema(validator)
    assert schema
    assert schema["required"] == ["target"]
    options = schema["properties"]["options"]
    assert "behavior" in options["properties"]
    assert "required" not in options


def test_a_function_around_one_schema() -> None:
    """Home Assistant wraps some schemas in a function: look through it."""
    assert core_validator(_one_schema) is _FIRST
    assert core_validator(_FIRST) is _FIRST


def test_a_function_that_chooses() -> None:
    """With two schemas to choose from, neither one is told as the only one."""
    assert core_validator(_two_schemas) is _two_schemas


_FIRST = probatio.Schema({"first": str})
_SECOND = probatio.Schema({"second": str})


def _one_schema(value: Any) -> Any:
    """Check a value, and leave it as it is."""
    _FIRST(value)
    return value


def _two_schemas(value: Any) -> Any:
    """Check a value with the one it looks like."""
    return _FIRST(value) if "first" in value else _SECOND(value)
