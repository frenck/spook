"""Editing managed scripts."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any
from unittest.mock import patch

import pytest

from custom_components.spook.writing import config_writing

from tests.ectoplasms.spook.websocket.editor.requests import (
    CHECK,
    NOTED_STEPS,
    OPEN_SCRIPT,
    SAVE_SCRIPT,
    ask,
)

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser
    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("editor_home")


async def test_script_round_trip(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Scripts use the mapping key even when two scripts have identical contents."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    opened = (await ask(client, OPEN_SCRIPT))["result"]
    other = {**OPEN_SCRIPT, "entity_id": "script.other"}
    sibling = (await ask(client, other))["result"]
    assert opened["key"] == "hall"
    assert opened["ownership"] == "managed"
    assert opened["config"] == sibling["config"]
    assert opened["revision"] != sibling["revision"]
    opened["config"]["sequence"][0]["data"]["brightness_pct"] = 10
    save = {**SAVE_SCRIPT, "config": opened["config"], "revision": opened["revision"]}
    for key in ("other", "absent"):
        assert (await ask(client, {**save, "key": key}))["error"]["code"] == "conflict"
    for draft in ({"sequence": "bad"}, {"id": "hall", "sequence": []}):
        assert (await ask(client, {**save, "config": draft}))["error"][
            "code"
        ] == "invalid_config"
    saved = (await ask(client, save))["result"]
    assert saved["loaded"]
    assert saved["load_error"] is None
    assert (await ask(client, OPEN_SCRIPT))["result"] == {
        **opened,
        "revision": saved["revision"],
        "written": {"by": "vscode", "since": [opened["revision"]]},
    }
    assert (await ask(client, other))["result"] == sibling
    assert (await ask(client, save))["error"]["code"] == "conflict"


async def test_notes_survive_a_save(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """A note on any step of a script is there again when it is reopened."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    opened = (await ask(client, OPEN_SCRIPT))["result"]
    noted = {**opened["config"], "sequence": NOTED_STEPS}

    saved = (
        await ask(
            client, {**SAVE_SCRIPT, "config": noted, "revision": opened["revision"]}
        )
    )["result"]
    assert saved["loaded"]
    assert saved["load_error"] is None

    assert (await ask(client, OPEN_SCRIPT))["result"]["config"] == noted


@pytest.mark.parametrize(
    "entity_id", ["script.handmade", "automation.hallway", "script.absent"]
)
async def test_script_ownership(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, entity_id: str
) -> None:
    """Only UI-managed scripts can be opened through the script command."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    result = await ask(client, {**OPEN_SCRIPT, "entity_id": entity_id})
    assert result["error"]["code"] == "not_editable"


async def test_demoted_during_validation(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, hass_admin_user: MockUser
) -> None:
    """Losing administrator access while validation waits prevents a write."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    opened = (await ask(client, OPEN_SCRIPT))["result"]

    async def demote(*_args: Any) -> None:
        hass_admin_user.groups.clear()
        hass_admin_user.invalidate_cache()

    with (
        patch.object(config_writing, "async_validate", demote),
        patch.object(config_writing, "async_write") as write,
    ):
        response = await ask(client, {**SAVE_SCRIPT, "revision": opened["revision"]})
        assert response["error"]["code"] == "unauthorized"
        write.assert_not_called()
