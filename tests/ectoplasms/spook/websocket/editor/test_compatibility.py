"""The editor and Spook use the same examples to check compatibility."""

from __future__ import annotations

import json
from typing import TYPE_CHECKING, Any

import pytest

from homeassistant.components import websocket_api

from custom_components.spook.const import SPOOK_ROOT
from custom_components.spook.ectoplasms.spook.websocket.editor import (
    compatibility as editor_compatibility,
)

from tests.bare_spook_helpers import bare_spook

if TYPE_CHECKING:
    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.core import HomeAssistant

CASES = json.loads((SPOOK_ROOT.parents[1] / "tests/fixtures/editor.json").read_text())
VERSION = json.loads((SPOOK_ROOT / "manifest.json").read_text())["version"]
MINIMUM = json.loads((SPOOK_ROOT.parents[1] / "hacs.json").read_text())["homeassistant"]
REQUEST = {
    "type": "spook/editor/compatibility",
    "version": "1.2.3",
    "protocol_min": 1,
    "protocol_max": 1,
}


@pytest.fixture(autouse=True)
async def set_up_spook(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch, skip_dependency_setup: None
) -> None:
    """Load Spook for its websocket commands."""
    _ = skip_dependency_setup
    await bare_spook(hass, monkeypatch)()


@pytest.mark.parametrize("case", CASES, ids=[case["name"] for case in CASES])
async def test_compatibility(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
    monkeypatch: pytest.MonkeyPatch,
    case: dict[str, Any],
) -> None:
    """Check the wire response, including Home Assistant's permission check."""
    monkeypatch.setattr(editor_compatibility, "ha_version", case["homeassistant"])
    client = (
        await hass_ws_client(hass)
        if case["admin"]
        else await hass_ws_client(hass, hass_read_only_access_token)
    )
    await client.send_json_auto_id(
        {
            **REQUEST,
            "protocol_min": case["protocol_min"],
            "protocol_max": case["protocol_max"],
        }
    )
    response = await client.receive_json()
    if not case["admin"]:
        assert not response["success"]
        assert response["error"]["code"] == case["reason"]
        return

    assert response["success"]
    assert response["result"] == {
        "version": VERSION,
        "protocol_min": 1,
        "protocol_max": 1,
        "homeassistant_min": MINIMUM,
        "protocol": case["protocol"],
        "reason": case["reason"],
        "capabilities": []
        if case["reason"]
        else [
            "editor.categories",
            "editor.files",
            "editor.ownership",
            "editor.search",
            "editor.audit",
            "editor.validate",
            "automation.categories",
            "automation.open",
            "automation.create",
            "automation.save",
            "automation.delete",
            "script.open",
            "script.create",
            "script.save",
            "script.delete",
            "scene.open",
            "scene.create",
            "scene.save",
            "scene.delete",
            "dashboard.open",
            "dashboard.routes",
            "dashboard.sources",
            "dashboard.create",
            "dashboard.save",
            "dashboard.rename",
            "dashboard.icon",
            "editor.edit_category",
            "dashboard.delete",
            "mdi.paths",
            "template.check",
            "template.format",
            "template.functions",
            "action.schema",
            "platform.schema",
            "yaml.structure",
            "entity.runs",
            "linked.runs",
            "linked.run_summary",
            "recent.runs",
            "run.ending",
            "entity.why",
            "automation.why_not",
            "editor.dry_run",
            "editor.run_now",
            "editor.find",
            "editor.esphome",
            "debug.scope",
            "target.registry",
            "icons.catalog",
            "editor.notes",
            "editor.create_helper",
            "editor.helper_hints",
            "editor.fill_in_blueprint",
            "editor.addresses",
            "editor.handoff",
            "editor.web_handoff",
            "editor.search_scenes",
            "editor.change_category",
            "editor.change_icon",
            "editor.change_labels",
            "editor.ignored",
            "xray.browse",
            "editor.folder",
            "editor.inspect",
            "editor.reveal",
            "script.inspect",
            "editor.preview_dashboard",
        ],
    }


async def test_old_client(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A future Spook that drops protocol one asks this editor to update."""
    monkeypatch.setitem(editor_compatibility.CONTRACT, "protocol_min", 2)
    monkeypatch.setitem(editor_compatibility.CONTRACT, "protocol_max", 2)
    client = await hass_ws_client(hass)
    await client.send_json_auto_id(REQUEST.copy())
    response = await client.receive_json()
    assert response["success"]
    assert response["result"]["reason"] == "client_too_old"
    assert response["result"]["protocol"] is None


@pytest.mark.parametrize(
    "invalid",
    [
        {"protocol_min": 0},
        {"protocol_max": True},
        {"protocol_min": "1"},
        {"protocol_max": 1.5},
        {"protocol_min": 2},
        {"version": ""},
    ],
)
async def test_invalid_request(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, invalid: dict[str, Any]
) -> None:
    """Refuse malformed ranges before selecting a protocol."""
    client = await hass_ws_client(hass)
    await client.send_json_auto_id({**REQUEST, **invalid})
    response = await client.receive_json()
    assert not response["success"]
    assert response["error"]["code"] == websocket_api.ERR_INVALID_FORMAT
