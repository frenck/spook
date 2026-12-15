"""Tests for what spook/xray/overview says of floors and areas outside.

And that an open X-ray hears it the moment somebody marks one: the
overview is asked again on every tick of spook/xray/subscribe.
"""

from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import async_fire_time_changed
import pytest

from homeassistant.helpers import area_registry as ar, floor_registry as fr

from custom_components.spook.base.settings import async_get_settings

from tests.bare_spook_helpers import bare_spook

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.typing import MockHAClientWebSocket, WebSocketGenerator

    from homeassistant.core import HomeAssistant

OVERVIEW = "spook/xray/overview"
SUBSCRIBE = "spook/xray/subscribe"

# Past the wait before a tick.
_PAST_TICK = timedelta(seconds=2)


@pytest.fixture(name="house")
async def fixture_house(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    skip_dependency_setup: None,
) -> dict[str, str]:
    """Set Spook up bare, and return the IDs of a small house.

    The lawn on the garden floor, the porch and the kitchen on the ground
    floor, the carport on no floor.
    """
    _ = skip_dependency_setup
    await bare_spook(hass, monkeypatch)()
    floors = fr.async_get(hass)
    areas = ar.async_get(hass)
    garden = floors.async_create("Garden")
    ground = floors.async_create("Ground floor")
    return {
        "garden": garden.floor_id,
        "ground": ground.floor_id,
        "lawn": areas.async_create("Lawn", floor_id=garden.floor_id).id,
        "porch": areas.async_create("Porch", floor_id=ground.floor_id).id,
        "kitchen": areas.async_create("Kitchen", floor_id=ground.floor_id).id,
        "carport": areas.async_create("Carport").id,
    }


async def _call(client: MockHAClientWebSocket, **message: Any) -> dict[str, Any]:
    """Send a command, and return its response."""
    await client.send_json_auto_id(message)
    return await client.receive_json()


async def _tick(hass: HomeAssistant, freezer: FrozenDateTimeFactory) -> None:
    """Let the wait before a tick pass."""
    freezer.tick(_PAST_TICK)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()


async def _next_event(client: MockHAClientWebSocket, msg_id: int) -> dict[str, Any]:
    """Return the next event of the subscription, which has to be on its way."""
    await client.send_json_auto_id({"type": "ping"})
    message = await client.receive_json()

    assert message["type"] == "event", f"no event was on its way: {message}"
    assert message["id"] == msg_id
    assert (await client.receive_json())["type"] == "pong"
    return message["event"]


async def test_the_overview_says_what_is_outside(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, house: dict[str, str]
) -> None:
    """Test each floor has outside, each area outside and outside_from."""
    settings = async_get_settings(hass)
    settings.async_set_outside("floor", house["garden"], outside=True)
    settings.async_set_outside("area", house["porch"], outside=True)
    client = await hass_ws_client(hass)

    result = (await _call(client, type=OVERVIEW))["result"]

    assert {floor["id"]: floor["outside"] for floor in result["floors"]} == {
        house["garden"]: True,
        house["ground"]: False,
    }
    assert {
        area["id"]: (area["outside"], area["outside_from"]) for area in result["areas"]
    } == {
        house["lawn"]: (True, "floor"),
        house["porch"]: (True, "area"),
        house["kitchen"]: (False, None),
        house["carport"]: (False, None),
    }


