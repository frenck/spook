"""Operator-selected YAML over a negotiated admin socket."""

from __future__ import annotations

import json
import threading
from typing import TYPE_CHECKING

import pytest

from custom_components.spook.ectoplasms.spook.websocket.editor.workspace import (
    shared_yaml,
)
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


async def test_turns(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A few reads at a time per home, and the session counts again after waiting."""
    lock = threading.Lock()
    running = 0
    most = 0
    calls = 0
    all_turns_taken = threading.Event()
    release = threading.Event()

    def list_slowly(_root: Path) -> list[str]:
        nonlocal running, most, calls
        with lock:
            calls += 1
            running += 1
            most = max(most, running)
            if running == shared_yaml.SHARED_YAML_AT_A_TIME:
                all_turns_taken.set()
        release.wait(5)
        with lock:
            running -= 1
        return [_PATH]

    monkeypatch.setattr(shared_yaml, "list_shared", list_slowly)
    busy = await hass_ws_client(hass)
    waiting = await hass_ws_client(hass)
    await ask(busy, CHECK)
    await ask(waiting, CHECK)

    try:
        for _ in range(shared_yaml.SHARED_YAML_AT_A_TIME + 1):
            await busy.send_json_auto_id(_LIST.copy())
        assert await hass.async_add_executor_job(all_turns_taken.wait, 5)

        # Commands start eagerly, so after the pong this one waits for a turn.
        await waiting.send_json_auto_id(_LIST.copy())
        assert (await ask(waiting, {"type": "ping"}))["type"] == "pong"
        await ask(waiting, CHECK)
    finally:
        release.set()

    results = [await busy.receive_json() for _ in range(3)]
    assert [result["result"] for result in results] == [{"files": [_PATH]}] * 3
    refused = (await waiting.receive_json())["error"]
    assert refused == {
        "code": "negotiation_required",
        "message": "Check editor compatibility again.",
    }
    assert calls == shared_yaml.SHARED_YAML_AT_A_TIME + 1
    assert most == shared_yaml.SHARED_YAML_AT_A_TIME
