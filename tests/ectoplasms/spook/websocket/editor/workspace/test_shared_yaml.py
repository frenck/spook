"""Operator-selected YAML over a negotiated admin socket."""

from __future__ import annotations

from hashlib import sha256
import json
import threading
from typing import TYPE_CHECKING
from unittest.mock import patch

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


async def test_validation_reuse(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, tmp_path: Path
) -> None:
    """Reuse a successful screen only for identical content under the same policy."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    template = "custom_templates/hall.jinja"
    workspace = {**_READ, "workspace": True}
    grant = tmp_path / "spook-workspace.json"
    grant.write_text(json.dumps({"files": [_PATH, template]}))
    (tmp_path / "spook-editor.json").write_text(json.dumps({"files": [_PATH]}))
    raw = "Hall: !include reused.yaml"
    for path in (_PATH, template):
        (tmp_path / path).parent.mkdir(exist_ok=True)
        (tmp_path / path).write_text(raw)
    with patch.object(
        shared_yaml, "safe_to_share", wraps=shared_yaml.safe_to_share
    ) as screen:
        for _ in range(2):
            assert (await ask(client, workspace))["result"] == {"text": raw}
        screen.assert_called_once_with(raw, workspace=True, jinja=False)
        screen.reset_mock()
        assert (await ask(client, _READ))["error"]["code"] == "not_found"
        screen.assert_called_once_with(raw, workspace=False, jinja=False)
        screen.reset_mock()
        assert (await ask(client, {**workspace, "path": template}))["result"] == {
            "text": raw
        }
        screen.assert_called_once_with(raw, workspace=True, jinja=True)
        screen.reset_mock()
        (tmp_path / _PATH).write_text("password: sensitive")
        assert (await ask(client, workspace))["error"]["code"] == "not_found"
        (tmp_path / _PATH).write_text(raw)
        grant.unlink()
        assert (await ask(client, workspace))["error"]["code"] == "not_found"
        screen.assert_called_once_with(
            "password: sensitive", workspace=True, jinja=False
        )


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


async def test_configuration_workspace(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, tmp_path: Path
) -> None:
    """A distinct opt-in exposes actual source, never the resolved includes."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    listing = {**_LIST, "workspace": True}
    name = "configuration.yaml"
    read = {**listing, "path": name}
    manifest = tmp_path / "spook-workspace.json"
    raw = (
        "# Original\r\nscript: !include scripts.yaml\nhttp:\n  password: !secret abc\n"
    )
    (tmp_path / name).write_bytes(raw.encode())
    assert (await ask(client, listing))["result"] == {"files": None, "missing": True}
    paths = [name, "packages/porch.yaml"]
    manifest.write_text(json.dumps({"files": paths}))
    assert (await ask(client, listing))["result"] == {"files": paths}
    watch = {**listing, "include_revisions": True}
    snapshot = (await ask(client, watch))["result"]
    assert snapshot["files"] == paths
    assert list(snapshot["file_revisions"]) == [name]
    assert (await ask(client, watch))["result"] == snapshot
    assert (await ask(client, read))["result"] == {"text": raw}
    assert (await ask(client, {**_LIST, "path": name}))["error"]["code"] == "not_found"
    assert (await ask(client, {**listing, "path": "scripts.yaml"}))["error"][
        "code"
    ] == "not_found"
    (tmp_path / name).write_text("password: sensitive")
    assert (await ask(client, watch))["result"]["file_revisions"][name] != snapshot[
        "file_revisions"
    ][name]
    assert (await ask(client, read))["error"]["code"] == "not_found"
    (tmp_path / name).write_bytes(raw.encode())
    for bad in [
        "secrets.yaml",
        ".storage/auth",
        "packages/../configuration.yaml",
        "custom_components/a.yaml",
        "packages/secrets.yaml",
        "home-assistant_v2.db",
    ]:
        manifest.write_text(json.dumps({"files": [name, bad]}))
        assert (await ask(client, listing))["result"] == {"files": None}
    manifest.unlink()
    assert (await ask(client, read))["error"]["code"] == "not_found"


