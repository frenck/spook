"""Scene editing through the negotiated WebSocket session."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any
from unittest.mock import patch

import pytest

from homeassistant.config import async_hass_config_yaml
from homeassistant.setup import async_setup_component

from custom_components.spook.writing import config_writing

from tests.ectoplasms.spook.websocket.editor.requests import (
    CHECK,
    FILES,
    OWNERSHIP,
    SEARCH,
    VALIDATE,
    ask,
)

if TYPE_CHECKING:
    from pathlib import Path

    from pytest_homeassistant.common import MockUser
    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.core import HomeAssistant


@pytest.fixture(autouse=True)
async def scenes(hass: HomeAssistant, tmp_path: Path, editor_home: object) -> None:
    """Load a managed scene and a hand-written one."""
    _ = editor_home
    path = tmp_path / "configuration.yaml"
    path.write_text(
        path.read_text()
        + """
scene: !include scenes.yaml
scene manual:
  - name: Manual
    id: manual
    entities:
      light.desk: "off"
"""
    )
    (tmp_path / "scenes.yaml").write_text("""
- id: movie
  name: Movie night
  entities:
    light.desk: "on"
""")
    assert await async_setup_component(
        hass, "scene", await async_hass_config_yaml(hass)
    )
    await hass.async_block_till_done()


OPEN = {"type": "spook/editor/open_scene", "entity_id": "scene.movie_night"}
CONFIG = {
    "name": "Evening",
    "entities": {"light.desk": {"state": "on", "brightness": 42}},
}


async def test_open_in_vscode(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """A scene of the scene editor goes to VS Code, one written by hand does not."""
    browser = await hass_ws_client(hass)
    editor = await hass_ws_client(hass)
    await ask(editor, CHECK)
    saved = {"type": "spook/editor/saved_documents"}
    ids = ["scene.movie_night", "scene.manual", "scene.gone"]
    movie = {"kind": "scene", "key": "movie"}

    response = await ask(browser, {**saved, "ids": ids})
    assert response["result"]["documents"] == {"scene.movie_night": movie}

    handoff = {"type": "spook/editor/handoff"}
    issued = await ask(browser, {**handoff, **movie})
    ticket = issued["result"]["ticket"]
    redeemed = await ask(editor, {"type": "spook/editor/redeem", "ticket": ticket})
    assert redeemed["result"] == {**movie, "id": "scene.movie_night"}

    refused = await ask(browser, {**handoff, "kind": "scene", "key": "manual"})
    assert refused["error"]["code"] == "not_found"


async def test_scene_search(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Only scene-aware clients receive managed scenes in search results."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    query = {**SEARCH, "query": "light.desk"}
    assert not (await ask(client, query))["result"]["files"]
    result = (await ask(client, {**query, "include_scenes": True}))["result"]
    assert [row["id"] for row in result["files"]] == ["scene.movie_night"]
    assert result["files"][0]["config"] == (await ask(client, OPEN))["result"]["config"]


async def test_round_trip(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Do not activate a scene while listing, creating, editing or deleting."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    with patch(
        "homeassistant.components.homeassistant.scene.async_reproduce_state"
    ) as activate:
        assert not any(
            row["kind"] == "scene" for row in (await ask(client, FILES))["result"]
        )
        files = (await ask(client, {**FILES, "include_scenes": True}))["result"]
        assert {"kind": "scene", "id": "scene.movie_night", "key": "movie"} in files
        opened = (await ask(client, OPEN))["result"]
        assert opened["key"] == "movie"
        assert opened["config"] == {
            "name": "Movie night",
            "entities": {"light.desk": "on"},
        }
        save = {
            "type": "spook/editor/save_scene",
            "key": "movie",
            "revision": opened["revision"],
            "config": {**CONFIG, "name": "Movie night"},
        }
        saved = (await ask(client, save))["result"]
        assert saved["loaded"]
        assert (await ask(client, OPEN))["result"]["config"] == save["config"]
        assert (await ask(client, save))["error"]["code"] == "conflict"
        created = (
            await ask(client, {"type": "spook/editor/create_scene", "config": CONFIG})
        )["result"]
        assert created["loaded"]
        assert created["entity_id"] == "scene.evening"
        delete = {
            "type": "spook/editor/delete_scene",
            "key": created["key"],
            "revision": created["revision"],
        }
        assert (await ask(client, {**delete, "revision": "old"}))["error"][
            "code"
        ] == "conflict"
        assert (await ask(client, delete))["result"]["deleted"]
        assert (await ask(client, OPEN))["result"]["revision"] == saved["revision"]
        activate.assert_not_called()


async def test_ownership(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Never claim a runtime scene as an editable file."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    await hass.services.async_call(
        "scene",
        "create",
        {"scene_id": "temporary", "entities": {"light.desk": "off"}},
        blocking=True,
    )
    await hass.async_block_till_done()
    assert hass.states.get("scene.temporary")
    rows = (await ask(client, OWNERSHIP))["result"]
    assert [row for row in rows if row["entity_id"].startswith("scene.")] == [
        {
            "entity_id": "scene.movie_night",
            "ownership": "managed",
            "scene_key": "movie",
        },
        {"entity_id": "scene.manual", "ownership": "file", "scene_key": "manual"},
    ]
    for name in ("temporary", "manual"):
        assert (await ask(client, {**OPEN, "entity_id": "scene." + name}))["error"][
            "code"
        ] == "not_editable"


async def test_invalid(hass: HomeAssistant, hass_ws_client: WebSocketGenerator) -> None:
    """Reject malformed scenes and entire platform definitions without writing."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    opened = (await ask(client, OPEN))["result"]
    for config in (
        {"name": "Empty"},
        {**CONFIG, "platform": "homeassistant"},
        {**CONFIG, "id": "another"},
    ):
        result = await ask(client, {**VALIDATE, "kind": "scene", "config": config})
        assert result["result"]["issues"]
        save = {
            "type": "spook/editor/save_scene",
            "key": "movie",
            "revision": opened["revision"],
            "config": config,
        }
        assert (await ask(client, save))["error"]["code"] == "invalid_config"
    assert (await ask(client, OPEN))["result"] == opened


async def test_demoted_during_validation(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, hass_admin_user: MockUser
) -> None:
    """Recheck administrator access at the write boundary."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    opened = (await ask(client, OPEN))["result"]

    async def demote(*_args: Any) -> None:
        hass_admin_user.groups.clear()
        hass_admin_user.invalidate_cache()

    with (
        patch.object(config_writing, "async_validate", demote),
        patch.object(config_writing, "async_write") as write,
    ):
        response = await ask(
            client,
            {
                "type": "spook/editor/save_scene",
                "key": "movie",
                "revision": opened["revision"],
                "config": CONFIG,
            },
        )
        assert response["error"]["code"] == "unauthorized"
        write.assert_not_called()


@pytest.mark.parametrize("sibling", ["- name: Unmanaged", "- id: movie"])
async def test_unsafe_sibling(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    tmp_path: Path,
    sibling: str,
) -> None:
    """Do not assign an ID to a sibling or overwrite a duplicate ID."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    opened = (await ask(client, OPEN))["result"]
    path = tmp_path / "scenes.yaml"
    contents = path.read_text() + sibling + "\n"
    path.write_text(contents)
    response = await ask(
        client,
        {
            "type": "spook/editor/save_scene",
            "key": "movie",
            "revision": opened["revision"],
            "config": CONFIG,
        },
    )
    assert response["error"]["code"] == "not_editable"
    assert path.read_text() == contents
