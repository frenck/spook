"""Which things a page can offer to open in an editor."""

from __future__ import annotations

from types import SimpleNamespace
from typing import TYPE_CHECKING
from unittest.mock import patch

import pytest

from homeassistant.auth.const import GROUP_ID_READ_ONLY
from homeassistant.components.lovelace.dashboard import LovelaceStorage, LovelaceYAML

from custom_components.spook.writing.config_writing import ConfigStorageError
from custom_components.spook.writing.managed_editor import AUTOMATIONS, ManagedEditor

from tests.ectoplasms.spook.websocket.editor.requests import ask

if TYPE_CHECKING:
    from pathlib import Path

    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.auth.models import User
    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("editor_home")

ASK = {"type": "spook/editor/saved_documents"}
AUTOMATION = {"kind": "automation", "key": "hall"}


async def test_only_what_has_a_saved_document(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, tmp_path: Path
) -> None:
    """Leave out a package, a YAML dashboard, and what is not there."""
    saved = LovelaceStorage(hass, {"id": "home", "url_path": "dash-home"})
    await saved.async_save({"views": []})
    unsaved = LovelaceStorage(hass, {"id": "new", "url_path": "dash-new"})
    from_yaml = LovelaceYAML(
        hass, "dash-yaml", {"mode": "yaml", "filename": str(tmp_path / "ui.yaml")}
    )
    hass.data["lovelace"] = SimpleNamespace(
        dashboards={"dash-home": saved, "dash-new": unsaved, "dash-yaml": from_yaml}
    )
    client = await hass_ws_client(hass)

    response = await ask(
        client,
        {
            **ASK,
            "ids": [
                "automation.hallway",
                "automation.gone",
                "script.hall",
                "script.handmade",
                "light.hall",
                "dash-home",
                "dash-new",
                "dash-yaml",
                "../dash-home",
            ],
        },
    )

    assert response["result"] == {
        "documents": {
            "automation.hallway": AUTOMATION,
            "script.hall": {"kind": "script", "key": "hall"},
            "dash-home": {"kind": "dashboard", "key": "dash-home"},
        }
    }


async def test_unreadable_file(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """A file that does not read hides its own items, and nothing else."""
    client = await hass_ws_client(hass)
    files = ManagedEditor.async_files

    async def read(self: ManagedEditor, hass: HomeAssistant) -> dict:
        if self is AUTOMATIONS:
            raise ConfigStorageError
        return await files(self, hass)

    with patch.object(ManagedEditor, "async_files", read):
        response = await ask(
            client, {**ASK, "ids": ["automation.hallway", "script.hall"]}
        )

    assert list(response["result"]["documents"]) == ["script.hall"]


async def test_access(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
) -> None:
    """Somebody who is no administrator does not get to know."""
    client = await hass_ws_client(hass, hass_read_only_access_token)

    response = await ask(client, {**ASK, "ids": ["automation.hallway"]})

    assert response["error"]["code"] == "unauthorized"


async def test_rights_lost_meanwhile(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, hass_admin_user: User
) -> None:
    """Somebody who stops being an administrator during the look hears nothing."""
    client = await hass_ws_client(hass)
    files = ManagedEditor.async_files

    async def read(self: ManagedEditor, hass: HomeAssistant) -> dict:
        await hass.auth.async_update_user(
            hass_admin_user, group_ids=[GROUP_ID_READ_ONLY]
        )
        return await files(self, hass)

    with patch.object(ManagedEditor, "async_files", read):
        response = await ask(client, {**ASK, "ids": ["automation.hallway"]})

    assert response["error"]["code"] == "unauthorized"


async def test_too_many(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """A request is bounded."""
    client = await hass_ws_client(hass)

    response = await ask(client, {**ASK, "ids": ["automation.hallway"] * 1001})

    assert response["error"]["code"] == "invalid_format"
