"""Tests for X-ray's model of the home, read from real registries."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry, async_fire_time_changed

from homeassistant.const import STATE_UNAVAILABLE
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
    floor_registry as fr,
)
from homeassistant.helpers.dispatcher import async_dispatcher_connect

from custom_components.spook import llm_tools, xray as xray_module
from custom_components.spook.xray import (
    DATA_XRAY,
    KIND_DEVICE,
    KIND_HUB,
    KIND_SERVICE,
    LINK_PART_OF,
    LINK_SAME_THING,
    LINK_THROUGH,
    SIGNAL_XRAY_CHANGED,
    STATE_DEVICE_UNAVAILABLE,
    STATE_DISABLED,
    STATE_OK,
    async_area,
    async_get_xray,
    async_overview,
    async_read_model,
)
import pytest
from tests.device_registry_helpers import simulate_composite_split

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory

    from homeassistant.core import HomeAssistant

    from custom_components.spook.xray import Model

# Past the wait before a tick, so the tick went.
_PAST_TICK = timedelta(seconds=2)

_MAC = "aa:bb:cc:dd:ee:01"

# The emptiest battery of a device, 12.4 percent, rounded.
_EMPTIEST = 12


def _entry(hass: HomeAssistant, domain: str) -> MockConfigEntry:
    """Return a config entry of an integration, added to Home Assistant."""
    entry = MockConfigEntry(domain=domain)
    entry.add_to_hass(hass)
    return entry


def _device(
    hass: HomeAssistant, domain: str, key: str, **kwargs: Any
) -> dr.DeviceEntry:
    """Return a new device of an integration."""
    return dr.async_get(hass).async_get_or_create(
        config_entry_id=_entry(hass, domain).entry_id,
        identifiers={(domain, key)},
        name=kwargs.pop("name", key.title()),
        **kwargs,
    )


async def _pass(hass: HomeAssistant, freezer: FrozenDateTimeFactory) -> None:
    """Let the tick's wait go by, and what waited for it run."""
    freezer.tick(_PAST_TICK)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()


@pytest.fixture(autouse=True)
async def stop_xray(hass: HomeAssistant) -> Any:
    """Stop X-ray after each test, the way Spook unloading does."""
    yield
    if (xray := hass.data.get(DATA_XRAY)) is not None:
        xray.async_stop()


@pytest.fixture
def ticks(hass: HomeAssistant) -> list[tuple[list[str], set[str | None]]]:
    """Return the ticks sent, as they come."""
    sent: list[tuple[list[str], set[str | None]]] = []
    async_dispatcher_connect(
        hass,
        SIGNAL_XRAY_CHANGED,
        lambda changed, areas: sent.append((changed, set(areas))),
    )
    return sent


async def test_devices_sharing_a_connection_are_one_thing(hass: HomeAssistant) -> None:
    """Test a plug that the router also sees is one thing, in two devices.

    Since Home Assistant 2026.8 a device belongs to one integration, so the
    plug and the router's client are two devices. The join goes on through
    a third that shares another connection with one of them.
    """
    plug = _device(
        hass, "shelly", "plug", connections={(dr.CONNECTION_NETWORK_MAC, _MAC)}
    )
    client = _device(
        hass, "unifi", "client", connections={(dr.CONNECTION_NETWORK_MAC, _MAC)}
    )
    beacon = _device(
        hass,
        "bluetooth",
        "beacon",
        connections={
            (dr.CONNECTION_BLUETOOTH, "AA:BB:CC:DD:EE:02"),
            (dr.CONNECTION_NETWORK_MAC, _MAC),
        },
    )
    alone = _device(
        hass,
        "hue",
        "lamp",
        connections={(dr.CONNECTION_NETWORK_MAC, "11:22:33:44:55:66")},
    )

    # The premise: Home Assistant keeps them apart, sharing the MAC.
    sharing = dr.async_get(hass).async_get_devices(
        connections={(dr.CONNECTION_NETWORK_MAC, _MAC)}
    )
    assert {device.id for device in sharing} == {plug.id, client.id, beacon.id}

    model = async_read_model(hass)

    assert model.devices[plug.id].same_as == tuple(sorted((client.id, beacon.id)))
    assert model.devices[client.id].same_as == tuple(sorted((plug.id, beacon.id)))
    assert model.devices[alone.id].same_as == ()


