"""Creating and duplicating managed documents."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any
from unittest.mock import patch

import pytest

from homeassistant.exceptions import HomeAssistantError

from custom_components.spook.writing import config_writing

from tests.ectoplasms.spook.websocket.editor.requests import (
    CHECK,
    CREATE_AUTOMATION,
    CREATE_SCRIPT,
    OPEN_AUTOMATION,
    OPEN_SCRIPT,
    SAVE_AUTOMATION,
    SAVE_SCRIPT,
    ask,
)

if TYPE_CHECKING:
    from pathlib import Path

    from pytest_homeassistant.typing import MockHAClientWebSocket, WebSocketGenerator

    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("editor_home")


@pytest.mark.parametrize(
    ("command", "opener", "entity_id"),
    [
        (CREATE_AUTOMATION, OPEN_AUTOMATION, "automation.my_copy"),
        (CREATE_SCRIPT, OPEN_SCRIPT, "script.my_copy"),
    ],
)
async def test_create(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    command: dict[str, Any],
    opener: dict[str, Any],
    entity_id: str,
) -> None:
    """A new item opens with the returned identity and revision."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    created = (await ask(client, command))["result"]
    assert created["loaded"]
    assert created["entity_id"] == entity_id
    opened = (await ask(client, {**opener, "entity_id": entity_id}))["result"]
    assert opened["key"] == created["key"]
    assert opened["revision"] == created["revision"]
    assert opened["config"] == command["config"]


@pytest.mark.parametrize("initial_state", [None, True, False])
async def test_duplicate_automation(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    *,
    initial_state: bool | None,
) -> None:
    """Give the copy a fresh ID and preserve the requested startup behavior."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    source = (await ask(client, OPEN_AUTOMATION))["result"]
    draft = {**source["config"], "alias": "Hallway copy"}
    if initial_state is not None:
        draft["initial_state"] = initial_state
    result = (await ask(client, {**CREATE_AUTOMATION, "config": draft}))["result"]
    assert result["key"] != source["key"]
    assert result["loaded"]
    assert hass.states.is_state(
        result["entity_id"], "off" if initial_state is False else "on"
    )
    opened = await ask(client, {**OPEN_AUTOMATION, "entity_id": result["entity_id"]})
    assert opened["result"]["config"] == draft
    assert (await ask(client, OPEN_AUTOMATION))["result"] == source


@pytest.fixture(name="installed_blueprint")
def fixture_installed_blueprint(tmp_path: Path, domain: str) -> str:
    """Install a blueprint with a required action and a text selector."""
    folder = tmp_path / "blueprints" / domain / "test"
    folder.mkdir(parents=True, exist_ok=True)
    automation = domain == "automation"
    body = (
        "initial_state: false\ntriggers: [{trigger: state, entity_id: light.hall}]\nactions:"
        if automation
        else "sequence:"
    )
    (folder / "example.yaml").write_text(f"""
blueprint:
  name: Example
  domain: {domain}
  input:
    operation:
      name: Action
    message:
      name: Message
      selector:
        text: {{}}
    checks:
      default: []
      selector:
        condition: {{}}
{body}
  - if: !input checks
    then: []
  - action: !input operation
    data:
      message: !input message
""")
    return "test/example.yaml"


@pytest.mark.parametrize(
    ("domain", "initial_state"),
    [
        ("automation", None),
        ("automation", True),
        ("automation", False),
        ("script", None),
    ],
)
async def test_create_from_blueprint(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    installed_blueprint: str,
    domain: str,
    *,
    initial_state: bool | None,
) -> None:
    """Save only the instance, with no private inputs in the create response."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    automation = domain == "automation"
    command = CREATE_AUTOMATION if automation else CREATE_SCRIPT
    opener = OPEN_AUTOMATION if automation else OPEN_SCRIPT
    inputs = {"operation": "notify.send_message", "message": "private-value"}
    instance = {"path": installed_blueprint, "input": inputs}
    config: dict[str, Any] = {"alias": "My instance", "use_blueprint": instance}
    if initial_state is not None:
        config["initial_state"] = initial_state

    created = await ask(client, {**command, "config": config})
    assert created["success"], created
    assert "private-value" not in str(created)
    result = created["result"]
    assert result["loaded"]
    assert result["entity_id"] == f"{domain}.my_instance"
    assert hass.states.is_state(result["entity_id"], "on" if initial_state else "off")
    opened = await ask(client, {**opener, "entity_id": result["entity_id"]})
    assert opened["result"]["revision"] == result["revision"]
    assert opened["result"]["config"] == config


