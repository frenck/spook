"""Tests for X-ray's energy commands: what measures, today, and the tick.

What they answer is tested in `tests/test_xray_energy.py` and
`tests/test_xray_energy_today.py`: these hold what the commands add.
"""

from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import async_fire_time_changed

from homeassistant.components import websocket_api
import pytest

from tests.bare_spook_helpers import bare_spook
from tests.xray_energy_home import async_set_energy_settings, async_set_up_home

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.typing import MockHAClientWebSocket, WebSocketGenerator

    from homeassistant.core import HomeAssistant

ENERGY = "spook/xray/energy"
ENERGY_TODAY = "spook/xray/energy_today"
SUBSCRIBE = "spook/xray/subscribe"

# Past the wait before a tick.
_PAST_TICK = timedelta(seconds=2)


@pytest.fixture(name="set_up_spook")
def fixture_set_up_spook(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    skip_dependency_setup: None,
) -> Any:
    """Return what sets Spook up, without its repairs, actions and platforms."""
    _ = skip_dependency_setup
    return bare_spook(hass, monkeypatch)


async def _call(client: MockHAClientWebSocket, **message: Any) -> dict[str, Any]:
    """Send a command, and return its response."""
    await client.send_json_auto_id(message)
    return await client.receive_json()


async def _next_event(client: MockHAClientWebSocket, msg_id: int) -> dict[str, Any]:
    """Return the next event of the subscription, which has to be on its way."""
    await client.send_json_auto_id({"type": "ping"})
    message = await client.receive_json()

    assert message["type"] == "event", f"no event was on its way: {message}"
    assert message["id"] == msg_id
    assert (await client.receive_json())["type"] == "pong"
    return message["event"]


async def test_what_measures(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test the map of what measures, with no values in it."""
    await set_up_spook()
    ids = async_set_up_home(hass)
    await async_set_energy_settings(hass)
    client = await hass_ws_client(hass)

    response = await _call(client, type=ENERGY)

    assert response["success"], response
    result = response["result"]
    assert result["set_up"]
    assert set(result) == {"set_up", "sources", "meters", "sensors", "devices"}
    assert result["devices"][ids["Desk"]] == {
        "its_power": ["sensor.desk_power_left", "sensor.desk_power_right"],
        "energy": [],
    }
    # What measures, never what it measures: no state and no value.
    assert all(
        set(sensor)
        == {
            "entity_id",
            "kind",
            "device",
            "area",
            "counted",
            "source",
            "statistics",
            "estimated",
        }
        for sensor in result["sensors"]
    )


async def test_today_without_a_recorder(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test today with no recorder to ask: said, and nothing is 0 kWh."""
    await set_up_spook()
    async_set_up_home(hass)
    await async_set_energy_settings(hass)
    client = await hass_ws_client(hass)

    response = await _call(client, type=ENERGY_TODAY)

    assert response["success"], response
    result = response["result"]
    assert not result["statistics"]
    assert result["until"] is None
    assert result["home"] is None
    assert result["placed"] is None
    # Not 0 kWh in every room and on every device: not known.
    assert result["areas"]
    assert all(room["value"] is None for room in result["areas"])
    assert result["devices"]
    assert all(device["kwh"] is None for device in result["devices"].values())
    assert result["meters"]["sensor.washer_energy"] == {
        "kwh": None,
        "rest": None,
        "parts_over": False,
    }


async def test_the_settings_saved_tick_energy(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test saving the energy settings ticks `energy` on the X-ray subscription."""
    await set_up_spook()
    async_set_up_home(hass)
    await async_set_energy_settings(hass)
    client = await hass_ws_client(hass)
    msg_id = (await _call(client, type=SUBSCRIBE))["id"]
    assert (await _call(client, type=ENERGY))["success"]

    await async_set_energy_settings(hass)
    freezer.tick(_PAST_TICK)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()

    assert await _next_event(client, msg_id) == {"changed": ["energy"], "areas": []}


@pytest.mark.parametrize("command", [ENERGY, ENERGY_TODAY])
async def test_it_is_for_administrators_only(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
    set_up_spook: Any,
    command: str,
) -> None:
    """Test what measures power in a home is for administrators only."""
    await set_up_spook()
    client = await hass_ws_client(hass, hass_read_only_access_token)

    response = await _call(client, type=command)

    assert not response["success"]
    assert response["error"]["code"] == websocket_api.ERR_UNAUTHORIZED
