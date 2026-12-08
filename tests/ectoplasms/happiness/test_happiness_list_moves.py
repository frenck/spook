"""Tests for spook/happiness/list_moves.

The shape of a move is what Spook's panel reads, and a panel out there keeps
reading it after Spook moved on. So it is pinned here exactly, key for key.
"""

from __future__ import annotations

from datetime import timedelta
from pathlib import Path
import re
from typing import TYPE_CHECKING, Any

from homeassistant.components import websocket_api

from custom_components.spook.happiness.catalogue import (
    CAP_NOT_OKAY,
    CHECKS,
    HOME_ASSISTANT_AGE,
    MODEL_VERSION,
)
from custom_components.spook.happiness.gathering import async_get_happiness
from custom_components.spook.happiness.model import measure_happiness
from custom_components.spook.happiness.readings import (
    CheckState,
    Reading,
    age_reading,
)
from custom_components.spook.happiness.timeline import DATA_HAPPINESS_TIMELINE
from custom_components.spook.base.websocket import ERR_NOT_LOADED

from ...happiness.happiness_helpers import pass_time

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.core import HomeAssistant

    from custom_components.spook.happiness.model import Happiness

COMMAND = "spook/happiness/list_moves"

# Every key of a move, and of a check in it. Forever, once shipped.
MOVE_KEYS = {
    "at",
    "started",
    "number",
    "previous",
    "model_version",
    "previous_model_version",
    "checks",
}
CHECK_KEYS = {"check", "from", "to"}


def _happiness(**readings: Reading) -> Happiness:
    """Return the happiness of a home where every check passes but these."""
    home = {check.key: Reading(CheckState.PASSED) for check in CHECKS}
    home[HOME_ASSISTANT_AGE] = age_reading(0)

    return measure_happiness(home | readings)


async def _list(client: Any) -> dict[str, Any]:
    """Return the answer to the command."""
    await client.send_json_auto_id({"type": COMMAND})
    return await client.receive_json()


async def test_the_moves_the_gathering_noted(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test the first move is the start, and a check failing is the next.

    The real gathering, once the home settled, for the first one.
    """
    await set_up_spook()
    client = await hass_ws_client(hass)

    response = await _list(client)
    assert response["success"], response
    assert response["result"] == {"moves": []}

    for _ in range(10):
        await pass_time(hass, freezer, timedelta(seconds=15))
    happiness = async_get_happiness(hass)
    assert happiness is not None, "the home never settled"

    # A connection does not live through minutes of frozen time.
    client = await hass_ws_client(hass)

    hass.data[DATA_HAPPINESS_TIMELINE].async_note(
        _happiness(low_disk_space=Reading(CheckState.FAILED))
    )

    response = await _list(client)
    assert response["success"], response
    started, failed = response["result"]["moves"]

    assert set(started) == MOVE_KEYS
    assert started["started"] is True
    assert started["number"] == happiness.number
    assert started["previous"] is None
    assert started["previous_model_version"] is None
    assert started["checks"] == []

    assert set(failed) == MOVE_KEYS
    assert failed["started"] is False
    assert failed["previous"] == happiness.number
    assert failed["number"] == CAP_NOT_OKAY
    assert failed["model_version"] == MODEL_VERSION
    assert failed["previous_model_version"] == MODEL_VERSION
    # From whatever it was in this empty home: it is the "to" that counts.
    disk = next(
        check for check in failed["checks"] if check["check"] == "low_disk_space"
    )
    assert disk["to"] == "failed"
    assert all(set(check) == CHECK_KEYS for check in failed["checks"])


async def test_failing_by_more_says_so(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test a check that fails by more has `worse` next to its keys."""
    await set_up_spook()
    timeline = hass.data[DATA_HAPPINESS_TIMELINE]
    timeline.async_note(_happiness(**{HOME_ASSISTANT_AGE: age_reading(3)}))
    timeline.async_note(_happiness(**{HOME_ASSISTANT_AGE: age_reading(4)}))

    client = await hass_ws_client(hass)
    moves = (await _list(client))["result"]["moves"]

    assert moves[-1]["checks"] == [
        {"check": HOME_ASSISTANT_AGE, "from": "failed", "to": "failed", "worse": True}
    ]


async def test_the_moves_are_for_administrators(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
    set_up_spook: Any,
) -> None:
    """Test a user without admin rights gets Home Assistant's own refusal.

    A move names the checks behind it, like a leaked password.
    """
    await set_up_spook()
    client = await hass_ws_client(hass, hass_read_only_access_token)

    response = await _list(client)

    assert not response["success"]
    assert response["error"]["code"] == websocket_api.ERR_UNAUTHORIZED


async def test_not_loaded_says_so(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test asking while Spook is not loaded is refused with `not_loaded`."""
    entry = await set_up_spook()
    assert await hass.config_entries.async_unload(entry.entry_id)
    await hass.async_block_till_done()

    client = await hass_ws_client(hass)
    response = await _list(client)

    assert not response["success"]
    assert response["error"]["code"] == ERR_NOT_LOADED


def test_the_panel_knows_every_key() -> None:
    """Test the panel's types of a move have exactly the keys sent.

    TypeScript cannot see Python: a key added on one side only would type
    check fine and be missing at runtime.
    """
    types = (
        Path(__file__).parents[3]
        / "frontend/shared/src/websocket/happiness-list-moves.ts"
    ).read_text(encoding="utf-8")

    def _keys(name: str) -> set[str]:
        match = re.search(rf"export interface {name} \{{(.*?)\n\}}", types, re.DOTALL)
        assert match, f"{name} is not in happiness-list-moves.ts"
        # Only the keys, not the words in the comments between them.
        return set(re.findall(r"^  (\w+)\??:", match.group(1), re.MULTILINE))

    assert _keys("HappinessMove") == MOVE_KEYS
    assert _keys("HappinessCheckMove") == CHECK_KEYS | {"worse"}