async def test_a_device_without_a_room_is_where_its_twin_is(
    hass: HomeAssistant,
) -> None:
    """Test the router's view of a plug in the kitchen is in the kitchen.

    It has no area of its own, so it would wait for a room forever. One
    with an area of its own stays in that one.
    """
    kitchen = ar.async_get(hass).async_create("Kitchen")
    hall = ar.async_get(hass).async_create("Hall")
    registry = dr.async_get(hass)
    mac = {(dr.CONNECTION_NETWORK_MAC, _MAC)}
    plug = _device(hass, "shelly", "plug", connections=mac)
    client = _device(hass, "unifi", "client", connections=mac)
    tracker = _device(hass, "fritz", "client", connections=mac)
    registry.async_update_device(plug.id, area_id=kitchen.id)
    registry.async_update_device(tracker.id, area_id=kitchen.id)

    model = async_read_model(hass)

    assert model.devices[client.id].area_id == kitchen.id
    assert None not in model.devices_in

    # Twins that disagree leave it to the user, every time.
    registry.async_update_device(tracker.id, area_id=hall.id)
    for _ in range(5):
        assert async_read_model(hass).devices[client.id].area_id is None
    assert async_read_model(hass).devices[tracker.id].area_id == hall.id


async def test_devices_split_from_one_are_one_thing(hass: HomeAssistant) -> None:
    """Test devices Home Assistant split from one old device are one thing.

    Without a connection in common: the old ID is all they share.
    """
    registry = dr.async_get(hass)
    hue = _device(hass, "hue", "lamp")
    homekit = _device(hass, "homekit_controller", "lamp")
    other = _device(hass, "zha", "lamp")
    simulate_composite_split(registry, hue, "old")
    simulate_composite_split(registry, homekit, "old")
    simulate_composite_split(registry, other, "another")

    model = async_read_model(hass)

    assert model.devices[hue.id].same_as == (homekit.id,)
    assert model.devices[homekit.id].same_as == (hue.id,)
    assert model.devices[other.id].same_as == ()


async def test_a_hub_is_what_others_connect_through(hass: HomeAssistant) -> None:
    """Test a coordinator is a hub, and knows what connects through it."""
    coordinator = _device(hass, "zha", "coordinator")
    sensor = _device(hass, "zha", "sensor", via_device_id=coordinator.id)
    bulb = _device(hass, "zha", "bulb", via_device_id=coordinator.id)
    sun = _device(hass, "sun", "sun", entry_type=dr.DeviceEntryType.SERVICE)

    model = async_read_model(hass)

    assert model.devices[coordinator.id].kind == KIND_HUB
    assert set(model.devices[coordinator.id].behind) == {sensor.id, bulb.id}
    assert model.devices[sensor.id].hub_id == coordinator.id
    assert model.devices[sensor.id].kind == KIND_DEVICE
    assert model.devices[sun.id].kind == KIND_SERVICE


