"""Tests for the X-ray commands: overview, area, focus and subscribe."""

from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry, async_fire_time_changed

from homeassistant.components import websocket_api
from homeassistant.config_entries import ConfigEntryState
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
)
from homeassistant.util import dt as dt_util
import pytest

from custom_components.spook.device_availability import SETTLE_AFTER_START

from custom_components.spook.xray import (
    async_area,
    async_focus,
    async_integration_names,
    async_overview,
    async_read_model,
)
from custom_components.spook.xray_unreachable import BACK_AFTER
from tests.bare_spook_helpers import bare_spook

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.typing import MockHAClientWebSocket, WebSocketGenerator

    from homeassistant.core import HomeAssistant

OVERVIEW = "spook/xray/overview"
AREA = "spook/xray/area"
FOCUS = "spook/xray/focus"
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


async def test_one_thing_in_focus(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test a device or an entity in focus, and one that is not there."""
    await set_up_spook()
    kitchen_id, lamp_id = _lamp_in_the_kitchen(hass)
    entry = hass.config_entries.async_entries("hue")[0]
    light = er.async_get(hass).async_get_or_create(
        "light", "hue", "lamp", config_entry=entry, device_id=lamp_id
    )
    client = await hass_ws_client(hass)

    response = await _call(client, type=FOCUS, device_id=lamp_id)
    assert response["success"], response
    model = async_read_model(hass, await async_integration_names(hass))
    # No network X-ray reads knows the lamp: no real route.
    assert response["result"] == {
        **async_focus(hass, model, device_id=lamp_id),
        "route": [],
        "route_known": False,
        "links": [],
    }
    assert response["result"]["area"]["id"] == kitchen_id

    response = await _call(client, type=FOCUS, entity_id=light.entity_id)
    assert response["success"], response
    assert response["result"]["entity"]["entity_id"] == light.entity_id
    assert response["result"]["device"]["id"] == lamp_id

    for message, code in (
        ({"device_id": "nothing"}, websocket_api.ERR_NOT_FOUND),
        ({"entity_id": "light.nothing"}, websocket_api.ERR_NOT_FOUND),
        ({}, websocket_api.ERR_INVALID_FORMAT),
        (
            {"device_id": lamp_id, "entity_id": light.entity_id},
            websocket_api.ERR_INVALID_FORMAT,
        ),
    ):
        response = await _call(client, type=FOCUS, **message)
        assert not response["success"], message
        assert response["error"]["code"] == code, message


async def test_since_when_a_thing_in_focus_is_not_reachable(  # pylint: disable=too-many-locals
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test the device in focus and the others say since when they are not reachable.

    Spook added to a home that runs waits before it notes anything: until
    then nobody knows since when. A device that went after is exact, one
    that reports says nothing. Not on the overview.
    """
    _kitchen_id, lamp_id = _lamp_in_the_kitchen(hass)
    entry = hass.config_entries.async_entries("hue")[0]
    registry = dr.async_get(hass)
    bridge_id = registry.async_get_or_create(
        config_entry_id=entry.entry_id, identifiers={("hue", "bridge")}, name="Bridge"
    ).id
    registry.async_update_device(lamp_id, via_device_id=bridge_id)
    entities = er.async_get(hass)
    light = entities.async_get_or_create(
        "light", "hue", "lamp", config_entry=entry, device_id=lamp_id
    ).entity_id
    bridge = entities.async_get_or_create(
        "binary_sensor", "hue", "bridge", config_entry=entry, device_id=bridge_id
    ).entity_id
    hass.states.async_set(light, "on")
    hass.states.async_set(bridge, "unavailable")
    await set_up_spook()
    client = await hass_ws_client(hass)

    focus = (await _call(client, type=FOCUS, device_id=lamp_id))["result"]
    assert focus["device"]["unavailable_since"] is None
    assert focus["others"][bridge_id]["unavailable_since"] == {
        "at": None,
        "exact": False,
    }

    freezer.tick(SETTLE_AFTER_START)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()
    settled_at = dt_util.utcnow()
    focus = (await _call(client, type=FOCUS, device_id=lamp_id))["result"]
    assert focus["others"][bridge_id]["unavailable_since"] == {
        "at": settled_at.isoformat(),
        "exact": False,
    }

    freezer.tick(BACK_AFTER)
    hass.states.async_set(light, "unavailable")
    await hass.async_block_till_done()
    went = dt_util.utcnow()
    focus = (await _call(client, type=FOCUS, device_id=lamp_id))["result"]
    assert focus["device"]["unavailable_since"] == {
        "at": went.isoformat(),
        "exact": True,
    }

    overview = (await _call(client, type=OVERVIEW))["result"]
    assert all("unavailable_since" not in row for row in overview["devices"])


async def test_a_moment_known_at_settling_ticks(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test settling ticks where a device got its moment.

    No state changed: without the tick, a page in focus would keep saying
    nobody knows since when.
    """
    kitchen_id, lamp_id = _lamp_in_the_kitchen(hass)
    entry = hass.config_entries.async_entries("hue")[0]
    light = er.async_get(hass).async_get_or_create(
        "light", "hue", "lamp", config_entry=entry, device_id=lamp_id
    )
    hass.states.async_set(light.entity_id, "unavailable")
    await set_up_spook()
    client = await hass_ws_client(hass)
    assert (await _call(client, type=FOCUS, device_id=lamp_id))["success"]
    msg_id = (await _call(client, type=SUBSCRIBE))["id"]

    freezer.tick(SETTLE_AFTER_START)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()
    freezer.tick(_PAST_TICK)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()

    assert await _next_event(client, msg_id) == {
        "changed": ["states"],
        "areas": [kitchen_id],
    }


@pytest.mark.parametrize(
    "message",
    [
        {"type": OVERVIEW},
        {"type": AREA, "area_id": None},
        {"type": FOCUS, "device_id": "lamp"},
        {"type": SUBSCRIBE},
    ],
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
    for message in ({"type": OVERVIEW}, {"type": FOCUS, "device_id": "lamp"}):
        response = await _call(client, **message)
        assert response["error"]["code"] == "not_loaded"
