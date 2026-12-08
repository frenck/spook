"""Tests for spook/happiness/list_things.

The shape of a thing is what Spook's panel reads, and a panel out there keeps
reading it after Spook moved on. So it is pinned here exactly, key for key.
"""

from __future__ import annotations

from pathlib import Path
import re
from typing import TYPE_CHECKING, Any

from homeassistant.components import websocket_api
from homeassistant.helpers import issue_registry as ir

from custom_components.spook.const import DOMAIN
from custom_components.spook.issues.exclusions import IssueOwner, async_get_issue_owners

if TYPE_CHECKING:
    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.core import HomeAssistant

COMMAND = "spook/happiness/list_things"
RULE = "automation_unknown_entity_references"

# Every key of a thing, a check on it and a finding. Forever, once shipped.
THING_KEYS = {"kind", "thing_id", "checks"}
CHECK_KEYS = {"check", "issue_ids", "things", "findings"}
FINDING_KEYS = {"finding", "renamed_to", "renamed_at", "removed_at"}


async def _list(client: Any) -> dict[str, Any]:
    """Return the answer to the command."""
    await client.send_json_auto_id({"type": COMMAND})
    return await client.receive_json()


async def test_the_whole_shape(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test a thing, its rule and a finding, key for key."""
    await set_up_spook()
    issue_id = f"{RULE}_automation.hall_1"
    ir.async_create_issue(
        hass,
        DOMAIN,
        issue_id,
        is_fixable=False,
        severity=ir.IssueSeverity.WARNING,
        translation_key=RULE,
    )
    async_get_issue_owners(hass)[issue_id] = IssueOwner(
        "entity", "automation.hall", ("light.gone",)
    )

    response = await _list(await hass_ws_client(hass))

    assert response["success"], response
    (thing,) = response["result"]["things"]
    assert set(thing) == THING_KEYS
    (check,) = thing["checks"]
    assert set(check) == CHECK_KEYS
    assert check == {
        "check": RULE,
        "issue_ids": [issue_id],
        "things": 1,
        "findings": [
            {
                "finding": "light.gone",
                "renamed_to": None,
                "renamed_at": None,
                "removed_at": None,
            }
        ],
    }


async def test_the_things_are_for_administrators(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
    set_up_spook: Any,
) -> None:
    """Test a user without admin rights gets Home Assistant's own refusal."""
    await set_up_spook()
    client = await hass_ws_client(hass, hass_read_only_access_token)

    response = await _list(client)

    assert not response["success"]
    assert response["error"]["code"] == websocket_api.ERR_UNAUTHORIZED


def test_the_panel_knows_every_key() -> None:
    """Test the panel's types have exactly the keys sent."""
    types = (
        Path(__file__).parents[3]
        / "frontend/shared/src/websocket/happiness-list-things.ts"
    ).read_text(encoding="utf-8")

    def _keys(name: str) -> set[str]:
        match = re.search(rf"export interface {name} \{{(.*?)\n\}}", types, re.DOTALL)
        assert match, f"{name} is not in happiness-list-things.ts"
        return set(re.findall(r"^  (\w+)\??:", match.group(1), re.MULTILINE))

    assert _keys("HappinessThing") == THING_KEYS
    assert _keys("HappinessThingCheck") == CHECK_KEYS
    assert _keys("HappinessThingFinding") == FINDING_KEYS
