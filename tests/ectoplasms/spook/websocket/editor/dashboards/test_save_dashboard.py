"""Editing storage dashboards."""

from __future__ import annotations

from types import SimpleNamespace
from typing import TYPE_CHECKING
from unittest.mock import patch

import pytest

from homeassistant.components.lovelace.dashboard import LovelaceStorage, LovelaceYAML

from tests.ectoplasms.spook.websocket.editor.requests import (
    CHECK,
    OPEN_DASHBOARD,
    SAVE_DASHBOARD,
    ask,
)

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser
    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("editor_home")


async def test_dashboard_round_trip(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Preserve unfamiliar content and detect native edits and reused paths."""
    dashboard = LovelaceStorage(hass, {"id": "home", "url_path": "dash-home"})
    hass.data["lovelace"] = SimpleNamespace(dashboards={"dash-home": dashboard})
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    assert (await ask(client, OPEN_DASHBOARD))["error"]["code"] == "not_editable"
    card = {"type": "custom:unknown", "payload": [False, None, {"color": "#fff"}]}
    await dashboard.async_save(
        {"views": [{"title": "Room", "cards": [card]}, {"path": "two"}]}
    )
    opened = (await ask(client, OPEN_DASHBOARD))["result"]
    assert opened["key"] == "dash-home"
    assert opened["ownership"] == "managed"
    opened["config"]["views"][0]["title"] = "Kitchen"
    save = {
        **SAVE_DASHBOARD,
        "config": opened["config"],
        "revision": opened["revision"],
    }
    for invalid in [{}, {"views": [False]}, {"views": [], "value": 2**53}]:
        assert (await ask(client, {**save, "config": invalid}))["error"][
            "code"
        ] == "invalid_config"
    result = (await ask(client, save))["result"]
    assert result["loaded"]
    assert await dashboard.async_load(force=False) == {
        "views": [{"title": "Kitchen", "cards": [card]}, {"path": "two"}]
    }
    assert (await ask(client, OPEN_DASHBOARD))["result"] == {
        **opened,
        "revision": result["revision"],
        "written": {"by": "vscode", "since": [opened["revision"]]},
    }
    assert (await ask(client, save))["error"]["code"] == "conflict"
    save["revision"] = result["revision"]
    await dashboard.async_save({"views": []})
    assert (await ask(client, save))["error"]["code"] == "conflict"
    assert await dashboard.async_load(force=False) == {"views": []}
    replacement = LovelaceStorage(hass, {"id": "replacement", "url_path": "dash-home"})
    await replacement.async_save(opened["config"])
    hass.data["lovelace"].dashboards["dash-home"] = replacement
    assert (await ask(client, save))["error"]["code"] == "conflict"


async def test_dashboard_ownership(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Never expand YAML secrets or silently round unsafe numbers."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    yaml = LovelaceYAML(hass, "dash-home", {"filename": "private.yaml"})
    hass.data["lovelace"] = SimpleNamespace(dashboards={"dash-home": yaml})
    with patch.object(yaml, "async_load") as load:
        assert (await ask(client, OPEN_DASHBOARD))["error"]["code"] == "not_editable"
        load.assert_not_called()
    dashboard = LovelaceStorage(hass, {"id": "home", "url_path": "dash-home"})
    hass.data["lovelace"].dashboards["dash-home"] = dashboard
    await dashboard.async_save({"views": [{"unknown": 2**53}]})
    assert (await ask(client, OPEN_DASHBOARD))["error"]["code"] == "invalid_config"


async def test_demoted_after_open(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, hass_admin_user: MockUser
) -> None:
    """Losing administrator access after open prevents a dashboard write."""
    dashboard = LovelaceStorage(hass, {"id": "home", "url_path": "dash-home"})
    hass.data["lovelace"] = SimpleNamespace(dashboards={"dash-home": dashboard})
    await dashboard.async_save({"views": [{"title": "Room"}]})
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    opened = (await ask(client, OPEN_DASHBOARD))["result"]
    hass_admin_user.groups.clear()
    hass_admin_user.invalidate_cache()
    save = {
        **SAVE_DASHBOARD,
        "config": {"views": [{"title": "Kitchen"}]},
        "revision": opened["revision"],
    }
    with patch.object(dashboard, "async_save") as write:
        assert (await ask(client, save))["error"]["code"] == "unauthorized"
        write.assert_not_called()
    assert await dashboard.async_load(force=False) == {"views": [{"title": "Room"}]}