async def test_workspace_writes(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, tmp_path: Path
) -> None:
    """Save exact bytes only under a current write grant and matching revision."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    listing = {**_LIST, "workspace": True}
    name = "packages/porch.yaml"
    file = tmp_path / name
    file.parent.mkdir(exist_ok=True)
    file.write_bytes(b"# Original\r\nlight: []\r\n")
    mode = 0o640
    file.chmod(mode)
    manifest = tmp_path / "spook-workspace.json"
    manifest.write_text(json.dumps({"files": [name]}))
    text = "# Updated\r\nlight: []\r\n"
    save = {"text": text, "revision": sha256(file.read_bytes()).hexdigest()}
    request = {**listing, "path": name, "save": save}
    assert (await ask(client, request))["error"]["code"] == "not_editable"
    grants = {"files": [name], "writable": [name]}
    manifest.write_text(json.dumps(grants))
    assert (await ask(client, listing))["result"] == grants
    assert (await ask(client, {**request, "workspace": False}))["error"][
        "code"
    ] == "invalid_format"
    for bad in ["bad: [}", "password: private", "   "]:
        assert (await ask(client, {**request, "save": {**save, "text": bad}}))["error"][
            "code"
        ] == "not_editable"
    assert (await ask(client, request))["result"] == {
        "revision": sha256(text.encode()).hexdigest()
    }
    assert file.read_bytes() == text.encode()
    assert file.stat().st_mode & 0o777 == mode
    clear = {"text": "", "revision": sha256(text.encode()).hexdigest()}
    assert (await ask(client, {**request, "save": clear}))["result"] == {
        "revision": sha256(b"").hexdigest()
    }
    assert file.read_bytes() == b""
    file.write_text("external: true")
    assert (await ask(client, request))["error"]["code"] == "conflict"
    manifest.unlink()
    assert not (await ask(client, request))["success"]
    assert file.read_text() == "external: true"
    assert list(file.parent.iterdir()) == [file]


_SOURCE = "packages/item.yaml"
_TARGET = "packages/moved.yaml"


async def test_manage_directory(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, tmp_path: Path
) -> None:
    """Create, edit, rename and delete only in explicitly managed directories."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    listing = {**_LIST, "workspace": True}
    directory = tmp_path / "packages"
    directory.mkdir(exist_ok=True)
    (directory / "secrets.yaml").write_text("private: true")
    (directory / "nested").mkdir()
    (directory / "nested/test.yaml").write_text("private: true")
    (directory / "linked.yaml").symlink_to(directory / "secrets.yaml")
    manifest = tmp_path / "spook-workspace.json"
    grants = {"files": [], "managed_directories": ["packages"]}
    manifest.write_text(json.dumps(grants))
    assert (await ask(client, listing))["result"] == grants
    create = {**listing, "path": _SOURCE, "change": {"create": ""}}
    for invalid in (
        "packages/secrets.yaml",
        "packages/../config.yaml",
        "packages/nested/test.yaml",
        "configuration.yaml",
        "packages/.private.yaml",
        "packages/linked.yaml",
    ):
        assert not (await ask(client, {**create, "path": invalid}))["success"]
    assert not (
        await ask(client, {**create, "change": {"create": "password: secret"}})
    )["success"]
    result = (await ask(client, create))["result"]
    assert result == {"revision": sha256(b"").hexdigest()}
    assert (await ask(client, create))["error"]["code"] == "conflict"
    assert (await ask(client, {**listing, "path": _SOURCE}))["result"] == {"text": ""}
    assert (await ask(client, listing))["result"] == {
        **grants,
        "files": [_SOURCE],
        "writable": [_SOURCE],
    }
    data = "light: []\n"
    saved = (
        await ask(
            client, {**listing, "path": _SOURCE, "save": {**result, "text": data}}
        )
    )["result"]
    rename = {**listing, "path": _SOURCE, "change": {**saved, "rename": _TARGET}}
    (tmp_path / _TARGET).write_text("keep: true")
    assert (await ask(client, rename))["error"]["code"] == "conflict"
    assert (tmp_path / _TARGET).read_text() == "keep: true"
    (tmp_path / _TARGET).unlink()
    assert (await ask(client, rename))["result"] == saved
    assert not (tmp_path / _SOURCE).exists()
    assert (tmp_path / _TARGET).read_text() == data
    remove = {**listing, "path": _TARGET, "change": {**saved, "delete": True}}
    assert (await ask(client, {**remove, "change": {**result, "delete": True}}))[
        "error"
    ]["code"] == "conflict"
    manifest.write_text(json.dumps({"files": [_TARGET], "writable": [_TARGET]}))
    assert (await ask(client, remove))["error"]["code"] == "not_editable"
    manifest.write_text(json.dumps(grants))
    assert (await ask(client, remove))["result"] == saved
    assert not (tmp_path / _TARGET).exists()


