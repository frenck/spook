"""Tests for spook/xray/overview, spook/xray/area and spook/xray/subscribe."""

from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry, async_fire_time_changed

from homeassistant.components import websocket_api
from homeassistant.config_entries import ConfigEntryState
from homeassistant.helpers import area_registry as ar, device_registry as dr
import pytest

from custom_components.spook.xray import (
    async_area,
    async_integration_names,
    async_overview,
    async_read_model,
)
from tests.bare_spook_helpers import bare_spook

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.typing import MockHAClientWebSocket, WebSocketGenerator

    from homeassistant.core import HomeAssistant

OVERVIEW = "spook/xray/overview"
AREA = "spook/xray/area"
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


def _lamp_in_the_kitchen(hass: HomeAssistant) -> tuple[str, str]:
    """Put a lamp in the kitchen, and return the kitchen's and the lamp's ID."""
    kitchen = ar.async_get(hass).async_create("Kitchen")
    entry = MockConfigEntry(domain="hue")
    entry.add_to_hass(hass)
    registry = dr.async_get(hass)
    lamp = registry.async_get_or_create(
        config_entry_id=entry.entry_id, identifiers={("hue", "lamp")}, name="Lamp"
    )
    registry.async_update_device(lamp.id, area_id=kitchen.id)
    return kitchen.id, lamp.id


async def _call(client: MockHAClientWebSocket, **message: Any) -> dict[str, Any]:
    """Send a command, and return its response."""
    await client.send_json_auto_id(message)
    return await client.receive_json()


async def _next_event(client: MockHAClientWebSocket, msg_id: int) -> dict[str, Any]:
    """Return the next event of the subscription, which has to be on its way.

    A ping goes after it, answered in order: an event that never comes fails
    on the pong, instead of waiting forever with time frozen.
    """
    await client.send_json_auto_id({"type": "ping"})
    message = await client.receive_json()

    assert message["type"] == "event", f"no event was on its way: {message}"
    assert message["id"] == msg_id
    assert (await client.receive_json())["type"] == "pong"
    return message["event"]


async def _nothing_sent(client: MockHAClientWebSocket) -> bool:
    """Return whether nothing was sent since the last message read."""
    await client.send_json_auto_id({"type": "ping"})
    return (await client.receive_json())["type"] == "pong"


async def test_the_overview_is_the_model_s(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test the overview answers with what the model says, nothing else."""
    await set_up_spook()
    kitchen_id, lamp_id = _lamp_in_the_kitchen(hass)
    client = await hass_ws_client(hass)

    response = await _call(client, type=OVERVIEW)

    assert response["success"], response
    model = async_read_model(hass, await async_integration_names(hass))
    assert response["result"] == async_overview(hass, model)
    assert response["result"]["devices"][0]["integration_name"] == "Philips Hue"
    assert response["result"]["areas"][0]["id"] == kitchen_id
    assert response["result"]["areas"][0]["devices"] == [lamp_id]


async def test_an_area_and_no_room(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test one area, the devices in no room yet, and an area that is not there."""
    await set_up_spook()
    kitchen_id, lamp_id = _lamp_in_the_kitchen(hass)
    client = await hass_ws_client(hass)

    response = await _call(client, type=AREA, area_id=kitchen_id)
    assert response["success"], response
    model = async_read_model(hass, await async_integration_names(hass))
    assert response["result"] == async_area(hass, model, kitchen_id)
    assert [device["id"] for device in response["result"]["devices"]] == [lamp_id]

    response = await _call(client, type=AREA, area_id=None)
    assert response["success"], response
    assert response["result"]["area"] is None
    assert response["result"]["devices"] == []

    response = await _call(client, type=AREA, area_id="nowhere")
    assert not response["success"]
    assert response["error"]["code"] == websocket_api.ERR_NOT_FOUND


@pytest.mark.parametrize(
    "message",
    [{"type": OVERVIEW}, {"type": AREA, "area_id": None}, {"type": SUBSCRIBE}],
)
async def test_it_is_for_administrators_only(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
    set_up_spook: Any,
    message: dict[str, Any],
) -> None:
    """Test how a home hangs together is for administrators only."""
    await set_up_spook()
    client = await hass_ws_client(hass, hass_read_only_access_token)

    response = await _call(client, **message)

    assert not response["success"]
    assert response["error"]["code"] == websocket_api.ERR_UNAUTHORIZED


async def test_a_change_ticks_with_what_changed(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a move ticks once, a moment later, saying what and where.

    Subscribed before anything asked for the overview, it still hears.
    """
    await set_up_spook()
    kitchen_id, lamp_id = _lamp_in_the_kitchen(hass)
    client = await hass_ws_client(hass)
    response = await _call(client, type=SUBSCRIBE)
    assert response["success"], response
    msg_id = response["id"]

    hall = ar.async_get(hass).async_create("Hall")
    dr.async_get(hass).async_update_device(lamp_id, area_id=hall.id)
    await hass.async_block_till_done()
    assert await _nothing_sent(client)

    freezer.tick(_PAST_TICK)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()

    assert await _next_event(client, msg_id) == {
        "changed": ["areas", "devices"],
        "areas": sorted([kitchen_id, hall.id]),
    }
    assert await _nothing_sent(client)


async def test_an_unload_ends_it_and_says_so(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test unloading Spook sends a last event, and the subscription ends.

    The commands refuse until Spook is back.
    """
    entry = await set_up_spook()
    client = await hass_ws_client(hass)
    msg_id = (await _call(client, type=SUBSCRIBE))["id"]

    assert await hass.config_entries.async_unload(entry.entry_id)
    await hass.async_block_till_done()
    assert entry.state is ConfigEntryState.NOT_LOADED

    assert await _next_event(client, msg_id) == {"not_loaded": True}
    response = await _call(client, type=OVERVIEW)
    assert response["error"]["code"] == "not_loaded"
