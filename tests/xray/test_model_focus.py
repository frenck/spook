"""Tests for X-ray's focus: one thing, its way home, and what it links to.

Read from real registries, like the tests of the model itself.
"""

# pylint: disable=redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry

from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
    floor_registry as fr,
)
import pytest

from custom_components.spook.xray.model import (
    DATA_XRAY,
    LINK_PART_OF,
    LINK_SAME_THING,
    LINK_THROUGH,
    async_focus,
    async_read_model,
    between,
    chain_of,
    neighbours,
    way_home,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

_MAC = "aa:bb:cc:dd:ee:01"


@pytest.fixture(autouse=True)
async def stop_xray(hass: HomeAssistant) -> Any:
    """Stop X-ray after each test, the way Spook unloading does."""
    yield
    if (xray := hass.data.get(DATA_XRAY)) is not None:
        xray.async_stop()


def _entry(hass: HomeAssistant, domain: str) -> MockConfigEntry:
    """Return a config entry of an integration, added to Home Assistant."""
    entry = MockConfigEntry(domain=domain)
    entry.add_to_hass(hass)
    return entry


def _device(
    hass: HomeAssistant, entry: MockConfigEntry, key: str, **kwargs: Any
) -> str:
    """Return the ID of a new device of an integration."""
    return (
        dr.async_get(hass)
        .async_get_or_create(
            config_entry_id=entry.entry_id,
            identifiers={(entry.domain, key)},
            name=kwargs.pop("name", key.title()),
            **kwargs,
        )
        .id
    )


@pytest.fixture
def home(hass: HomeAssistant) -> dict[str, str]:  # pylint: disable=too-many-locals
    """Set up a home with a Zigbee mesh, a relay with a part, and a twin.

    The coordinator in the attic, a router through it, a sensor through the
    router, and a relay through the coordinator with a channel as a part of
    it. A plug on its own that a router of the network also sees, as a
    client through an access point.
    """
    upstairs = fr.async_get(hass).async_create("Upstairs", level=1)
    attic = ar.async_get(hass).async_create("Attic", floor_id=upstairs.floor_id)
    shed = ar.async_get(hass).async_create("Shed")
    registry = dr.async_get(hass)
    zha = _entry(hass, "zha")
    unifi = _entry(hass, "unifi")

    coordinator = _device(hass, zha, "coordinator")
    registry.async_update_device(coordinator, area_id=attic.id)
    router = _device(hass, zha, "router", via_device_id=coordinator)
    sensor = _device(hass, zha, "sensor", via_device_id=router)
    relay = _device(hass, zha, "relay", via_device_id=coordinator)
    channel = registry.async_get_or_create_child(
        config_entry_id=zha.entry_id,
        identifiers={("zha", "relay-1")},
        name="Channel 1",
        parent_device_id=relay,
    ).id

    mac = {(dr.CONNECTION_NETWORK_MAC, _MAC)}
    plug = _device(hass, _entry(hass, "shelly"), "plug", connections=mac)
    registry.async_update_device(plug, area_id=shed.id)
    access_point = _device(hass, unifi, "access point")
    client = _device(hass, unifi, "client", connections=mac, via_device_id=access_point)
    lone = _device(hass, _entry(hass, "hue"), "lamp")

    return {
        "upstairs": upstairs.floor_id,
        "attic": attic.id,
        "shed": shed.id,
        "coordinator": coordinator,
        "router": router,
        "sensor": sensor,
        "relay": relay,
        "channel": channel,
        "plug": plug,
        "access_point": access_point,
        "client": client,
        "lone": lone,
    }


async def test_the_way_home_goes_up_to_the_hub(
    hass: HomeAssistant, home: dict[str, str]
) -> None:
    """Test a sensor goes home over its router to the coordinator.

    A part goes over the device it is part of first.
    """
    model = async_read_model(hass)

    assert way_home(model, home["sensor"]) == [
        {"kind": LINK_THROUGH, "from": home["sensor"], "to": home["router"]},
        {"kind": LINK_THROUGH, "from": home["router"], "to": home["coordinator"]},
    ]
    assert chain_of(home["channel"], way_home(model, home["channel"])) == [
        home["channel"],
        home["relay"],
        home["coordinator"],
    ]
    assert way_home(model, home["channel"])[0]["kind"] == LINK_PART_OF
    assert not way_home(model, home["coordinator"])
    assert not way_home(model, home["lone"])


async def test_the_way_home_runs_through_a_twin(
    hass: HomeAssistant, home: dict[str, str]
) -> None:
    """Test a plug that hangs on nothing goes home through its twin.

    The router's client of the plug connects through an access point, and
    the plug is the same physical thing.
    """
    model = async_read_model(hass)

    # The premise: the plug hangs on nothing itself, its twin does.
    assert model.devices[home["plug"]].hub_id is None
    assert model.devices[home["plug"]].same_as == (home["client"],)

    assert way_home(model, home["plug"]) == [
        {"kind": LINK_SAME_THING, "from": home["plug"], "to": home["client"]},
        {"kind": LINK_THROUGH, "from": home["client"], "to": home["access_point"]},
    ]
    # Its twin hangs on something itself, so it never goes through the plug.
    assert way_home(model, home["client"]) == [
        {"kind": LINK_THROUGH, "from": home["client"], "to": home["access_point"]}
    ]


async def test_a_hub_goes_on_through_its_twin(hass: HomeAssistant) -> None:
    """Test a light goes home over its bridge, then the router's view of it.

    The `same_thing` step is where the chain changes network: before it is
    the hub the light talks to.
    """
    mac = {(dr.CONNECTION_NETWORK_MAC, "00:17:88:00:00:01")}
    hue = _entry(hass, "hue")
    unifi = _entry(hass, "unifi")
    bridge = _device(hass, hue, "bridge", connections=mac)
    light = _device(hass, hue, "light", via_device_id=bridge)
    access_point = _device(hass, unifi, "access point")
    seen_by_router = _device(
        hass, unifi, "client", connections=mac, via_device_id=access_point
    )

    model = async_read_model(hass)

    assert way_home(model, light) == [
        {"kind": LINK_THROUGH, "from": light, "to": bridge},
        {"kind": LINK_SAME_THING, "from": bridge, "to": seen_by_router},
        {"kind": LINK_THROUGH, "from": seen_by_router, "to": access_point},
    ]


async def test_a_loop_in_the_registry_ends(
    hass: HomeAssistant, home: dict[str, str]
) -> None:
    """Test two devices that connect through each other end the walk.

    Home Assistant refuses a device that connects through itself, not two
    that connect through each other.
    """
    registry = dr.async_get(hass)
    with pytest.raises(HomeAssistantError):
        registry.async_update_device(home["lone"], via_device_id=home["lone"])
    registry.async_update_device(home["coordinator"], via_device_id=home["router"])
    device = registry.async_get(home["coordinator"])
    assert device is not None
    assert device.via_device_id == home["router"]

    model = async_read_model(hass)

    assert chain_of(home["sensor"], way_home(model, home["sensor"])) == [
        home["sensor"],
        home["router"],
        home["coordinator"],
    ]
    assert chain_of(home["router"], way_home(model, home["router"])) == [
        home["router"],
        home["coordinator"],
    ]
    links = between(model, home["sensor"], home["channel"])
    assert links is not None
    assert chain_of(home["sensor"], links) == [
        home["sensor"],
        home["router"],
        home["coordinator"],
        home["relay"],
        home["channel"],
    ]


async def test_neighbours_are_only_the_devices_right_next_to_it(
    hass: HomeAssistant, home: dict[str, str]
) -> None:
    """Test what a device links to directly, and what it does not.

    The access point its twin connects through is a link further.
    """
    model = async_read_model(hass)

    assert neighbours(model, home["plug"]) == [
        {"kind": LINK_SAME_THING, "from": home["plug"], "to": home["client"]}
    ]
    assert neighbours(model, home["relay"]) == [
        {"kind": LINK_THROUGH, "from": home["relay"], "to": home["coordinator"]},
        {"kind": LINK_PART_OF, "from": home["channel"], "to": home["relay"]},
    ]
    assert {link["from"] for link in neighbours(model, home["coordinator"])} == {
        home["router"],
        home["relay"],
    }
    assert neighbours(model, home["lone"]) == []


async def test_between_is_the_shortest_chain_or_none(
    hass: HomeAssistant, home: dict[str, str]
) -> None:
    """Test two devices hang together by the shortest chain, through twins too.

    A device with itself is a chain of none. One on its own hangs together
    with nothing.
    """
    model = async_read_model(hass)

    links = between(model, home["sensor"], home["relay"])
    assert links == [
        {"kind": LINK_THROUGH, "from": home["sensor"], "to": home["router"]},
        {"kind": LINK_THROUGH, "from": home["router"], "to": home["coordinator"]},
        {"kind": LINK_THROUGH, "from": home["relay"], "to": home["coordinator"]},
    ]
    assert chain_of(home["sensor"], links) == [
        home["sensor"],
        home["router"],
        home["coordinator"],
        home["relay"],
    ]

    # The plug reaches what its twin connects through.
    assert between(model, home["plug"], home["access_point"]) == way_home(
        model, home["plug"]
    )

    assert between(model, home["sensor"], home["sensor"]) == []
    assert between(model, home["sensor"], home["lone"]) is None
    assert between(model, home["plug"], home["coordinator"]) is None


async def test_the_focus_of_a_device(hass: HomeAssistant, home: dict[str, str]) -> None:
    """Test a device with where it is, its way home, its parts and its twins.

    Each step of the way home says the room it lands in. What connects
    through a hub comes by room, the devices in no room last. Every other
    device named comes once, with its row and its area.
    """
    dr.async_get(hass).async_update_device(home["router"], area_id=home["attic"])
    model = async_read_model(hass)
    attic = {
        "id": home["attic"],
        "name": "Attic",
        "floor": home["upstairs"],
        "icon": None,
        # The coordinator and the router.
        "things": 2,
    }
    upstairs = {"id": home["upstairs"], "name": "Upstairs", "level": 1, "icon": None}

    relay = async_focus(hass, model, device_id=home["relay"])
    assert relay is not None
    assert relay["entity"] is None
    assert relay["device"]["id"] == home["relay"]
    # The relay has no room, its coordinator does.
    assert relay["area"] is None
    assert relay["floor"] is None
    assert relay["way_home"] == [
        {
            "kind": LINK_THROUGH,
            "from": home["relay"],
            "to": home["coordinator"],
            "area": attic,
            "floor": upstairs,
            "area_inherited": False,
            "area_from_whole": False,
        }
    ]
    assert relay["parts"] == [home["channel"]]
    assert relay["behind"] == []
    assert set(relay["others"]) == {home["coordinator"], home["channel"]}
    assert relay["others"][home["coordinator"]]["area"] == home["attic"]
    assert relay["others"][home["coordinator"]]["kind"] == "hub"
    assert relay["pages"] == {
        "device": f"/config/devices/device/{home['relay']}",
        "entities": {},
    }

    coordinator = async_focus(hass, model, device_id=home["coordinator"])
    assert coordinator is not None
    assert coordinator["area"] == attic
    assert coordinator["floor"] == upstairs
    assert coordinator["behind"] == [
        {"area": attic, "floor": upstairs, "devices": [home["router"]]},
        {"area": None, "floor": None, "devices": [home["relay"]]},
    ]
    assert coordinator["way_home"] == []

    plug = async_focus(hass, model, device_id=home["plug"])
    assert plug is not None
    assert plug["device"]["same_as"] == [home["client"]]
    assert set(plug["others"]) == {home["client"], home["access_point"]}
    # The router's client is in the shed because the plug is.
    assert plug["way_home"][0]["area"]["id"] == home["shed"]
    assert plug["way_home"][0]["area_inherited"] is True
    # Two devices in the shed, one thing: the overview counts it once too.
    assert len(model.devices_in[home["shed"]]) == 2  # noqa: PLR2004
    assert plug["area"]["things"] == 1
    assert plug["way_home"][0]["area"]["things"] == 1

    assert async_focus(hass, model, device_id="nothing") is None


async def test_the_focus_of_an_entity(
    hass: HomeAssistant, home: dict[str, str]
) -> None:
    """Test an entity with its device, and its entities grouped.

    Main ones as an area shows them, the ones placed elsewhere with their
    area, the rest counted. An entity without a device has no device, and
    its settings open on the list of entities.
    """
    entities = er.async_get(hass)
    zha = hass.config_entries.async_entries("zha")[0]
    hall = ar.async_get(hass).async_create("Hall")
    temperature = entities.async_get_or_create(
        "sensor", "zha", "temperature", config_entry=zha, device_id=home["sensor"]
    )
    moved = entities.async_get_or_create(
        "binary_sensor",
        "zha",
        "motion",
        config_entry=zha,
        device_id=home["sensor"],
        # Home Assistant only places an entity with a name of its own.
        original_name="Motion",
    )
    entities.async_update_entity(moved.entity_id, area_id=hall.id)
    entities.async_get_or_create(
        "sensor",
        "zha",
        "rssi",
        config_entry=zha,
        device_id=home["sensor"],
        entity_category=er.EntityCategory.DIAGNOSTIC,
    )
    helper = entities.async_get_or_create("input_boolean", "input_boolean", "guest")
    entities.async_update_entity(helper.entity_id, area_id=hall.id)

    model = async_read_model(hass)

    focus = async_focus(hass, model, entity_id=temperature.entity_id)
    assert focus is not None
    assert focus["entity"] == {
        "entity_id": temperature.entity_id,
        "name": temperature.entity_id,
        "domain": "sensor",
        "icon": None,
        "area": None,
        "device": home["sensor"],
        "main": True,
        "disabled": False,
    }
    assert focus["device"]["id"] == home["sensor"]
    assert [row["entity_id"] for row in focus["device"]["entities"]] == [
        temperature.entity_id
    ]
    assert focus["device"]["entities_elsewhere"] == [
        {
            "entity_id": moved.entity_id,
            "name": moved.entity_id,
            "domain": "binary_sensor",
            "icon": None,
            "area": hall.id,
        }
    ]
    assert focus["device"]["entities_not_shown"] == 1
    assert focus["pages"]["entities"] == {
        temperature.entity_id: (
            f"/config/devices/device/{home['sensor']}"
            f"?more-info-entity-id={temperature.entity_id}&more-info-view=settings"
        ),
        moved.entity_id: (
            f"/config/devices/device/{home['sensor']}"
            f"?more-info-entity-id={moved.entity_id}&more-info-view=settings"
        ),
    }
    assert [step["to"] for step in focus["way_home"]] == [
        home["router"],
        home["coordinator"],
    ]

    loose = async_focus(hass, model, entity_id=helper.entity_id)
    assert loose is not None
    assert loose["device"] is None
    assert loose["area"]["id"] == hall.id
    assert loose["way_home"] == []
    assert loose["others"] == {}
    assert loose["pages"] == {
        "device": None,
        "entities": {
            helper.entity_id: (
                f"/config/entities?more-info-entity-id={helper.entity_id}"
                "&more-info-view=settings"
            )
        },
    }

    assert async_focus(hass, model, entity_id="sensor.nothing") is None
