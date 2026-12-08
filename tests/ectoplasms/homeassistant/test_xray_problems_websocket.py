"""Tests for `spook/xray/problems`: what wants a look in the home."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.components import websocket_api
import pytest

from custom_components.spook.xray.model import DATA_XRAY, async_get_xray
from custom_components.spook.xray.problems import async_problems
from tests.bare_spook_helpers import bare_spook
from tests.xray.xray_problems_house import ProblemsHouse

if TYPE_CHECKING:
    from collections.abc import Iterator

    from pytest_homeassistant.typing import MockHAClientWebSocket, WebSocketGenerator

    from homeassistant.core import HomeAssistant

PROBLEMS = "spook/xray/problems"


@pytest.fixture(name="set_up_spook")
def fixture_set_up_spook(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    skip_dependency_setup: None,
) -> Any:
    """Return what sets Spook up, without its repairs, actions and platforms."""
    _ = skip_dependency_setup
    return bare_spook(hass, monkeypatch)


@pytest.fixture(autouse=True)
def stop_xray(hass: HomeAssistant) -> Iterator[None]:
    """Stop the model following the home, after the test."""
    yield
    if (xray := hass.data.get(DATA_XRAY)) is not None:
        xray.async_stop()


async def _call(client: MockHAClientWebSocket, **message: Any) -> dict[str, Any]:
    """Send a command, and return its response."""
    await client.send_json_auto_id(message)
    return await client.receive_json()


async def test_the_home_a_floor_a_room_and_no_room(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test each scope answers what the backend says of it."""
    await set_up_spook()
    ProblemsHouse(hass)
    await hass.async_block_till_done()
    client = await hass_ws_client(hass)

    home = await _call(client, type=PROBLEMS)
    floor = await _call(client, type=PROBLEMS, floor_id="first")
    room = await _call(client, type=PROBLEMS, area_id="hall")
    no_room = await _call(client, type=PROBLEMS, area_id=None)

    model = await async_get_xray(hass).async_index()
    assert home["success"], home
    assert home["result"] == await async_problems(hass, model)
    assert floor["result"] == await async_problems(
        hass, model, floor_id="first", whole=False
    )
    assert room["result"] == await async_problems(
        hass, model, area_id="hall", whole=False
    )
    assert [place["area"] for place in no_room["result"]["places"]] == [None]


async def test_a_floor_or_room_that_is_not_there(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test a floor or room that is not there is not found, said so."""
    await set_up_spook()
    client = await hass_ws_client(hass)

    floor = await _call(client, type=PROBLEMS, floor_id="cellar")
    room = await _call(client, type=PROBLEMS, area_id="cellar")

    assert floor["error"] == {
        "code": websocket_api.ERR_NOT_FOUND,
        "message": "There is no floor 'cellar'.",
    }
    assert room["error"]["code"] == websocket_api.ERR_NOT_FOUND


async def test_a_floor_and_a_room_at_once(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test asking for a floor and a room at once is refused."""
    await set_up_spook()
    client = await hass_ws_client(hass)

    response = await _call(client, type=PROBLEMS, floor_id="first", area_id="hall")

    assert response["error"]["code"] == websocket_api.ERR_INVALID_FORMAT


async def test_it_is_for_administrators_only(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
    set_up_spook: Any,
) -> None:
    """Test what wants a look is for administrators only."""
    await set_up_spook()
    client = await hass_ws_client(hass, hass_read_only_access_token)

    response = await _call(client, type=PROBLEMS)

    assert response["error"]["code"] == websocket_api.ERR_UNAUTHORIZED
