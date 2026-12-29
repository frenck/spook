"""Managed workspace files."""

from __future__ import annotations

from copy import deepcopy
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
from custom_components.spook.writing.managed_editor import AUTOMATIONS, SCRIPTS

from tests.ectoplasms.spook.websocket.editor.requests import (
    AUDIT,
    FILES,
    OWNERSHIP,
    SEARCH,
    ask,
)

if TYPE_CHECKING:
    from pathlib import Path

    from pytest_homeassistant.typing import MockHAClientWebSocket

    from homeassistant.core import HomeAssistant


async def test_files(hass: HomeAssistant, client: MockHAClientWebSocket) -> None:
    """List only editable addresses, without reading YAML dashboards or packages."""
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


async def test_listings_only_look(
    hass: HomeAssistant, client: MockHAClientWebSocket
) -> None:
    """Every listing reads the same parsed file, so none may change it."""
    shared = [await editor.async_files(hass) for editor in (AUTOMATIONS, SCRIPTS)]
    before = deepcopy(shared)

    handoff = {"type": "spook/editor/handoff", "kind": "automation", "key": "hall"}
    saved = {"type": "spook/editor/saved_documents", "ids": ["automation.hallway"]}
    for listing in (FILES, OWNERSHIP, SEARCH, AUDIT, handoff, saved):
        assert (await ask(client, listing))["success"]

    assert shared == before
    # And they did read that one, not a copy or a parse of their own.
    again = await AUTOMATIONS.async_files(hass)
    assert again["automation.hallway"][1] is shared[0]["automation.hallway"][1]


async def test_files_without_scripts(
    client: MockHAClientWebSocket, tmp_path: Path
) -> None:
    """A missing scripts.yaml leaves the other folders available."""
    (tmp_path / "scripts.yaml").unlink()
    assert (await ask(client, FILES))["result"] == [
        {"kind": "automation", "id": "automation.hallway", "key": "hall"}
    ]


async def test_files_dashboard_conflict(client: MockHAClientWebSocket) -> None:
    """A concurrent dashboard change leaves the rest of the catalog available."""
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


@pytest.mark.parametrize(
    "scripts",
    [
        b"hall:\n  variables:\n    url: !secret url\n",
        "hall:\n  alias: caf\xe9\n".encode("latin-1"),
        b"hall: [\n",
    ],
    ids=["secret", "encoding", "syntax"],
)
async def test_unreadable_file(
    client: MockHAClientWebSocket, tmp_path: Path, scripts: bytes
) -> None:
    """One file Spook cannot read leaves the others listed, and says so."""
    (tmp_path / "scripts.yaml").write_bytes(scripts)

    assert (await ask(client, FILES))["result"] == [
        {"kind": "automation", "id": "automation.hallway", "key": "hall"},
        {"kind": "script", "unreadable": "storage_error"},
    ]
    found = (await ask(client, {**SEARCH, "query": "Hallway"}))["result"]
    assert [item["id"] for item in found["files"]] == ["automation.hallway"]
    assert found["truncated"]
    assert (await ask(client, AUDIT))["success"]


async def test_item_without_id(client: MockHAClientWebSocket, tmp_path: Path) -> None:
    """An automation somebody pasted without an ID does not hide the others."""
    with (tmp_path / "automations.yaml").open("a", encoding="utf-8") as file:
        file.write("- alias: Pasted\n  triggers: []\n  actions: []\n")

    result = await ask(client, {**SEARCH, "query": "Hallway"})
    assert "automation.hallway" in [item["id"] for item in result["result"]["files"]]
    files = (await ask(client, FILES))["result"]
    assert files[0] == {"kind": "automation", "id": "automation.hallway", "key": "hall"}


async def test_duplicate_id(client: MockHAClientWebSocket, tmp_path: Path) -> None:
    """Two with the same ID are not gone, and a search that finds one says so."""
    created = await ask(
        client,
        {
            "type": "spook/editor/create_automation",
            "config": {"alias": "Kitchen", "triggers": [], "actions": []},
        },
    )
    kitchen = created["result"]["entity_id"]
    with (tmp_path / "automations.yaml").open("a", encoding="utf-8") as file:
        file.write("- id: hall\n  alias: Copy\n  triggers: []\n  actions: []\n")

    files = (await ask(client, FILES))["result"]
    assert [file["id"] for file in files if file["kind"] == "automation"] == [
        kitchen,
        "automation.hallway",
    ]

    for query, found, truncated in (
        ("Kitchen", [kitchen], False),
        ("alias: Copy", [], True),
    ):
        result = (await ask(client, {**SEARCH, "query": query}))["result"]
        assert [item["id"] for item in result["files"]] == found
        assert result["truncated"] is truncated
