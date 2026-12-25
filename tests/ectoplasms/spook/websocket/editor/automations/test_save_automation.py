"""Editing managed automations."""

from __future__ import annotations

from typing import TYPE_CHECKING
from unittest.mock import patch

from custom_components.spook.writing import config_writing

from tests.ectoplasms.spook.websocket.editor.requests import (
    NOTED_CONDITION,
    NOTED_STEPS,
    OPEN_AUTOMATION,
    SAVE_AUTOMATION,
    ask,
    refusal,
    save_while_losing_access,
)

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser
    from pytest_homeassistant.typing import MockHAClientWebSocket


async def test_round_trip(client: MockHAClientWebSocket) -> None:
    """The wire preserves identity and revision and rejects a stale second save."""
    opened = (await ask(client, OPEN_AUTOMATION))["result"]
    assert opened["key"] == "hall"
    assert opened["ownership"] == "managed"
    assert opened["config"]["actions"][0]["data"] == {"brightness_pct": 100}
    opened["config"]["actions"][0]["data"]["brightness_pct"] = 10
    save = {
        **SAVE_AUTOMATION,
        "config": opened["config"],
        "revision": opened["revision"],
    }
    saved = (await ask(client, save))["result"]
    assert saved["loaded"]
    assert saved["load_error"] is None
    assert saved["revision"] != opened["revision"]
    assert (await ask(client, OPEN_AUTOMATION))["result"] == {
        **opened,
        "revision": saved["revision"],
        "written": {"by": "vscode", "since": [opened["revision"]]},
    }
    assert await refusal(client, save) == "conflict"


async def test_notes_survive_a_save(client: MockHAClientWebSocket) -> None:
    """A note on any part of an automation is there again when it is reopened."""
    opened = (await ask(client, OPEN_AUTOMATION))["result"]
    noted = {
        **opened["config"],
        "triggers": [
            {"note": "The hall only.", "trigger": "state", "entity_id": "light.hall"},
            {"note": "# Not a comment: a note", "trigger": "event", "event_type": "x"},
        ],
        "conditions": [NOTED_CONDITION],
        "actions": NOTED_STEPS,
    }

    saved = (
        await ask(
            client,
            {**SAVE_AUTOMATION, "config": noted, "revision": opened["revision"]},
        )
    )["result"]
    assert saved["loaded"]
    assert saved["load_error"] is None

    assert (await ask(client, OPEN_AUTOMATION))["result"]["config"] == noted


async def test_errors(client: MockHAClientWebSocket) -> None:
    """A user can tell a bad draft from a failure of the store."""
    assert (
        await refusal(client, {**OPEN_AUTOMATION, "entity_id": "automation.absent"})
        == "not_editable"
    )
    revision = (await ask(client, OPEN_AUTOMATION))["result"]["revision"]
    assert (
        await refusal(client, {**SAVE_AUTOMATION, "revision": revision})
        == "invalid_config"
    )
    with patch.object(config_writing, "async_write", side_effect=OSError):
        draft = (await ask(client, OPEN_AUTOMATION))["result"]["config"]
        draft["alias"] = "Changed"
        assert (
            await refusal(
                client, {**SAVE_AUTOMATION, "revision": revision, "config": draft}
            )
            == "storage_error"
        )


async def test_demoted_during_validation(
    client: MockHAClientWebSocket, hass_admin_user: MockUser
) -> None:
    """Losing administrator access while validation waits prevents a write."""
    await save_while_losing_access(
        client, hass_admin_user, OPEN_AUTOMATION, SAVE_AUTOMATION
    )
