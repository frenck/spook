"""The editor negotiates, reads and writes over Home Assistant's WebSocket."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any
from unittest.mock import patch

import pytest

from homeassistant.config import async_hass_config_yaml
from homeassistant.setup import async_setup_component

from custom_components.spook.writing import config_writing

from tests.bare_spook_helpers import bare_spook

if TYPE_CHECKING:
    from pathlib import Path

    from pytest_homeassistant.common import MockUser
    from pytest_homeassistant.typing import MockHAClientWebSocket, WebSocketGenerator

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

CHECK = {
    "type": "spook/editor/compatibility",
    "version": "6.1.1",
    "protocol_min": 1,
    "protocol_max": 1,
}
OPEN = {"type": "spook/editor/open_automation", "entity_id": "automation.hallway"}
SAVE = {
    "type": "spook/editor/save_automation",
    "key": "hall",
    "revision": "old",
    "config": {},
}
OPEN_SCRIPT = {"type": "spook/editor/open_script", "entity_id": "script.hall"}
SAVE_SCRIPT = {**SAVE, "type": "spook/editor/save_script"}


@pytest.fixture
def hass_config_dir(tmp_path: Path) -> str:
    """Provide editor files alongside a hand-written script."""
    (tmp_path / "configuration.yaml").write_text("""
automation: !include automations.yaml
script: !include scripts.yaml
script manual:
  handmade:
    sequence: []
""")
    (tmp_path / "automations.yaml").write_text("""
- id: hall
  alias: Hallway
  triggers:
    - trigger: state
      entity_id: light.hall
  actions:
    - action: light.turn_on
      target:
        entity_id: light.hall
      data:
        brightness_pct: 100
""")
    (tmp_path / "scripts.yaml").write_text("""
hall: &hallway
  alias: Hallway
  sequence:
    - action: light.turn_on
      target:
        entity_id: light.hall
      data:
        brightness_pct: 100
