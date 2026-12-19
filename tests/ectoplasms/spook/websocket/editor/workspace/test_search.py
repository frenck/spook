"""Search across managed documents."""

from __future__ import annotations

from types import SimpleNamespace
from typing import TYPE_CHECKING
from unittest.mock import patch

import pytest

from homeassistant.components.lovelace.dashboard import LovelaceStorage, LovelaceYAML
from homeassistant.helpers import (
    entity_registry as er,
)

from custom_components.spook.writing import config_writing

from tests.ectoplasms.spook.websocket.editor.requests import (
    CHECK,
    SEARCH,
    OPEN_AUTOMATION,
    OPEN_SCRIPT,
    OPEN_DASHBOARD,
    ask,
)

if TYPE_CHECKING:
    from pathlib import Path

    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("editor_home")


async def test_search(hass: HomeAssistant, hass_ws_client: WebSocketGenerator) -> None:
    """Search saved sources, including templates, using the editor's exact revisions."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    saved = LovelaceStorage(hass, {"id": "home", "url_path": "dash-home"})
    await saved.async_save({"views": [{"title": "{{ states('light.hall') }}"}]})
    yaml = LovelaceYAML(hass, "dash-yaml", {"filename": "private.yaml"})
    hass.data["lovelace"] = SimpleNamespace(
        dashboards={None: saved, "dash-home": saved, "dash-yaml": yaml}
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
        result = (await ask(client, {**SEARCH, "query": "  LIGHT.Hall  "}))["result"]
    assert [call.args[1].domain for call in read.await_args_list] == [
        "automation",
        "script",
    ]
    load.assert_not_called()
    assert not result["truncated"]
    files = result["files"]
    assert [file["id"] for file in files] == [
        "automation.hallway",
        "script.renamed",
        "script.other",
        "dash-home",
    ]
    for file, command in zip(
        files,
        [
            OPEN_AUTOMATION,
            {**OPEN_SCRIPT, "entity_id": "script.renamed"},
            {**OPEN_SCRIPT, "entity_id": "script.other"},
            OPEN_DASHBOARD,
        ],
        strict=True,
    ):
        opened = (await ask(client, command))["result"]
        assert file == {
            "kind": command["type"].split("open_")[1],
            "id": command.get("entity_id") or command.get("url_path"),
            "key": opened["key"],
            "revision": opened["revision"],
            "config": opened["config"],
        }


async def test_search_literals(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, tmp_path: Path
) -> None:
    """Keys and scalars match literally, excluding IDs, packages and regex patterns."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    (tmp_path / "automations.yaml").write_text(
        "- id: hall\n  alias: Night\n  actions: []\n"
    )
    for query in ("  ", "x" * 201, 1):
        assert not (await ask(client, {**SEARCH, "query": query}))["success"]
    for query in ("light.*", "handmade", "caller", "id: hall"):
        assert (await ask(client, {**SEARCH, "query": query}))["result"] == {
            "files": [],
            "truncated": False,
        }
    for query in (
        "brightness_pct",
        "100",
        "hall",
        "- action: light.turn_on",
        "brightness_pct: 100",
        "sequence:",
    ):
        files = (await ask(client, {**SEARCH, "query": query}))["result"]["files"]
        assert {file["kind"] for file in files} == {"script"}


async def test_search_limits(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Only omitted matches mark the result partial. Never cut a document in half."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    module = (
        "custom_components.spook.ectoplasms.spook.websocket.editor.workspace.search"
    )
    with patch(f"{module}._MAX_FILES", 1):
        result = (await ask(client, SEARCH))["result"]
        assert result["truncated"]
        assert len(result["files"]) == 1
        exact = (await ask(client, {**SEARCH, "query": "script.hall"}))["result"]
        assert len(exact["files"]) == 1
        assert not exact["truncated"]
    with patch(f"{module}._MAX_BYTES", 1):
        assert (await ask(client, SEARCH))["result"] == {
            "files": [],
            "truncated": True,
        }
