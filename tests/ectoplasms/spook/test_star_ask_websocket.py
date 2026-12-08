"""Tests for spook/star_ask/get and spook/star_ask/answer.

The panel asks once for a star, per user. What it reads to decide is
pinned here, and that an answer holds: across a reload, across a restart,
and for that user only.
"""

from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any

import pytest

from homeassistant.components import websocket_api
from homeassistant.util import dt as dt_util
from pytest_homeassistant.common import async_fire_time_changed

from custom_components.spook.const import DOMAIN
from custom_components.spook.frontend.star_ask import (
    DATA_STAR_ASK,
    STORAGE_KEY,
    STORAGE_VERSION,
    async_get_star_ask,
    async_setup_star_ask,
)

from tests.bare_spook_helpers import bare_spook

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.typing import MockHAClientWebSocket, WebSocketGenerator

    from homeassistant.core import HomeAssistant

GET = "spook/star_ask/get"
ANSWER = "spook/star_ask/answer"


@pytest.fixture(name="set_up_spook")
def fixture_set_up_spook(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    skip_dependency_setup: None,
) -> Any:
    """Return what sets Spook up, without its repairs, actions and platforms."""
    _ = skip_dependency_setup
    return bare_spook(hass, monkeypatch)


async def _write_it_down(hass: HomeAssistant, freezer: FrozenDateTimeFactory) -> None:
    """Let the save delay pass, and the save land."""
    freezer.tick(timedelta(minutes=1))
    async_fire_time_changed(hass)
    await hass.async_block_till_done()


async def _call(client: MockHAClientWebSocket, command: str) -> dict[str, Any]:
    """Send a command, and return its response."""
    await client.send_json_auto_id({"type": command})
    return await client.receive_json()


async def test_the_first_call_is_the_first_visit(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test the first call for a user notes the time, and later calls keep it."""
    entry = await set_up_spook()
    client = await hass_ws_client(hass)
    first = dt_util.utcnow()

    response = await _call(client, GET)
    assert response["success"], response
    assert response["result"] == {
        "first_seen": first.isoformat(),
        "answered": False,
        "installed": entry.created_at.isoformat(),
    }

    freezer.tick(timedelta(days=3))
    response = await _call(client, GET)
    assert response["result"]["first_seen"] == first.isoformat()


async def test_an_answer_is_for_good(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_admin_user: Any,
    set_up_spook: Any,
) -> None:
    """Test an answer holds across a reload, and asking again changes nothing."""
    entry = await set_up_spook()
    client = await hass_ws_client(hass)

    response = await _call(client, ANSWER)
    assert response["success"], response
    assert response["result"] is None

    assert await hass.config_entries.async_reload(entry.entry_id)
    await hass.async_block_till_done()

    assert (await _call(client, GET))["result"]["answered"] is True
    assert (await _call(client, ANSWER))["success"]
    assert (await _call(client, GET))["result"]["answered"] is True

    first_seen, answered = async_get_star_ask(hass).async_meet(hass_admin_user.id)
    assert answered
    assert first_seen <= dt_util.utcnow()


async def test_an_answer_is_per_user(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_admin_user: Any,
    set_up_spook: Any,
) -> None:
    """Test one administrator answering leaves the ask open for another."""
    await set_up_spook()
    client = await hass_ws_client(hass)
    await _call(client, ANSWER)

    star_ask = async_get_star_ask(hass)
    _, answered = star_ask.async_meet("another-administrator")
    assert not answered
    _, answered = star_ask.async_meet(hass_admin_user.id)
    assert answered


async def test_an_answer_is_written_down(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_storage: dict[str, Any],
    set_up_spook: Any,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test the answer goes to disk, and comes back from it after a restart."""
    await set_up_spook()
    client = await hass_ws_client(hass)
    await _call(client, ANSWER)
    await _write_it_down(hass, freezer)

    # The one user who asked, and only that they answered: not how.
    [(user_id, stored)] = hass_storage[STORAGE_KEY]["data"]["users"].items()
    assert set(stored) == {"first_seen", "answered"}
    assert stored["answered"] is True

    # What a restart reads.
    hass.data.pop(DATA_STAR_ASK)
    await async_setup_star_ask(hass)
    _, answered = async_get_star_ask(hass).async_meet(user_id)
    assert answered


@pytest.mark.parametrize(
    "stored",
    [
        None,
        "nonsense",
        {"users": "nonsense"},
        {"users": {"someone": "nonsense"}},
        {"users": {"someone": {"first_seen": "not a time", "answered": True}}},
    ],
)
async def test_a_file_that_makes_no_sense_is_a_new_start(
    hass: HomeAssistant, hass_storage: dict[str, Any], stored: Any
) -> None:
    """Test what Spook cannot read is somebody it has not met yet."""
    hass_storage[STORAGE_KEY] = {
        "version": STORAGE_VERSION,
        "key": STORAGE_KEY,
        "data": stored,
    }
    await async_setup_star_ask(hass)

    _, answered = async_get_star_ask(hass).async_meet("someone")
    assert not answered


async def test_a_file_it_cannot_load_is_a_new_start(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Test a version that never existed costs an ask, not Spook's setup."""
    hass_storage[STORAGE_KEY] = {
        "version": 0,
        "key": STORAGE_KEY,
        "data": {"users": {}},
    }
    await async_setup_star_ask(hass)

    _, answered = async_get_star_ask(hass).async_meet("someone")
    assert not answered
    assert "could not read who it asked for a star" in caplog.text


async def test_it_is_for_administrators(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
    set_up_spook: Any,
) -> None:
    """Test a user without admin rights gets Home Assistant's own refusal."""
    await set_up_spook()
    client = await hass_ws_client(hass, hass_read_only_access_token)

    for command in (GET, ANSWER):
        response = await _call(client, command)
        assert not response["success"]
        assert response["error"]["code"] == websocket_api.ERR_UNAUTHORIZED


async def test_removing_spook_forgets_it(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_storage: dict[str, Any],
    set_up_spook: Any,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test Spook removed takes the file along."""
    entry = await set_up_spook()
    client = await hass_ws_client(hass)
    await _call(client, ANSWER)
    await _write_it_down(hass, freezer)
    assert STORAGE_KEY in hass_storage

    assert await hass.config_entries.async_remove(entry.entry_id)
    await hass.async_block_till_done()

    assert STORAGE_KEY not in hass_storage
    assert not hass.config_entries.async_entries(DOMAIN)