async def test_a_child_device_is_where_its_parent_is(hass: HomeAssistant) -> None:
    """Test a child device without an area of its own is in its parent's.

    One with an area of its own is in that one.
    """
    registry = dr.async_get(hass)
    kitchen = ar.async_get(hass).async_create("Kitchen")
    hall = ar.async_get(hass).async_create("Hall")
    entry = _entry(hass, "shelly")
    parent = registry.async_get_or_create(
        config_entry_id=entry.entry_id, identifiers={("shelly", "pro")}, name="Pro 4"
    )
    registry.async_update_device(parent.id, area_id=kitchen.id)
    left = registry.async_get_or_create_child(
        config_entry_id=entry.entry_id,
        identifiers={("shelly", "pro-1")},
        name="Channel 1",
        parent_device_id=parent.id,
    )
    right = registry.async_get_or_create_child(
        config_entry_id=entry.entry_id,
        identifiers={("shelly", "pro-2")},
        name="Channel 2",
        parent_device_id=parent.id,
    )
    registry.async_update_child_device(right.id, area_id=hall.id)

    model = async_read_model(hass)

    assert model.devices[left.id].part_of == parent.id
    assert model.devices[left.id].area_id == kitchen.id
    assert model.devices[right.id].area_id == hall.id
    assert model.devices_in[kitchen.id] == (left.id, parent.id)

    # The part in the hall links to its device in the kitchen.
    links = async_area(hass, model, hall.id)
    assert links is not None
    assert links["links"] == [
        {
            "kind": LINK_PART_OF,
            "from": right.id,
            "to": parent.id,
            "outside": parent.id,
            "outside_area": kitchen.id,
        }
    ]


async def test_the_overview_groups_by_floor_and_area(hass: HomeAssistant) -> None:
    """Test the overview: floors, areas in the user's order, no room, services."""
    ground = fr.async_get(hass).async_create("Ground floor", level=0)
    kitchen = ar.async_get(hass).async_create("Kitchen", floor_id=ground.floor_id)
    shed = ar.async_get(hass).async_create("Shed")
    registry = dr.async_get(hass)
    lamp = _device(hass, "hue", "lamp", name="Lamp")
    kettle = _device(hass, "shelly", "kettle", name="Kettle")
    for device in (lamp, kettle):
        registry.async_update_device(device.id, area_id=kitchen.id)
    loose = _device(hass, "zha", "button", name="Button")
    sun = _device(hass, "sun", "sun", entry_type=dr.DeviceEntryType.SERVICE)

    overview = async_overview(hass, async_read_model(hass))

    assert overview["floors"] == [
        {
            "id": ground.floor_id,
            "name": "Ground floor",
            "level": 0,
            "icon": None,
            "areas": [kitchen.id],
        }
    ]
    assert [area["id"] for area in overview["areas"]] == [kitchen.id, shed.id]
    assert overview["areas"][0]["devices"] == [kettle.id, lamp.id]
    assert overview["areas"][1] == {
        "id": shed.id,
        "name": "Shed",
        "floor": None,
        "icon": None,
        "devices": [],
    }
    assert overview["no_room"] == [loose.id]
    assert overview["services"] == [sun.id]
    assert {row["id"]: row for row in overview["devices"]}[lamp.id] == {
        "id": lamp.id,
        "name": "Lamp",
        "kind": KIND_DEVICE,
        "integration": "hue",
        "hub": None,
        "part_of": None,
        "same_as": [],
        "state": STATE_OK,
        "battery": None,
    }
    assert overview["counts"] == {
        "floors": 1,
        "areas": 2,
        "devices": 4,
        "entities": 0,
        "hubs": 0,
        "no_room": 1,
        "services": 1,
        "unavailable": 0,
        "disabled": 0,
    }


