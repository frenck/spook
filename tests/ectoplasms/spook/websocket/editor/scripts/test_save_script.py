"""Editing managed scripts."""

from __future__ import annotations

from typing import TYPE_CHECKING

import pytest

from tests.ectoplasms.spook.websocket.editor.requests import (
    NOTED_STEPS,
    OPEN_SCRIPT,
    SAVE_SCRIPT,
    ask,
    refusal,
    save_while_losing_access,
)

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser
    from pytest_homeassistant.typing import MockHAClientWebSocket


async def test_script_round_trip(client: MockHAClientWebSocket) -> None:
    """Scripts use the mapping key even when two scripts have identical contents."""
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
        assert await refusal(client, {**save, "key": key}) == "conflict"
    for draft in ({"sequence": "bad"}, {"id": "hall", "sequence": []}):
        assert await refusal(client, {**save, "config": draft}) == "invalid_config"
    saved = (await ask(client, save))["result"]
    assert saved["loaded"]
    assert saved["load_error"] is None
    assert (await ask(client, OPEN_SCRIPT))["result"] == {
        **opened,
        "revision": saved["revision"],
        "written": {"by": "vscode", "since": [opened["revision"]]},
    }
    assert (await ask(client, other))["result"] == sibling
    assert await refusal(client, save) == "conflict"


async def test_notes_survive_a_save(client: MockHAClientWebSocket) -> None:
    """A note on any step of a script is there again when it is reopened."""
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
async def test_script_ownership(client: MockHAClientWebSocket, entity_id: str) -> None:
    """Only UI-managed scripts can be opened through the script command."""
    result = await ask(client, {**OPEN_SCRIPT, "entity_id": entity_id})
    assert result["error"]["code"] == "not_editable"


async def test_demoted_during_validation(
    client: MockHAClientWebSocket, hass_admin_user: MockUser
) -> None:
    """Losing administrator access while validation waits prevents a write."""
    await save_while_losing_access(client, hass_admin_user, OPEN_SCRIPT, SAVE_SCRIPT)
