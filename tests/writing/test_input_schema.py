"""The editor gets input structure without defaults or secret values."""

from __future__ import annotations

from unittest.mock import patch

import probatio

from homeassistant.components.light import LIGHT_TURN_ON_SCHEMA

from custom_components.spook.writing.input_schema import input_schema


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