async def test_nested_folders(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, tmp_path: Path
) -> None:
    """Only folders created below a grant are manageable, never recursively."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    listing = {**_LIST, "workspace": True}
    directory = tmp_path / "packages"
    directory.mkdir(exist_ok=True)
    (directory / "existing").mkdir()
    (tmp_path / "spook-workspace.json").write_text(
        json.dumps({"files": [], "managed_directories": ["packages"]})
    )
    path = "packages/room"
    create = {**listing, "path": path, "change": {"mkdir": True}}
    for invalid in (
        "packages/existing",
        "packages/.hidden",
        "packages/../room",
        "packages/secret.yaml",
        "packages/existing/new",
        "themes/room",
    ):
        assert not (await ask(client, {**create, "path": invalid}))["success"]
    revision = (await ask(client, create))["result"]["revision"]
    assert (await ask(client, listing))["result"]["created_directories"] == {
        path: revision
    }
    remove = {**listing, "path": path, "change": {"rmdir": True, "revision": revision}}
    data = {"create": "light: []"}
    file = path + "/test.yaml"
    saved = (await ask(client, {**listing, "path": file, "change": data}))["result"]
    assert not (await ask(client, remove))["success"]
    assert (
        await ask(
            client, {**listing, "path": file, "change": {**saved, "rename": _TARGET}}
        )
    )["success"]
    assert (tmp_path / _TARGET).read_text() == data["create"]
    assert (await ask(client, remove))["success"]
    assert not (tmp_path / path).exists()
    assert (await ask(client, create))["success"]
    assert (await ask(client, remove))["error"]["code"] == "conflict"
    assert (tmp_path / path).is_dir()


async def test_custom_templates(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, tmp_path: Path
) -> None:
    """A template needs an individual workspace grant for each mode of access."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    path = "custom_templates/lib/light.jinja"
    template = tmp_path / path
    template.parent.mkdir(parents=True)
    source = "{% macro dim() %}{{ 3 + 2 }}{% endmacro %}"
    template.write_text(source)
    grants = tmp_path / "spook-workspace.json"
    read = {**_LIST, "workspace": True, "path": path}
    save = {
        **read,
        "save": {
            "revision": sha256(source.encode()).hexdigest(),
            "text": source + "\n",
        },
    }
    for invalid in (
        {"files": [], "managed_directories": ["custom_templates/lib"]},
        {"files": ["custom_templates/../lib/light.jinja"]},
        {"files": ["packages/light.jinja"]},
        {"files": ["custom_templates/test.yaml"]},
    ):
        grants.write_text(json.dumps(invalid))
        assert (await ask(client, {**_LIST, "workspace": True}))["result"][
            "files"
        ] is None
    grants.write_text(json.dumps({"files": [path]}))
    assert (await ask(client, {**_LIST, "path": path}))["error"]["code"] == "not_found"
    assert (await ask(client, read))["result"]["text"] == source
    assert (await ask(client, save))["error"]["code"] == "not_editable"
    grants.write_text(json.dumps({"files": [path], "writable": [path]}))
    assert (await ask(client, save))["success"]
    assert template.read_text() == source + "\n"
    assert (await ask(client, save))["error"]["code"] == "conflict"
    for content in ("{% set access_token = 'private' %}", "secret: value", "a\u202eb"):
        template.write_text(content)
        assert (await ask(client, read))["error"]["code"] == "not_found"
    template.write_text(source)
    grants.unlink()
    assert (await ask(client, read))["error"]["code"] == "not_found"