async def test_the_state_of_a_device_comes_from_its_entities(
    hass: HomeAssistant,
) -> None:
    """Test a device is unavailable when none of its entities says otherwise.

    That includes entities with no state at all, like when the integration
    did not load. A disabled entity does not count. The battery is the
    emptiest one it says.
    """
    entities = er.async_get(hass)
    registry = dr.async_get(hass)
    entry = _entry(hass, "zha")

    def device(key: str) -> dr.DeviceEntry:
        return registry.async_get_or_create(
            config_entry_id=entry.entry_id, identifiers={("zha", key)}, name=key
        )

    def entity(device: dr.DeviceEntry, key: str, **kwargs: Any) -> str:
        domain = kwargs.pop("domain", "sensor")
        return entities.async_get_or_create(
            domain, "zha", key, config_entry=entry, device_id=device.id, **kwargs
        ).entity_id

    gone = device("gone")
    hass.states.async_set(entity(gone, "gone_1"), STATE_UNAVAILABLE)
    entity(gone, "gone_2")
    hass.states.async_set(
        entity(gone, "gone_off", disabled_by=er.RegistryEntryDisabler.USER), "on"
    )

    fine = device("fine")
    hass.states.async_set(entity(fine, "fine_1"), STATE_UNAVAILABLE)
    hass.states.async_set(entity(fine, "fine_2"), "21")
    hass.states.async_set(
        entity(fine, "battery_1", original_device_class="battery"), "57"
    )
    hass.states.async_set(
        entity(fine, "battery_2", original_device_class="battery"), "12.4"
    )
    hass.states.async_set(
        entity(fine, "battery_3", original_device_class="battery"), "unknown"
    )

    off = device("off")
    registry.async_update_device(off.id, disabled_by=dr.DeviceEntryDisabler.USER)
    empty = device("empty")

    rows = {
        row["id"]: row
        for row in async_overview(hass, async_read_model(hass))["devices"]
    }

    assert rows[gone.id]["state"] == STATE_DEVICE_UNAVAILABLE
    assert rows[fine.id]["state"] == STATE_OK
    assert rows[fine.id]["battery"] == _EMPTIEST
    assert rows[off.id]["state"] == STATE_DISABLED
    assert rows[empty.id]["state"] == STATE_OK
    assert rows[empty.id]["battery"] is None


async def test_an_area_has_devices_entities_and_links_out(  # pylint: disable=too-many-locals
    hass: HomeAssistant,
) -> None:
    """Test one area: its devices with main entities, loose ones, links out.

    A setting or a hidden entity is not a main one. An entity placed in
    another area than its device is in that other area, on its own.
    """
    areas = ar.async_get(hass)
    attic = areas.async_create("Attic")
    hall = areas.async_create("Hall")
    office = areas.async_create("Office")
    registry = dr.async_get(hass)
    entities = er.async_get(hass)
    entry = _entry(hass, "zha")
    coordinator = registry.async_get_or_create(
        config_entry_id=entry.entry_id, identifiers={("zha", "stick")}, name="Stick"
    )
    sensor = registry.async_get_or_create(
        config_entry_id=entry.entry_id,
        identifiers={("zha", "sensor")},
        name="Sensor",
        via_device_id=coordinator.id,
    )
    smoke = registry.async_get_or_create(
        config_entry_id=entry.entry_id,
        identifiers={("zha", "smoke")},
        name="Smoke",
        via_device_id=coordinator.id,
    )
    registry.async_update_device(coordinator.id, area_id=attic.id)
    registry.async_update_device(smoke.id, area_id=attic.id)
    registry.async_update_device(sensor.id, area_id=hall.id)
    unifi = _device(
        hass, "unifi", "sensor", connections={(dr.CONNECTION_NETWORK_MAC, _MAC)}
    )
    # Put elsewhere by hand, or it would be in the hall with its twin.
    registry.async_update_device(unifi.id, area_id=office.id)
    button = _device(hass, "zha", "button")
    registry.async_update_device(
        sensor.id, new_connections={(dr.CONNECTION_NETWORK_MAC, _MAC)}
    )

    def entity(key: str, **kwargs: Any) -> str:
        entity_id = entities.async_get_or_create(
            "sensor", "zha", key, config_entry=entry, device_id=sensor.id, **kwargs
        ).entity_id
        hass.states.async_set(entity_id, "1", {"friendly_name": key.title()})
        return entity_id

    temperature = entity("temperature")
    entity("signal", entity_category=er.EntityCategory.DIAGNOSTIC)
    entity("hidden", hidden_by=er.RegistryEntryHider.USER)
    # Only an entity with a name of its own can have an area of its own.
    moved = entity("moved", original_name="Moved")
    entities.async_update_entity(moved, area_id=attic.id)
    helper = entities.async_get_or_create("input_boolean", "input_boolean", "guest")
    entities.async_update_entity(helper.entity_id, area_id=attic.id)

    model = async_read_model(hass)
    hall_view = async_area(hass, model, hall.id)
    attic_view = async_area(hass, model, attic.id)
    assert hall_view is not None
    assert attic_view is not None

    assert [device["id"] for device in hall_view["devices"]] == [sensor.id]
    assert hall_view["devices"][0]["entities"] == [
        {"entity_id": temperature, "name": "Temperature", "domain": "sensor"}
    ]
    assert hall_view["entities"] == []
    assert hall_view["links"] == [
        {
            "kind": LINK_THROUGH,
            "from": sensor.id,
            "to": coordinator.id,
            "outside": coordinator.id,
            "outside_area": attic.id,
        },
        {
            "kind": LINK_SAME_THING,
            "from": sensor.id,
            "to": unifi.id,
            "outside": unifi.id,
            "outside_area": office.id,
        },
    ]
    assert hall_view["others"] == {
        coordinator.id: {"name": "Stick", "area": attic.id},
        unifi.id: {"name": "Sensor", "area": office.id},
    }

    assert [row["entity_id"] for row in attic_view["entities"]] == [
        helper.entity_id,
        moved,
    ]
    # The other way around: the sensor in the hall connects through here.
    # The smoke detector does too, but from in here: no link leaves.
    assert attic_view["links"] == [
        {
            "kind": LINK_THROUGH,
            "from": sensor.id,
            "to": coordinator.id,
            "outside": sensor.id,
            "outside_area": hall.id,
        }
    ]

    # The devices in no room yet, and an area that does not exist.
    no_room = async_area(hass, model, None)
    assert no_room is not None
    assert no_room["area"] is None
    assert [device["id"] for device in no_room["devices"]] == [button.id]
    assert async_area(hass, model, "nowhere") is None