@pytest.fixture(name="blueprint_request", params=["create", "save"])
async def fixture_blueprint_request(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    installed_blueprint: str,
    domain: str,
    request: pytest.FixtureRequest,
) -> tuple[MockHAClientWebSocket, dict[str, Any]]:
    """Submit the same instance through both creation and editing."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    inputs = {"operation": "notify.send_message", "message": "private-value"}
    config: dict[str, Any] = {
        "alias": "My instance",
        "use_blueprint": {"path": installed_blueprint, "input": inputs},
    }
    automation = domain == "automation"
    if automation:
        config["initial_state"] = False
    if request.param == "create":
        command = CREATE_AUTOMATION if automation else CREATE_SCRIPT
        return client, {**command, "config": config}

    opener = OPEN_AUTOMATION if automation else OPEN_SCRIPT
    opened = (await ask(client, opener))["result"]
    save = SAVE_AUTOMATION if automation else SAVE_SCRIPT
    return client, {**save, "revision": opened["revision"], "config": config}


@pytest.mark.parametrize("domain", ["automation", "script"])
async def test_invalid_blueprint_inputs(
    blueprint_request: tuple[MockHAClientWebSocket, dict[str, Any]],
    tmp_path: Path,
    domain: str,
) -> None:
    """Reject missing, invalid, unknown and mistyped inputs before saving."""
    client, request = blueprint_request
    instance = request["config"]["use_blueprint"]
    inputs = instance["input"]
    storage = tmp_path / f"{domain}s.yaml"
    before = storage.read_bytes()
    for invalid in (
        {"message": "private-value"},
        {**inputs, "operation": "private-value"},
        {**inputs, "unknown": "private-value"},
        {**inputs, "message": ["private-value"]},
        {**inputs, "checks": [{"condition": "state", "state": "private-value"}]},
    ):
        instance["input"] = invalid
        rejected = await ask(client, request)
        assert not rejected["success"], rejected
        assert rejected["error"]["code"] == "invalid_config"
        assert "private-value" not in str(rejected)
        assert storage.read_bytes() == before


@pytest.mark.parametrize("domain", ["automation", "script"])
async def test_blueprint_reload_error(
    blueprint_request: tuple[MockHAClientWebSocket, dict[str, Any]],
) -> None:
    """A failed reload still reports the save without disclosing input values."""
    client, request = blueprint_request
    with patch.object(
        config_writing, "async_reload", side_effect=HomeAssistantError("private-value")
    ):
        result = await ask(client, request)
    assert not result["result"]["loaded"]
    assert result["result"]["load_error"]
    assert "private-value" not in str(result)


@pytest.mark.parametrize("domain", ["automation", "script"])
async def test_legacy_blueprint_inputs(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    tmp_path: Path,
    installed_blueprint: str,
    domain: str,
) -> None:
    """Keep legacy values on unrelated edits, but validate any replacement."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    automation = domain == "automation"
    storage = tmp_path / f"{domain}s.yaml"
    header = "- id: hall" if automation else "hall:"
    storage.write_text(f"""{header}
  alias: Hallway
  use_blueprint:
    path: {installed_blueprint}
    input:
      operation: notify.send_message
      message: [private-value]
      retired: [false]
""")
    opener = OPEN_AUTOMATION if automation else OPEN_SCRIPT
    opened = (await ask(client, opener))["result"]
    config = opened["config"]
    config["alias"] = "Updated"
    request = {
        **(SAVE_AUTOMATION if automation else SAVE_SCRIPT),
        "revision": opened["revision"],
        "config": config,
    }
    result = await ask(client, request)
    assert result["result"]["loaded"]
    assert "private-value" not in str(result)
    request["revision"] = result["result"]["revision"]
    before = storage.read_bytes()
    config["use_blueprint"]["input"]["retired"] = [0]
    assert (await ask(client, request))["error"]["code"] == "invalid_config"
    assert storage.read_bytes() == before


@pytest.mark.parametrize("domain", ["automation", "script"])
async def test_hidden_blueprint_inputs(
    blueprint_request: tuple[MockHAClientWebSocket, dict[str, Any]],
    tmp_path: Path,
    domain: str,
) -> None:
    """Ignore hidden selectors until a change makes the supplied value active."""
    pytest.importorskip("homeassistant.helpers.field_visibility")
    client, request = blueprint_request
    instance = request["config"]["use_blueprint"]
    instance["path"] = "test/visibility.yaml"
    path = tmp_path / "blueprints" / domain / instance["path"]
    body = "triggers: []\nactions:" if domain == "automation" else "sequence:"
    path.write_text(f"""
blueprint:
  name: Visibility
  domain: {domain}
  input:
    show_message:
      default: false
    details:
      visible: {{field: show_message, value: true}}
      input:
        message:
          default: fallback
          selector:
            text: {{}}
{body}
  - action: notify.send_message
    data:
      message: !input message
""")
    instance["input"] = {"message": ["private-value"]}
    saved = await ask(client, request)
    assert saved["result"]["loaded"]
    assert "private-value" not in str(saved)
    storage = tmp_path / f"{domain}s.yaml"
    before = storage.read_bytes()
    instance["input"]["show_message"] = True
    save = {
        **(SAVE_AUTOMATION if domain == "automation" else SAVE_SCRIPT),
        "key": saved["result"].get("key", "hall"),
        "revision": saved["result"]["revision"],
        "config": request["config"],
    }
    rejected = await ask(client, save)
    assert rejected["error"]["code"] == "invalid_config"
    assert "private-value" not in str(rejected)
    assert storage.read_bytes() == before
