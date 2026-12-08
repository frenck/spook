"""Tests for `spook/xray/connections`: how each device reaches Home Assistant."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.components import websocket_api
from homeassistant.config_entries import ConfigEntryState
from homeassistant.helpers import area_registry as ar, floor_registry as fr
import pytest

from custom_components.spook.xray.connections import answer, async_read_connections
from tests.bare_spook_helpers import bare_spook
from tests.ectoplasms.homeassistant.tools.test_xray_connections_tool import (
    placed_house,
)

if TYPE_CHECKING:
    from collections.abc import Iterator

    from pytest_homeassistant.typing import MockHAClientWebSocket, WebSocketGenerator

    from homeassistant.core import HomeAssistant

CONNECTIONS = "spook/xray/connections"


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
def fixture_unloaded_at_the_end(hass: HomeAssistant) -> Iterator[None]:
    """Leave the stand-in Zigbee network not loaded, which it cannot unload."""
    yield
    for entry in hass.config_entries.async_entries("zha"):
        entry.mock_state(hass, ConfigEntryState.NOT_LOADED)


async def _call(client: MockHAClientWebSocket, **message: Any) -> dict[str, Any]:
    """Send a command, and return its response."""
    await client.send_json_auto_id(message)
    return await client.receive_json()


async def test_the_home_a_floor_and_a_room(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test each scope answers with what one reading of the home says of it."""
    await set_up_spook()
    house = placed_house(hass)
    first = next(
        floor
        for floor in fr.async_get(hass).async_list_floors()
        if floor.name == "First floor"
    )
    hallway = ar.async_get(hass).async_get_area_by_name("Hallway")
    assert hallway is not None
    client = await hass_ws_client(hass)

    home = await _call(client, type=CONNECTIONS)
    floor = await _call(client, type=CONNECTIONS, floor=first.floor_id)
    room = await _call(client, type=CONNECTIONS, area=hallway.id)

    connections = await async_read_connections(hass)
    assert connections is not None
    _, reading = connections
    assert home["success"], home
    assert home["result"] == answer(reading)
    assert floor["result"] == answer(reading, floor=first.floor_id)
    assert room["result"] == answer(reading, area=hallway.id)
    here = room["result"]["devices"][0]
    assert (here["id"], here["here"]) == (house.hallway, True)


async def test_a_floor_or_room_that_is_not_there(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test a floor or room that is not there is not found, said so."""
    await set_up_spook()
    placed_house(hass)
    client = await hass_ws_client(hass)

    floor = await _call(client, type=CONNECTIONS, floor="attic")
    room = await _call(client, type=CONNECTIONS, area="attic")

    assert floor["error"] == {
        "code": websocket_api.ERR_NOT_FOUND,
        "message": "There is no floor 'attic'.",
    }
    assert room["error"]["code"] == websocket_api.ERR_NOT_FOUND
    assert room["error"]["message"] == "There is no area 'attic'."


async def test_a_floor_and_a_room_at_once(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test asking for a floor and a room at once is refused."""
    await set_up_spook()
    client = await hass_ws_client(hass)

    response = await _call(client, type=CONNECTIONS, floor="first", area="hallway")

    assert response["error"]["code"] == websocket_api.ERR_INVALID_FORMAT


async def test_it_is_for_administrators_only(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
    set_up_spook: Any,
) -> None:
    """Test how the home connects is for administrators only."""
    await set_up_spook()
    client = await hass_ws_client(hass, hass_read_only_access_token)

    response = await _call(client, type=CONNECTIONS)

    assert response["error"]["code"] == websocket_api.ERR_UNAUTHORIZED
