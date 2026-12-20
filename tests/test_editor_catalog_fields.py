"""Check examples of YAML fields extracted from the locked Home Assistant source."""

from __future__ import annotations

import ast
import json

import pytest

from script.editor_catalog import OUTPUT, describe


def test_port_fields() -> None:
    """Keep port constraints and required markers on domain and platform fields."""
    domains = json.loads(OUTPUT.read_text(encoding="utf-8"))["domains"]
    assert domains["http"]["fields"]["server_port"]["type"] == "port"
    fields = domains["light"]["platforms"]["futurenow"]["fields"]
    assert fields["port"] == {"required": True, "type": "port"}


@pytest.mark.parametrize(
    "expression",
    ["probatio.Port", "other.Port()", "probatio.Port(1)", "probatio.Port(min=1)"],
)
def test_unknown_port_validators(expression: str) -> None:
    """Only the unmodified probatio.Port() constructor is known."""
    assert describe(OUTPUT, ast.parse(expression, mode="eval").body) == {}


def test_mqtt_platform_schemas() -> None:
    """Resolve Platform enum keys and follow the manual schemas and their bases."""
    mqtt = json.loads(OUTPUT.read_text(encoding="utf-8"))["domains"]["mqtt"]
    assert mqtt["list"]
    platforms = mqtt["fields"]
    assert all(item["list"] and item["fields"] for item in platforms.values())
    sensor = platforms["sensor"]["fields"]
    assert sensor["state_topic"]["required"]
    assert sensor["force_update"]["type"] == "boolean"
    assert sensor["value_template"]["type"] == "template"
    assert "unique_id" in sensor
    assert "command_topic" not in sensor
    assert platforms["switch"]["fields"]["command_topic"]["required"]
    assert platforms["camera"]["fields"]["topic"]["required"]
    assert platforms["image"]["fields"]["image_encoding"]["options"] == ["b64", "raw"]


def test_mqtt_variants() -> None:
    """Do not impose a single light schema or infrared direction on all devices."""
    platforms = json.loads(OUTPUT.read_text(encoding="utf-8"))["domains"]["mqtt"][
        "fields"
    ]
    light = platforms["light"]
    assert light["fields"]["command_topic"]["required"]
    assert "brightness_command_topic" not in light["fields"]
    assert not light.get("closed")
    infrared = platforms["infrared"]["fields"]
    assert infrared["schema"]["required"]
    assert "state_topic" not in infrared
    assert "command_topic" not in infrared


def test_legacy_fields() -> None:
    """Distinguish readable deprecated keys from removal-only integration stubs."""
    domains = json.loads(OUTPUT.read_text(encoding="utf-8"))["domains"]
    assert "konnected" not in domains
    assert "tplink_lte" not in domains
    assert domains["http"]["fields"]["base_url"]["deprecated"]
    recorder = domains["recorder"]["fields"]
    assert recorder["purge_interval"]["deprecated"]
    assert recorder["db_integrity_check"]["deprecated"]
    assert "deprecated" not in recorder["auto_purge"]
    assert domains["switch"]["platforms"]["broadlink"]["fields"]["host"]["deprecated"]