async def test_marking_a_place_ticks(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    house: dict[str, str],
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test an area ticks as itself, a floor as the floor with its areas.

    And the overview asked again on that tick says so.
    """
    client = await hass_ws_client(hass)
    msg_id = (await _call(client, type=SUBSCRIBE))["id"]

    await _call(
        client,
        type="spook/places/update",
        kind="area",
        place_id=house["carport"],
        outside=True,
    )
    await _tick(hass, freezer)

    assert await _next_event(client, msg_id) == {
        "changed": ["areas"],
        "areas": [house["carport"]],
    }

    async_get_settings(hass).async_set_outside("floor", house["ground"], outside=True)
    await _tick(hass, freezer)

    assert await _next_event(client, msg_id) == {
        "changed": ["floors"],
        "areas": sorted([house["porch"], house["kitchen"]]),
    }
    result = (await _call(client, type=OVERVIEW))["result"]
    kitchen = next(area for area in result["areas"] if area["id"] == house["kitchen"])
    assert (kitchen["outside"], kitchen["outside_from"]) == (True, "floor")


async def test_a_changed_level_ticks_and_moves_the_floor(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    house: dict[str, str],
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test an open X-ray hears a new level, and gets the new order on it."""
    floors = fr.async_get(hass)
    floors.async_update(house["garden"], level=0)
    floors.async_update(house["ground"], level=-1)
    client = await hass_ws_client(hass)
    msg_id = (await _call(client, type=SUBSCRIBE))["id"]
    before = (await _call(client, type=OVERVIEW))["result"]
    assert [floor["id"] for floor in before["floors"]] == [
        house["garden"],
        house["ground"],
    ]

    floors.async_update(house["ground"], level=1)
    await _tick(hass, freezer)

    assert (await _next_event(client, msg_id))["changed"] == ["floors"]
    after = (await _call(client, type=OVERVIEW))["result"]
    assert [floor["id"] for floor in after["floors"]] == [
        house["ground"],
        house["garden"],
    ]


async def test_marking_a_floor_outside_moves_the_floors(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    house: dict[str, str],
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test an open X-ray gets the new order once a floor is marked outside.

    The garden has no level, so the house keeps Home Assistant's order.
    Marked outside, it needs none, and the floors that have one are sorted.
    """
    floors = fr.async_get(hass)
    basement = floors.async_create("Basement", level=-1)
    floors.async_update(house["ground"], level=0)
    client = await hass_ws_client(hass)
    msg_id = (await _call(client, type=SUBSCRIBE))["id"]
    before = (await _call(client, type=OVERVIEW))["result"]
    assert [floor["id"] for floor in before["floors"]] == [
        house["garden"],
        house["ground"],
        basement.floor_id,
    ]
    floors.async_reorder([basement.floor_id, house["garden"], house["ground"]])
    await _tick(hass, freezer)
    await _next_event(client, msg_id)
    # Read again, so X-ray holds the new order before the garden is marked.
    reordered = (await _call(client, type=OVERVIEW))["result"]
    assert [floor["id"] for floor in reordered["floors"]] == [
        basement.floor_id,
        house["garden"],
        house["ground"],
    ]

    async_get_settings(hass).async_set_outside("floor", house["garden"], outside=True)
    await _tick(hass, freezer)

    assert (await _next_event(client, msg_id))["changed"] == ["floors"]
    after = (await _call(client, type=OVERVIEW))["result"]
    assert [floor["id"] for floor in after["floors"]] == [
        house["ground"],
        house["garden"],
        basement.floor_id,
    ]


async def test_a_floor_ticks_for_an_area_moved_onto_it_a_moment_ago(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    house: dict[str, str],
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test the floor's areas come from the registry, not what X-ray read.

    X-ray read the carport on no floor. It moves to the garden, and the
    garden is marked before anybody asks again: the carport is outside
    by it now, and the tick says so.
    """
    client = await hass_ws_client(hass)
    msg_id = (await _call(client, type=SUBSCRIBE))["id"]
    assert (await _call(client, type=OVERVIEW))["success"]
    ar.async_get(hass).async_update(house["carport"], floor_id=house["garden"])
    await _tick(hass, freezer)
    await _next_event(client, msg_id)

    async_get_settings(hass).async_set_outside("floor", house["garden"], outside=True)
    await _tick(hass, freezer)

    assert await _next_event(client, msg_id) == {
        "changed": ["floors"],
        "areas": sorted([house["lawn"], house["carport"]]),
    }


async def test_the_same_mark_again_does_not_tick(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    house: dict[str, str],
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a mark that changes nothing tells an open X-ray nothing."""
    settings = async_get_settings(hass)
    settings.async_set_outside("area", house["porch"], outside=True)
    client = await hass_ws_client(hass)
    await _call(client, type=SUBSCRIBE)

    settings.async_set_outside("area", house["porch"], outside=True)
    await _tick(hass, freezer)

    await client.send_json_auto_id({"type": "ping"})
    assert (await client.receive_json())["type"] == "pong"