async def test_it_is_read_at_the_first_ask_and_kept(hass: HomeAssistant) -> None:
    """Test the model is read when first asked, not before, and then kept."""
    xray = async_get_xray(hass)
    assert not xray.built

    first = await xray.async_index()

    assert xray.built
    assert await xray.async_index() is first


async def test_a_change_that_does_not_matter_is_not_heard(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    ticks: list[tuple[list[str], set[str | None]]],
) -> None:
    """Test a new firmware version leaves the model as it is, and no tick.

    The premise: the registry does say so, with an event.
    """
    lamp = _device(hass, "hue", "lamp")
    xray = async_get_xray(hass)
    model = await xray.async_index()
    heard: list[Any] = []
    hass.bus.async_listen(dr.EVENT_DEVICE_REGISTRY_UPDATED, heard.append)

    dr.async_get(hass).async_update_device(lamp.id, sw_version="2.0")
    await hass.async_block_till_done()
    await _pass(hass, freezer)

    assert len(heard) == 1
    assert await xray.async_index() is model
    assert ticks == []


async def test_a_move_is_read_again_and_ticks_once(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
    ticks: list[tuple[list[str], set[str | None]]],
) -> None:
    """Test moving devices reads the model again, with one tick for the lot.

    The tick says what changed, and which areas: where they were, and
    where they are now. Not read again before it is asked for.
    """
    areas = ar.async_get(hass)
    kitchen = areas.async_create("Kitchen")
    hall = areas.async_create("Hall")
    lamp = _device(hass, "hue", "lamp")
    plug = _device(hass, "shelly", "plug")
    registry = dr.async_get(hass)
    registry.async_update_device(lamp.id, area_id=kitchen.id)
    xray = async_get_xray(hass)
    model = await xray.async_index()
    reads: list[None] = []

    def counted_read(hass: HomeAssistant) -> Model:
        reads.append(None)
        return async_read_model(hass)

    monkeypatch.setattr(xray_module, "async_read_model", counted_read)

    registry.async_update_device(lamp.id, area_id=hall.id)
    registry.async_update_device(plug.id, area_id=kitchen.id)
    await hass.async_block_till_done()

    assert ticks == []
    await _pass(hass, freezer)

    assert ticks == [(["devices"], {kitchen.id, hall.id, None})]
    # Not even once the wait of a search index went by.
    freezer.tick(timedelta(seconds=11))
    async_fire_time_changed(hass)
    await hass.async_block_till_done()
    assert not reads

    moved = await xray.async_index()
    assert reads == [None]
    assert moved is not model
    assert moved.devices[lamp.id].area_id == hall.id


