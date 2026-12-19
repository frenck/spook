"""Operator-selected YAML over a negotiated admin socket."""

from __future__ import annotations

import json
from typing import TYPE_CHECKING

import pytest

from tests.ectoplasms.spook.websocket.editor.requests import CHECK, ask

if TYPE_CHECKING:
    from pathlib import Path

    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("editor_home")

_LIST = {"type": "spook/editor/shared_yaml"}
_PATH = "themes/hall.yaml"
_READ = {**_LIST, "path": _PATH}


async def test_explicit_grant(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, tmp_path: Path
) -> None:
    """Listing, fresh reads and revocation without restarting the integration."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    path = tmp_path / _PATH
    path.parent.mkdir(exist_ok=True)
    raw = "# Evening\r\nHall:\r\n  primary-color: '#abcdef'\r\n"
    path.write_bytes(raw.encode())
    assert (await ask(client, _LIST))["result"] == {"files": None}
    refused = (await ask(client, _READ))["error"]
    assert refused["code"] == "not_found"
    grant = tmp_path / "spook-editor.json"
    grant.write_text(json.dumps({"files": [_PATH]}))
    assert (await ask(client, _LIST))["result"] == {"files": [_PATH]}
    assert (await ask(client, _READ))["result"] == {"text": raw}
    for other in ("themes/other.yaml", "configuration.yaml", "themes/../secrets.yaml"):
        assert (await ask(client, {**_LIST, "path": other}))["error"] == refused
    path.write_text("Hall:\n  password: private\n")
    assert (await ask(client, _READ))["error"] == refused
    path.write_text("Hall: !include private.yaml")
    assert (await ask(client, _READ))["error"] == refused
    path.write_text("Hall: {}")
    assert (await ask(client, _READ))["result"] == {"text": "Hall: {}"}
    grant.unlink()
    assert (await ask(client, _READ))["error"] == refused
    assert path.read_text() == "Hall: {}"


async def test_no_write_command(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Extra fields cannot turn an editor read into a write."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    response = await ask(client, {**_READ, "text": "Hall: {}"})
    assert response["error"]["code"] == "invalid_format"
