"""Tests for spook/places/list and spook/places/update.

What the panel reads to show which floors and areas are outside, and marks
them with. The shape is what the Settings page and X-ray's room are built
against, so it is pinned here key for key.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import pytest

from homeassistant.components import websocket_api
from homeassistant.core import callback
from homeassistant.helpers import area_registry as ar, floor_registry as fr
from homeassistant.helpers.dispatcher import async_dispatcher_connect

from custom_components.spook.base.settings import (
    SIGNAL_OUTSIDE_CHANGED,
    async_get_settings,
)

from tests.bare_spook_helpers import bare_spook

if TYPE_CHECKING:
    from pytest_homeassistant.typing import MockHAClientWebSocket, WebSocketGenerator

    from homeassistant.core import HomeAssistant

LIST = "spook/places/list"
UPDATE = "spook/places/update"


@pytest.fixture(name="set_up_spook")
async def fixture_set_up_spook(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    skip_dependency_setup: None,
) -> None:
    """Set Spook up bare."""
    _ = skip_dependency_setup
    await bare_spook(hass, monkeypatch)()


@pytest.fixture(name="house")
def fixture_house(hass: HomeAssistant, set_up_spook: None) -> dict[str, str]:
    """Return the IDs of a house, made out of order and then put in one.

    Home Assistant's order is the one somebody put them in, not their
    names or levels.
    """
    _ = set_up_spook
    floors = fr.async_get(hass)
    areas = ar.async_get(hass)
    ground = floors.async_create("Ground floor", level=0)
    garden = floors.async_create("Garden", level=-1, icon="mdi:flower")
    shed = areas.async_create("Shed", floor_id=garden.floor_id)
    kitchen = areas.async_create("Kitchen", floor_id=ground.floor_id)
    porch = areas.async_create("Porch", floor_id=ground.floor_id, icon="mdi:door")
    carport = areas.async_create("Carport")
    floors.async_reorder([garden.floor_id, ground.floor_id])
    areas.async_reorder([porch.id, kitchen.id, shed.id, carport.id])
    return {
        "ground": ground.floor_id,
        "garden": garden.floor_id,
        "shed": shed.id,
        "kitchen": kitchen.id,
        "porch": porch.id,
        "carport": carport.id,
    }


@pytest.fixture(name="client")
async def fixture_client(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: None
) -> MockHAClientWebSocket:
    """Return an administrator's connection to Spook."""
    _ = set_up_spook
    return await hass_ws_client(hass)


async def _ask(client: MockHAClientWebSocket, **message: Any) -> dict[str, Any]:
    """Send one command, and return the whole answer."""
    await client.send_json_auto_id(message)
    return await client.receive_json()


async def test_the_list(
    hass: HomeAssistant, client: MockHAClientWebSocket, house: dict[str, str]
) -> None:
    """Test every floor and area, in Home Assistant's order, with what is outside."""
    settings = async_get_settings(hass)
    settings.async_set_outside("floor", house["garden"], outside=True)
    settings.async_set_outside("area", house["porch"], outside=True)

    response = await _ask(client, type=LIST)

    assert response["success"], response
    assert response["result"] == {
        "floors": [
            {
                "id": house["garden"],
                "name": "Garden",
                "level": -1,
                "icon": "mdi:flower",
                "outside": True,
            },
            {
                "id": house["ground"],
                "name": "Ground floor",
                "level": 0,
                "icon": None,
                "outside": False,
            },
        ],
        "areas": [
            {
                "id": house["porch"],
                "name": "Porch",
                "floor": house["ground"],
                "icon": "mdi:door",
                "outside": True,
                "outside_from": "area",
            },
            {
                "id": house["kitchen"],
                "name": "Kitchen",
                "floor": house["ground"],
                "icon": None,
                "outside": False,
                "outside_from": None,
            },
            {
                "id": house["shed"],
                "name": "Shed",
                "floor": house["garden"],
                "icon": None,
                "outside": True,
                "outside_from": "floor",
            },
            {
                "id": house["carport"],
                "name": "Carport",
                "floor": None,
                "icon": None,
                "outside": False,
                "outside_from": None,
            },
        ],
    }