other: *hallway
""")
    return str(tmp_path)


@pytest.fixture(name="entry", autouse=True)
async def fixture_entry(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch, skip_dependency_setup: None
) -> ConfigEntry:
    """Load Spook, with no background inspections."""
    _ = skip_dependency_setup
    config = await async_hass_config_yaml(hass)
    for domain in ("homeassistant", "automation", "script"):
        assert await async_setup_component(hass, domain, config)
    return await bare_spook(hass, monkeypatch)()


async def _ask(
    client: MockHAClientWebSocket, command: dict[str, Any]
) -> dict[str, Any]:
    await client.send_json_auto_id(command.copy())
    return await client.receive_json()


@pytest.mark.parametrize("command", [OPEN, SAVE, OPEN_SCRIPT, SAVE_SCRIPT])
async def test_access(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
    command: dict[str, Any],
    entry: ConfigEntry,
) -> None:
    """Even a second socket of the same administrator must negotiate for itself."""
    other = await hass_ws_client(hass, hass_read_only_access_token)
    assert (await _ask(other, command))["error"]["code"] == "unauthorized"
    client = await hass_ws_client(hass)
    assert (await _ask(client, CHECK))["success"]
    assert (await _ask(await hass_ws_client(hass), command))["error"][
        "code"
    ] == "negotiation_required"
    await _ask(client, {**CHECK, "protocol_min": 2, "protocol_max": 2})
    assert (await _ask(client, command))["error"]["code"] == "negotiation_required"
    await _ask(client, CHECK)
    await _ask(client, {**CHECK, "version": ""})
    assert (await _ask(client, command))["error"]["code"] == "negotiation_required"
    await _ask(client, CHECK)
    assert await hass.config_entries.async_unload(entry.entry_id)
    assert (await _ask(client, command))["error"]["code"] == "not_loaded"
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    assert (await _ask(client, command))["error"]["code"] == "negotiation_required"


async def test_round_trip(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """The wire preserves identity and revision and rejects a stale second save."""
    client = await hass_ws_client(hass)
    await _ask(client, CHECK)
    opened = (await _ask(client, OPEN))["result"]
    assert opened["key"] == "hall"
    assert opened["ownership"] == "managed"
    assert opened["config"]["actions"][0]["data"] == {"brightness_pct": 100}
    opened["config"]["actions"][0]["data"]["brightness_pct"] = 10
    save = {**SAVE, "config": opened["config"], "revision": opened["revision"]}
    saved = (await _ask(client, save))["result"]
    assert saved["loaded"]
    assert saved["load_error"] is None
    assert saved["revision"] != opened["revision"]
    assert (await _ask(client, OPEN))["result"] == {
        **opened,
        "revision": saved["revision"],
    }
    assert (await _ask(client, save))["error"]["code"] == "conflict"


async def test_errors(hass: HomeAssistant, hass_ws_client: WebSocketGenerator) -> None:
    """A user can tell a bad draft from a failure of the store."""
    client = await hass_ws_client(hass)
    await _ask(client, CHECK)
    assert (await _ask(client, {**OPEN, "entity_id": "automation.absent"}))["error"][
        "code"
    ] == "not_editable"
    revision = (await _ask(client, OPEN))["result"]["revision"]
    assert (await _ask(client, {**SAVE, "revision": revision}))["error"][
        "code"
    ] == "invalid_config"
    with patch.object(config_writing, "async_write", side_effect=OSError):
        draft = (await _ask(client, OPEN))["result"]["config"]
        draft["alias"] = "Changed"
        assert (await _ask(client, {**SAVE, "revision": revision, "config": draft}))[
            "error"
        ]["code"] == "storage_error"


async def test_demoted_during_validation(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, hass_admin_user: MockUser
) -> None:
    """Losing administrator access while validation waits prevents a write."""
    client = await hass_ws_client(hass)
    await _ask(client, CHECK)
    opened = (await _ask(client, OPEN))["result"]

    async def demote(*_args: Any) -> None:
        hass_admin_user.groups.clear()
        hass_admin_user.invalidate_cache()

    with (
        patch.object(config_writing, "async_validate", demote),
        patch.object(config_writing, "async_write") as write,
    ):
        response = await _ask(client, {**SAVE, "revision": opened["revision"]})
        assert response["error"]["code"] == "unauthorized"
        write.assert_not_called()


async def test_script_round_trip(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Scripts use the mapping key even when two scripts have identical contents."""
    client = await hass_ws_client(hass)
    await _ask(client, CHECK)
    opened = (await _ask(client, OPEN_SCRIPT))["result"]
    other = {**OPEN_SCRIPT, "entity_id": "script.other"}
    sibling = (await _ask(client, other))["result"]
    assert opened["key"] == "hall"
    assert opened["ownership"] == "managed"
    assert opened["config"] == sibling["config"]
    assert opened["revision"] != sibling["revision"]
    opened["config"]["sequence"][0]["data"]["brightness_pct"] = 10
    save = {**SAVE_SCRIPT, "config": opened["config"], "revision": opened["revision"]}
    for key in ("other", "absent"):
        assert (await _ask(client, {**save, "key": key}))["error"]["code"] == "conflict"
    for draft in ({"sequence": "bad"}, {"id": "hall", "sequence": []}):
        assert (await _ask(client, {**save, "config": draft}))["error"][
            "code"
        ] == "invalid_config"
    saved = (await _ask(client, save))["result"]
    assert saved["loaded"]
    assert saved["load_error"] is None
    assert (await _ask(client, OPEN_SCRIPT))["result"] == {
        **opened,
        "revision": saved["revision"],
    }
    assert (await _ask(client, other))["result"] == sibling
    assert (await _ask(client, save))["error"]["code"] == "conflict"


@pytest.mark.parametrize(
    "entity_id", ["script.handmade", "automation.hallway", "script.absent"]
)
async def test_script_ownership(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, entity_id: str
) -> None:
    """Only UI-managed scripts can be opened through the script command."""
    client = await hass_ws_client(hass)
    await _ask(client, CHECK)
    result = await _ask(client, {**OPEN_SCRIPT, "entity_id": entity_id})
    assert result["error"]["code"] == "not_editable"
