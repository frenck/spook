"""Tests for X-ray's always on commands: the week, and what is meant to be on.

What they answer is tested in `tests/test_xray_always_on.py` and
`tests/test_xray_always_on_recorder.py`: these hold what the commands add.
"""

from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry, async_fire_time_changed

from homeassistant.components import websocket_api
from homeassistant.helpers import device_registry as dr
import pytest

from custom_components.spook.settings import async_get_settings
from custom_components.spook.xray_energy import async_get_xray_energy
from tests.bare_spook_helpers import bare_spook
from tests.xray_energy_home import async_set_energy_settings, async_set_up_home

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.typing import MockHAClientWebSocket, WebSocketGenerator

    from homeassistant.core import HomeAssistant

ALWAYS_ON = "spook/xray/always_on"
MEANT = "spook/xray/always_on_meant"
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


async def test_always_on_without_a_recorder(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test the shape, with no recorder to ask: said, and nothing is 0 W."""
    await set_up_spook()
    ids = async_set_up_home(hass)
    await async_set_energy_settings(hass)
    client = await hass_ws_client(hass)

    response = await _call(client, type=ALWAYS_ON)

    assert response["success"], response
    result = response["result"]
    assert set(result) == {
        "set_up",
        "statistics",
        "days",
        "home",
        "home_missing",
        "placed",
        "not_placed",
        "part_missing",
        "without_number",
        "rooms",
        "devices",
    }
    assert not result["statistics"]
    assert result["home"] == {
        "watts": None,
        "kwh_a_day": None,
        "lows": [None] * 7,
        "reason": "no_statistics",
        "from": None,
    }
    heater = next(row for row in result["devices"] if row["device"] == ids["Heater"])
    assert set(heater) == {
        "device",
        "area",
        "watts",
        "kwh_a_day",
        "lows",
        "reason",
        "from",
        "meant_on",
        "estimated",
    }
    assert heater["area"] == ids["Office"]
    assert all(
        set(room) >= {"area", "part_missing", "watts"} for room in result["rooms"]
    )


async def test_meant_on_ticks_and_shows(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test saying a device is meant to be on: kept, shown, and ticked."""
    await set_up_spook()
    ids = async_set_up_home(hass)
    await async_set_energy_settings(hass)
    client = await hass_ws_client(hass)
    msg_id = (await _call(client, type=SUBSCRIBE))["id"]
    assert (await _call(client, type=ALWAYS_ON))["success"]

    response = await _call(client, type=MEANT, device_id=ids["Heater"], meant=True)
    freezer.tick(_PAST_TICK)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()

    assert response["success"], response
    assert async_get_settings(hass).always_on_meant == {ids["Heater"]}
    event = await client.receive_json()
    assert event["id"] == msg_id
    assert event["event"] == {"changed": ["energy"], "areas": []}

    result = (await _call(client, type=ALWAYS_ON))["result"]
    heater = next(row for row in result["devices"] if row["device"] == ids["Heater"])
    assert heater["meant_on"]

    assert (await _call(client, type=MEANT, device_id=ids["Heater"], meant=False))[
        "success"
    ]
    assert async_get_settings(hass).always_on_meant == set()


async def test_meant_on_for_a_device_that_is_not_there(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test a device that is not there is refused, and nothing is kept."""
    await set_up_spook()
    client = await hass_ws_client(hass)

    response = await _call(client, type=MEANT, device_id="gone", meant=True)

    assert not response["success"]
    assert response["error"]["code"] == websocket_api.ERR_NOT_FOUND
    assert async_get_settings(hass).always_on_meant == set()


async def test_meant_on_for_a_device_removed_while_the_map_is_read(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test a device removed during the energy read is refused, not kept.

    Its remove event has gone by then: kept, it would stay on the list.
    """
    await set_up_spook()
    ids = async_set_up_home(hass)
    client = await hass_ws_client(hass)
    xray_energy = async_get_xray_energy(hass)
    read_map = xray_energy.async_map

    async def _remove_while_reading() -> Any:
        dr.async_get(hass).async_remove_device(ids["Heater"])
        return await read_map()

    monkeypatch.setattr(xray_energy, "async_map", _remove_while_reading)

    response = await _call(client, type=MEANT, device_id=ids["Heater"], meant=True)

    assert not response["success"]
    assert response["error"]["code"] == websocket_api.ERR_NOT_FOUND
    assert async_get_settings(hass).always_on_meant == set()


async def test_a_removed_device_leaves_the_list(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test Spook set up forgets a removed device that was meant to be on."""
    await set_up_spook()
    ids = async_set_up_home(hass)
    client = await hass_ws_client(hass)
    assert (await _call(client, type=MEANT, device_id=ids["Heater"], meant=True))[
        "success"
    ]

    dr.async_get(hass).async_remove_device(ids["Heater"])
    await hass.async_block_till_done()

    assert async_get_settings(hass).always_on_meant == set()


async def test_meant_on_by_the_device_a_twin_stands_for(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test a twin is the same thing: on the list once, and off it for good.

    The heater shares its MAC address with a router's client. Said of
    either, it is kept by the one the answer shows. Said off of that one,
    an entry kept for the other goes too.
    """
    await set_up_spook()
    ids = async_set_up_home(hass)
    await async_set_energy_settings(hass)
    devices = dr.async_get(hass)
    mac = (dr.CONNECTION_NETWORK_MAC, "aa:bb:cc:dd:ee:ff")
    devices.async_update_device(ids["Heater"], new_connections={mac})
    router = MockConfigEntry(domain="router")
    router.add_to_hass(hass)
    client_device = devices.async_get_or_create(
        config_entry_id=router.entry_id, connections={mac}, name="Router client"
    )
    energy = await async_get_xray_energy(hass).async_map()
    leading = energy.stands_for(ids["Heater"])
    other = next(
        device_id
        for device_id in (ids["Heater"], client_device.id)
        if device_id != leading
    )
    assert energy.stands_for(other) == leading
    settings = async_get_settings(hass)
    client = await hass_ws_client(hass)

    assert (await _call(client, type=MEANT, device_id=other, meant=True))["success"]
    assert settings.always_on_meant == {leading}
    assert (await _call(client, type=MEANT, device_id=leading, meant=True))["success"]
    assert settings.always_on_meant == {leading}

    # Kept for the twin, like before it was one.
    settings.async_set_always_on_meant(other, meant=True)
    assert (await _call(client, type=MEANT, device_id=leading, meant=False))["success"]
    assert settings.always_on_meant == set()


async def test_today_has_always_on(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test today says what always on came to, null without a home number."""
    await set_up_spook()
    async_set_up_home(hass)
    await async_set_energy_settings(hass)
    client = await hass_ws_client(hass)

    response = await _call(client, type=ENERGY_TODAY)

    assert response["success"], response
    assert "always_on_kwh" in response["result"]
    assert response["result"]["always_on_kwh"] is None


@pytest.mark.parametrize(
    "message",
    [{"type": ALWAYS_ON}, {"type": MEANT, "device_id": "any", "meant": True}],
)
async def test_it_is_for_administrators_only(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
    set_up_spook: Any,
    message: dict[str, Any],
) -> None:
    """Test always on is for administrators only."""
    await set_up_spook()
    client = await hass_ws_client(hass, hass_read_only_access_token)

    response = await _call(client, **message)

    assert not response["success"]
    assert response["error"]["code"] == websocket_api.ERR_UNAUTHORIZED
