"""A disposable home for editor WebSocket tests."""

from __future__ import annotations

from typing import TYPE_CHECKING

import pytest

from homeassistant.config import async_hass_config_yaml
from homeassistant.setup import async_setup_component

from tests.bare_spook_helpers import bare_spook
from tests.ectoplasms.spook.websocket.editor.requests import CHECK, ask

if TYPE_CHECKING:
    from pathlib import Path

    from pytest_homeassistant.typing import MockHAClientWebSocket, WebSocketGenerator

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant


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
caller:
  sequence:
    - action: script.hall
""")
    return str(tmp_path)


@pytest.fixture(name="editor_home")
async def fixture_editor_home(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch, skip_dependency_setup: None
) -> ConfigEntry:
    """Load Spook, with no background inspections."""
    _ = skip_dependency_setup
    config = await async_hass_config_yaml(hass)
    for domain in ("homeassistant", "automation", "script"):
        assert await async_setup_component(hass, domain, config)
    return await bare_spook(hass, monkeypatch)()


@pytest.fixture(name="client")
async def fixture_client(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, editor_home: ConfigEntry
) -> MockHAClientWebSocket:
    """Connect the editor of an administrator, that agreed on a protocol."""
    _ = editor_home
    client = await hass_ws_client(hass)
    assert (await ask(client, CHECK))["success"]
    return client
