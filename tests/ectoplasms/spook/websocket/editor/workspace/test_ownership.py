"""Automation and script ownership in the editor."""

from __future__ import annotations

from typing import TYPE_CHECKING
from unittest.mock import patch

import pytest

from homeassistant.helpers import entity_registry as er, label_registry as lr

from custom_components.spook.writing import config_writing

from tests.ectoplasms.spook.websocket.editor.requests import CHECK, OWNERSHIP, ask

if TYPE_CHECKING:
    from pathlib import Path

    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("editor_home")


async def test_ownership(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, tmp_path: Path
) -> None:
    """Follow registry renames, exposing only a blueprint's relative path."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    label = lr.async_get(hass).async_create("Evening lights", description="private")
    er.async_get(hass).async_update_entity(
        "script.hall", new_entity_id="script.renamed", labels={label.label_id}
    )
    er.async_get(hass).async_update_entity(
        "script.handmade", new_entity_id="script.manual"
    )
    await hass.async_block_till_done()
    (tmp_path / "scripts.yaml").write_text("""
hall:
  use_blueprint:
    path: example/hall.yaml
    input: {message: private}
other:
  use_blueprint:
    path: /private/home.yaml
caller:
  id: invalid
  sequence: []
""")
    with (
        patch.object(config_writing, "async_where_written") as locate,
        patch.object(
            config_writing, "async_current", wraps=config_writing.async_current
        ) as read,
    ):
        result = await ask(client, OWNERSHIP)
    locate.assert_not_called()
    assert [call.args[1].domain for call in read.await_args_list] == [
        "automation",
        "script",
        "scene",
    ]
    assert result["result"] == [
        {"entity_id": "automation.hallway", "ownership": "managed"},
        {
            "entity_id": "script.renamed",
            "ownership": "managed",
            "script_key": "hall",
            "labels": ["Evening lights"],
            "blueprint_path": "example/hall.yaml",
        },
        {"entity_id": "script.other", "ownership": "managed", "script_key": "other"},
        {"entity_id": "script.manual", "ownership": "file", "script_key": "handmade"},
    ]


async def test_unknown_ownership(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, tmp_path: Path
) -> None:
    """An unsafe editor file does not establish hand-written ownership."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    (tmp_path / "automations.yaml").write_text("- id: hall\n- id: hall\n")
    (tmp_path / "scripts.yaml").write_text("[")
    assert (await ask(client, OWNERSHIP))["result"] == []


async def test_manual_automation(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, tmp_path: Path
) -> None:
    """An automation without a registry ID can still come from YAML."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    with (tmp_path / "configuration.yaml").open("a") as config:
        config.write("""
automation manual:
  - alias: Handmade
    triggers: []
    actions: []
""")
    await hass.services.async_call("automation", "reload", blocking=True)
    rows = (await ask(client, OWNERSHIP))["result"]
    assert {"entity_id": "automation.handmade", "ownership": "file"} in rows
