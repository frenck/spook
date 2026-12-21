"""Managed workspace files."""

from __future__ import annotations

from types import SimpleNamespace
from typing import TYPE_CHECKING
from unittest.mock import patch

import pytest

from homeassistant.components.lovelace.dashboard import LovelaceStorage, LovelaceYAML
from homeassistant.helpers import (
    entity_registry as er,
)

from custom_components.spook.dashboards.editor import DASHBOARDS
from custom_components.spook.writing import config_writing

from tests.ectoplasms.spook.websocket.editor.requests import CHECK, FILES, ask

if TYPE_CHECKING:
    from pathlib import Path

    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("editor_home")


async def test_files(hass: HomeAssistant, hass_ws_client: WebSocketGenerator) -> None:
    """List only editable addresses, without reading YAML dashboards or packages."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    saved = LovelaceStorage(hass, {"id": "home", "url_path": "dash-home"})
    await saved.async_save({"views": [{"title": "Private"}]})
    yaml = LovelaceYAML(hass, "dash-yaml", {"filename": "private.yaml"})
    hass.data["lovelace"] = SimpleNamespace(
        dashboards={
            None: saved,
            "invalid/slug": saved,
            "dash-home": saved,
            "dash-yaml": yaml,
            "dash-new": LovelaceStorage(hass, {"id": "new", "url_path": "dash-new"}),
        }
    )
    er.async_get(hass).async_update_entity(
        "script.hall", new_entity_id="script.renamed"
    )
    with (
        patch.object(yaml, "async_load") as load,
        patch.object(
            config_writing, "async_current", wraps=config_writing.async_current
        ) as read,
    ):
        result = await ask(client, FILES)
    assert [call.args[1].domain for call in read.await_args_list] == [
        "automation",
        "script",
    ]
    load.assert_not_called()
    assert result["result"] == [
        {"kind": "automation", "id": "automation.hallway", "key": "hall"},
        {"kind": "script", "id": "script.renamed", "key": "hall"},
        {"kind": "script", "id": "script.other", "key": "other"},
        {"kind": "script", "id": "script.caller", "key": "caller"},
        {"kind": "dashboard", "id": "dash-home", "key": "dash-home"},
    ]


async def test_files_without_scripts(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, tmp_path: Path
) -> None:
    """A missing scripts.yaml leaves the other folders available."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    (tmp_path / "scripts.yaml").unlink()
    assert (await ask(client, FILES))["result"] == [
        {"kind": "automation", "id": "automation.hallway", "key": "hall"}
    ]


async def test_files_dashboard_conflict(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """A concurrent dashboard change leaves the rest of the catalog available."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    with (
        patch.object(DASHBOARDS, "paths", return_value=["broken", "working"]),
        patch.object(
            DASHBOARDS,
            "async_open",
            side_effect=[config_writing.ConfigConflictError(), None],
        ),
    ):
        result = await ask(client, FILES)
    assert [item["id"] for item in result["result"]] == [
        "automation.hallway",
        "script.hall",
        "script.other",
        "script.caller",
        "working",
    ]
