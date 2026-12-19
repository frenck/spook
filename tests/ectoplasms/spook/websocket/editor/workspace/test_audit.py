"""Audit of managed documents."""

from __future__ import annotations

from types import SimpleNamespace
from typing import TYPE_CHECKING
from unittest.mock import patch

import pytest

from homeassistant.components.lovelace.dashboard import LovelaceStorage, LovelaceYAML

from custom_components.spook.writing import config_writing

from tests.ectoplasms.spook.websocket.editor.requests import (
    CHECK,
    AUDIT,
    FILES,
    OPEN_AUTOMATION,
    ask,
)

if TYPE_CHECKING:
    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("editor_home")


async def test_audit(hass: HomeAssistant, hass_ws_client: WebSocketGenerator) -> None:
    """Audit the explorer's whole editable set, including files with no search hits."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    saved = LovelaceStorage(hass, {"id": "home", "url_path": "dash-home"})
    await saved.async_save({"views": [{"title": "Welcome"}]})
    yaml = LovelaceYAML(hass, "dash-yaml", {"filename": "private.yaml"})
    hass.data["lovelace"] = SimpleNamespace(
        dashboards={None: saved, "dash-home": saved, "dash-yaml": yaml}
    )
    expected = (await ask(client, FILES))["result"]
    with (
        patch.object(yaml, "async_load") as load,
        patch.object(
            config_writing, "async_current", wraps=config_writing.async_current
        ) as read,
    ):
        result = (await ask(client, AUDIT))["result"]
    assert [call.args[1].domain for call in read.await_args_list] == [
        "automation",
        "script",
    ]
    load.assert_not_called()
    assert not result["truncated"]
    assert [
        {k: file[k] for k in ("kind", "id", "key")} for file in result["files"]
    ] == expected
    assert result["files"][-2]["config"] == {"sequence": [{"action": "script.hall"}]}
    assert result["files"][-1]["config"] == {"views": [{"title": "Welcome"}]}
    assert (
        result["files"][0]["revision"]
        == (await ask(client, OPEN_AUTOMATION))["result"]["revision"]
    )
    assert "id" not in result["files"][0]["config"]
    module = "custom_components.spook.ectoplasms.spook.websocket.editor.workspace.audit"
    with patch(f"{module}._MAX_FILES", 2):
        assert (await ask(client, AUDIT))["result"] == {
            "files": result["files"][:2],
            "truncated": True,
        }