async def test_a_new_twin_ticks_for_where_it_lands(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    ticks: list[tuple[list[str], set[str | None]]],
) -> None:
    """Test a client that turns out to be the plug in the kitchen ticks there.

    Its own area does not change: it has none. Where it is does.
    """
    kitchen = ar.async_get(hass).async_create("Kitchen")
    registry = dr.async_get(hass)
    plug = _device(
        hass, "shelly", "plug", connections={(dr.CONNECTION_NETWORK_MAC, _MAC)}
    )
    registry.async_update_device(plug.id, area_id=kitchen.id)
    client = _device(hass, "unifi", "client")
    xray = async_get_xray(hass)
    await xray.async_index()

    registry.async_update_device(
        client.id, new_connections={(dr.CONNECTION_NETWORK_MAC, _MAC)}
    )
    await _pass(hass, freezer)

    assert ticks == [(["devices"], {kitchen.id, None})]
    assert (await xray.async_index()).devices[client.id].area_id == kitchen.id


async def test_connections_are_not_mixed_up(hass: HomeAssistant) -> None:
    """Test connections that read the same when glued together stay apart."""
    one = _device(hass, "zha", "one", connections={("a", "b:c")})
    other = _device(hass, "hue", "other", connections={("a:b", "c")})

    model = async_read_model(hass)

    assert model.devices[one.id].same_as == ()
    assert model.devices[other.id].same_as == ()


async def test_an_entity_moving_ticks_for_both_areas(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    ticks: list[tuple[list[str], set[str | None]]],
) -> None:
    """Test an entity placed elsewhere than its device ticks for both areas.

    Even before anything read the model: the change says where it was.
    """
    areas = ar.async_get(hass)
    kitchen = areas.async_create("Kitchen")
    hall = areas.async_create("Hall")
    lamp = _device(hass, "hue", "lamp")
    dr.async_get(hass).async_update_device(lamp.id, area_id=kitchen.id)
    entity = er.async_get(hass).async_get_or_create(
        "light", "hue", "lamp", device_id=lamp.id, original_name="Reading light"
    )
    async_get_xray(hass)

    er.async_get(hass).async_update_entity(entity.entity_id, area_id=hall.id)
    await _pass(hass, freezer)

    assert ticks == [(["entities"], {kitchen.id, hall.id})]


async def test_it_stops_with_the_tools(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    ticks: list[tuple[list[str], set[str | None]]],
) -> None:
    """Test X-ray stops following when Spook's tools are put away.

    A tick on its way when it stops is not sent.
    """
    put_away = await llm_tools.async_setup_spook_tools(hass)
    xray = async_get_xray(hass)
    await xray.async_index()
    areas = ar.async_get(hass)
    areas.async_create("Kitchen")

    put_away()
    await _pass(hass, freezer)

    assert DATA_XRAY not in hass.data
    assert not xray.built
    assert ticks == []
    areas.async_create("Hall")
    await _pass(hass, freezer)
    assert ticks == []