async def test_marking_a_floor_and_an_area(
    hass: HomeAssistant, client: MockHAClientWebSocket, house: dict[str, str]
) -> None:
    """Test each is marked, and the answer is the list as it is now."""
    response = await _ask(
        client, type=UPDATE, kind="floor", place_id=house["garden"], outside=True
    )

    assert response["success"], response
    assert response["result"] == (await _ask(client, type=LIST))["result"]
    assert async_get_settings(hass).outside_floors == {house["garden"]}

    response = await _ask(
        client, type=UPDATE, kind="area", place_id=house["carport"], outside=True
    )
    assert response["success"], response
    carport = next(
        area for area in response["result"]["areas"] if area["id"] == house["carport"]
    )
    assert carport["outside_from"] == "area"

    response = await _ask(
        client, type=UPDATE, kind="floor", place_id=house["garden"], outside=False
    )
    assert response["success"], response
    assert async_get_settings(hass).outside_floors == frozenset()
    assert async_get_settings(hass).outside_areas == {house["carport"]}


async def test_marking_what_already_is_is_no_change(
    hass: HomeAssistant, client: MockHAClientWebSocket, house: dict[str, str]
) -> None:
    """Test the same mark twice succeeds both times, and is heard once."""
    heard: list[tuple[str, str]] = []

    @callback
    def _hear(kind: str, place_id: str) -> None:
        heard.append((kind, place_id))

    async_dispatcher_connect(hass, SIGNAL_OUTSIDE_CHANGED, _hear)

    for _ in range(2):
        response = await _ask(
            client, type=UPDATE, kind="area", place_id=house["porch"], outside=True
        )
        assert response["success"], response

    assert heard == [("area", house["porch"])]
    assert async_get_settings(hass).outside_areas == {house["porch"]}


@pytest.mark.parametrize(
    ("kind", "place_id"),
    [
        ("floor", "attic"),
        ("area", "attic"),
        # A floor is no area, and the other way around.
        ("area", "garden"),
        ("floor", "porch"),
    ],
)
async def test_an_unknown_place_is_refused(
    hass: HomeAssistant,
    client: MockHAClientWebSocket,
    house: dict[str, str],
    kind: str,
    place_id: str,
) -> None:
    """Test a floor or area that is not there is refused, and nothing is kept."""
    _ = house
    response = await _ask(
        client, type=UPDATE, kind=kind, place_id=place_id, outside=True
    )

    assert not response["success"]
    assert response["error"]["code"] == websocket_api.ERR_NOT_FOUND
    assert response["error"]["message"] == f"There is no {kind} {place_id}."
    settings = async_get_settings(hass)
    assert settings.outside_floors == frozenset()
    assert settings.outside_areas == frozenset()


async def test_a_kind_it_does_not_know_is_refused(
    client: MockHAClientWebSocket, house: dict[str, str]
) -> None:
    """Test only a floor or an area can be marked."""
    response = await _ask(
        client, type=UPDATE, kind="label", place_id=house["porch"], outside=True
    )

    assert not response["success"]
    assert response["error"]["code"] == websocket_api.ERR_INVALID_FORMAT


@pytest.mark.parametrize(
    "message",
    [
        {"type": LIST},
        {"type": UPDATE, "kind": "area", "place_id": "porch", "outside": True},
    ],
)
async def test_for_administrators_only(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
    house: dict[str, str],
    message: dict[str, Any],
) -> None:
    """Test a user without admin rights reads and changes nothing."""
    _ = house
    client = await hass_ws_client(hass, hass_read_only_access_token)

    response = await _ask(client, **message)

    assert not response["success"]
    assert response["error"]["code"] == websocket_api.ERR_UNAUTHORIZED
    assert async_get_settings(hass).outside_areas == frozenset()
