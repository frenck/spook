"""Tests for X-ray's model of the home, read from real registries."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from pytest_homeassistant.common import MockConfigEntry, async_fire_time_changed

from homeassistant.const import PERCENTAGE, STATE_ON, STATE_UNAVAILABLE, EntityCategory
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
    floor_registry as fr,
)
from homeassistant.components.energy.data import async_get_manager
from homeassistant.loader import IntegrationNotFound, async_get_integration
from homeassistant.util import dt as dt_util

from custom_components.spook.energy_dashboard.home_batteries import (
    async_setup_home_batteries,
)
from custom_components.spook.llm_tools import base as llm_tools
from custom_components.spook.xray import model as xray_module
from custom_components.spook.house.tools import async_low_batteries
from custom_components.spook.base.settings import (
    LOW_BATTERY_LEVEL,
    XRAY_IN_SIDEBAR,
    async_get_settings,
)
from custom_components.spook.xray.model import (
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
    async_focus,
    async_get_xray,
    async_integration_names,
    async_overview,
    ModelDevice,
    async_read_model,
)
from custom_components.spook.xray.unreachable import Unreachable
from custom_components.spook.xray.model import (  # pylint: disable=ungrouped-imports
    _ENTITY_FIELDS,
    _twin_leaders,
)
from custom_components.spook.xray.usage import async_ways_in
import pytest
from tests import registry_reads
from tests.device_registry_helpers import simulate_composite_split
from tests.dispatcher_helpers import listen
from tests.battery_device_helpers import (
    HELIOS,
    SOLIS,
    BatteryDeviceParts,
    add_battery_device,
    async_follow_exclusions,
)
from tests.home_battery_helpers import async_make_home_battery
from tests.energy_settings_helpers import async_save_energy

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory

    from homeassistant.core import HomeAssistant

    from custom_components.spook.xray.model import Model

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
    listen(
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


async def test_a_device_registered_behind_its_own_product_is_a_part(  # pylint: disable=too-many-locals
    hass: HomeAssistant,
) -> None:
    """Test the gangs of a device registered behind it are its parts, not a hub.

    The way Lightwave Smart registers a double socket: the device behind
    its link, each socket behind the device, the same maker and model. The
    device itself has only a connectivity sensor and a firmware update,
    both unavailable while its sockets work. The link stays a hub.
    """
    registry = dr.async_get(hass)
    entities = er.async_get(hass)
    entry = _entry(hass, "lightwave_smart")

    def device(key: str, model: str, **kwargs: Any) -> dr.DeviceEntry:
        return registry.async_get_or_create(
            config_entry_id=entry.entry_id,
            identifiers={("lightwave_smart", key)},
            name=key,
            manufacturer="LightwaveRF",
            model=model,
            **kwargs,
        )

    def entity(device: dr.DeviceEntry, domain: str, key: str, state: str) -> str:
        entity_id = entities.async_get_or_create(
            domain, "lightwave_smart", key, config_entry=entry, device_id=device.id
        ).entity_id
        hass.states.async_set(entity_id, state)
        return entity_id

    link = device("link", "L2")
    entity(link, "binary_sensor", "cloud_link", "on")
    sockets = device("Kitchen Sockets Device", "L42", via_device_id=link.id)
    entity(sockets, "binary_sensor", "connectivity", STATE_UNAVAILABLE)
    entity(sockets, "update", "firmware", STATE_UNAVAILABLE)
    left = device("Kitchen Fridge", "L42", via_device_id=sockets.id)
    right = device("Kitchen Kettle", "L42", via_device_id=sockets.id)
    fridge = entity(left, "switch", "fridge", "on")
    kettle = entity(right, "switch", "kettle", "off")
    # A first generation one talks to the link directly.
    old = device("Hall Dimmer", "JSJSLW400", via_device_id=link.id)

    model = async_read_model(hass)

    assert model.devices[link.id].kind == KIND_HUB
    assert set(model.devices[link.id].behind) == {sockets.id, old.id}
    assert model.devices[sockets.id].kind == KIND_DEVICE
    assert model.devices[sockets.id].hub_id == link.id
    assert set(model.devices[sockets.id].parts) == {left.id, right.id}
    assert model.devices[sockets.id].behind == ()
    assert model.devices[left.id].part_of == sockets.id
    assert model.devices[left.id].hub_id is None

    overview = async_overview(hass, model)
    rows = {row["id"]: row for row in overview["devices"]}
    assert rows[sockets.id]["kind"] == KIND_DEVICE
    assert rows[sockets.id]["state"] == STATE_OK
    assert overview["counts"]["hubs"] == 1
    assert overview["counts"]["unavailable"] == 0

    # One socket left says the device is still there.
    hass.states.async_set(fridge, STATE_UNAVAILABLE)
    rows = {row["id"]: row for row in async_overview(hass, model)["devices"]}
    assert rows[sockets.id]["state"] == STATE_OK

    # With none left, it is gone.
    hass.states.async_set(kettle, STATE_UNAVAILABLE)
    rows = {row["id"]: row for row in async_overview(hass, model)["devices"]}
    assert rows[sockets.id]["state"] == STATE_DEVICE_UNAVAILABLE


async def test_a_part_losing_its_room_ticks_for_the_room_it_inherits(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    ticks: list[tuple[list[str], set[str | None]]],
) -> None:
    """Test a part whose whole has no room of its own ticks for the room above.

    The outlet loses its own room and lands in the room of the device it is
    in, which has no room of its own either and inherits the room of the
    strip above it. Home Assistant's effective area stops at the device
    itself, so the chain has to be walked.
    """
    registry = dr.async_get(hass)
    areas = ar.async_get(hass)
    kitchen = areas.async_create("Kitchen")
    hall = areas.async_create("Hall")
    entry = _entry(hass, "lightwave_smart")

    def device(key: str, model: str, **kwargs: Any) -> dr.DeviceEntry:
        return registry.async_get_or_create(
            config_entry_id=entry.entry_id,
            identifiers={("lightwave_smart", key)},
            name=key,
            manufacturer="LightwaveRF",
            model=model,
            **kwargs,
        )

    link = device("link", "L2")
    strip = device("Strip", "L42", via_device_id=link.id)
    registry.async_update_device(strip.id, area_id=kitchen.id)
    middle = device("Middle", "L42", via_device_id=strip.id)
    outlet = device("Outlet", "L42", via_device_id=middle.id)
    registry.async_update_device(outlet.id, area_id=hall.id)

    xray = async_get_xray(hass)
    await xray.async_index()

    registry.async_update_device(outlet.id, area_id=None)
    await hass.async_block_till_done()
    assert ticks == []

    await _pass(hass, freezer)

    assert ticks == [(["devices"], {kitchen.id, hall.id, None})]
    model = await xray.async_index()
    assert model.devices[outlet.id].area_id == kitchen.id
    assert model.devices[outlet.id].area_from_whole


async def test_a_part_losing_its_room_ticks_for_the_room_of_its_device(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    ticks: list[tuple[list[str], set[str | None]]],
) -> None:
    """Test a part that loses a room of its own ticks for the room it lands in.

    The part moves into the room of the device it is in, and that room has to
    hear of it: a room's Problems are read again only for the rooms a tick
    names.
    """
    registry = dr.async_get(hass)
    areas = ar.async_get(hass)
    kitchen = areas.async_create("Kitchen")
    hall = areas.async_create("Hall")
    entry = _entry(hass, "lightwave_smart")

    def device(key: str, model: str, **kwargs: Any) -> dr.DeviceEntry:
        return registry.async_get_or_create(
            config_entry_id=entry.entry_id,
            identifiers={("lightwave_smart", key)},
            name=key,
            manufacturer="LightwaveRF",
            model=model,
            **kwargs,
        )

    link = device("link", "L2")
    strip = device("Strip", "L42", via_device_id=link.id)
    registry.async_update_device(strip.id, area_id=kitchen.id)
    outlet = device("Outlet", "L42", via_device_id=strip.id)
    registry.async_update_device(outlet.id, area_id=hall.id)

    xray = async_get_xray(hass)
    await xray.async_index()

    registry.async_update_device(outlet.id, area_id=None)
    await hass.async_block_till_done()
    assert ticks == []

    await _pass(hass, freezer)

    assert ticks == [(["devices"], {kitchen.id, hall.id, None})]
    model = await xray.async_index()
    assert model.devices[outlet.id].area_id == kitchen.id


async def test_a_twin_that_becomes_a_part_ticks_for_the_room_it_lands_in(  # pylint: disable=too-many-locals
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    ticks: list[tuple[list[str], set[str | None]]],
) -> None:
    """Test the room a twin inherits through its own whole is named in the tick.

    Two devices are one thing, and one of them is a part of a device in the
    Kitchen. When the other loses the room it had, the roomless one takes the
    lead and shows the Kitchen, and the Kitchen has to hear of it.
    """
    registry = dr.async_get(hass)
    areas = ar.async_get(hass)
    kitchen = areas.async_create("Kitchen")
    hall = areas.async_create("Hall")
    mac = "aa:bb:cc:dd:ee:ff"
    shelly = _entry(hass, "shelly")
    unifi = _entry(hass, "unifi")

    def device(entry: MockConfigEntry, key: str, **kwargs: Any) -> dr.DeviceEntry:
        return registry.async_get_or_create(
            config_entry_id=entry.entry_id,
            identifiers={(entry.domain, key)},
            name=key,
            manufacturer="Shelly",
            model="Plus 1",
            **kwargs,
        )

    whole = device(shelly, "whole")
    registry.async_update_device(whole.id, area_id=kitchen.id)
    part = device(
        shelly,
        "part",
        via_device_id=whole.id,
        connections={(dr.CONNECTION_NETWORK_MAC, mac)},
    )
    own = device(unifi, "own", connections={(dr.CONNECTION_NETWORK_MAC, mac)})
    registry.async_update_device(own.id, area_id=hall.id)

    model = async_read_model(hass)
    assert model.devices[part.id].same_as == (own.id,)
    assert model.devices[part.id].part_of == whole.id
    # Without a room of its own it is in the room of its twin, in the Hall.
    assert model.devices[part.id].area_id == hall.id

    xray = async_get_xray(hass)
    await xray.async_index()

    registry.async_update_device(own.id, area_id=None)
    await hass.async_block_till_done()
    assert ticks == []

    await _pass(hass, freezer)

    assert ticks == [(["devices"], {kitchen.id, hall.id, None})]
    model = await xray.async_index()
    assert model.devices[part.id].area_id == kitchen.id


async def test_a_twin_that_stops_being_one_ticks_for_the_room_it_lands_in(  # pylint: disable=too-many-locals
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    ticks: list[tuple[list[str], set[str | None]]],
) -> None:
    """Test the room a twin takes up when it stops being one is named in the tick.

    Two devices are one thing, and one of them is a part of a device in the
    Kitchen. When the other stops being the same thing as it, the part is
    left with the room of its whole, and the Kitchen has to hear of it.
    """
    registry = dr.async_get(hass)
    areas = ar.async_get(hass)
    kitchen = areas.async_create("Kitchen")
    hall = areas.async_create("Hall")
    mac = "aa:bb:cc:dd:ee:ff"
    shelly = _entry(hass, "shelly")
    unifi = _entry(hass, "unifi")

    def device(entry: MockConfigEntry, key: str, **kwargs: Any) -> dr.DeviceEntry:
        return registry.async_get_or_create(
            config_entry_id=entry.entry_id,
            identifiers={(entry.domain, key)},
            name=key,
            manufacturer="Shelly",
            model="Plus 1",
            **kwargs,
        )

    whole = device(shelly, "whole")
    registry.async_update_device(whole.id, area_id=kitchen.id)
    part = device(
        shelly,
        "part",
        via_device_id=whole.id,
        connections={(dr.CONNECTION_NETWORK_MAC, mac)},
    )
    own = device(unifi, "own", connections={(dr.CONNECTION_NETWORK_MAC, mac)})
    registry.async_update_device(own.id, area_id=hall.id)

    model = async_read_model(hass)
    assert model.devices[part.id].same_as == (own.id,)
    assert model.devices[part.id].part_of == whole.id
    # The room of its twin is nearer than the room of its whole.
    assert model.devices[part.id].area_id == hall.id

    xray = async_get_xray(hass)
    await xray.async_index()

    registry.async_update_device(own.id, new_connections=set())
    await hass.async_block_till_done()
    assert ticks == []

    await _pass(hass, freezer)

    assert ticks == [(["devices"], {kitchen.id, hall.id})]
    model = await xray.async_index()
    assert model.devices[part.id].area_id == kitchen.id


async def test_a_part_is_where_the_device_it_is_in_is(  # pylint: disable=too-many-locals
    hass: HomeAssistant,
) -> None:
    """Test a part with no room of its own is in the room of its device.

    The X-ray page says a part, like one outlet of a power strip, is where
    the strip is, unless the part has a room of its own. A child device has
    always been read that way; a device registered behind its own product is
    a part too, and it was left waiting in No room yet.
    """
    registry = dr.async_get(hass)
    areas = ar.async_get(hass)
    entry = _entry(hass, "lightwave_smart")
    kitchen = areas.async_create("Kitchen")
    hall = areas.async_create("Hall")

    def device(key: str, model: str, **kwargs: Any) -> dr.DeviceEntry:
        return registry.async_get_or_create(
            config_entry_id=entry.entry_id,
            identifiers={("lightwave_smart", key)},
            name=key,
            manufacturer="LightwaveRF",
            model=model,
            **kwargs,
        )

    link = device("link", "L2")
    strip = device("Strip", "L42", via_device_id=link.id)
    registry.async_update_device(strip.id, area_id=kitchen.id)
    outlet = device("Outlet", "L42", via_device_id=strip.id)
    own_room = device("Own room outlet", "L42", via_device_id=strip.id)
    registry.async_update_device(own_room.id, area_id=hall.id)
    inner = device("Inner outlet", "L42", via_device_id=outlet.id)

    model = async_read_model(hass)

    assert model.devices[strip.id].kind == KIND_DEVICE
    assert model.devices[outlet.id].part_of == strip.id
    assert model.devices[inner.id].part_of == outlet.id
    assert model.devices[strip.id].area_id == kitchen.id
    # The strip is in the kitchen, so its parts are too, all the way down.
    assert model.devices[outlet.id].area_id == kitchen.id
    assert model.devices[inner.id].area_id == kitchen.id
    # A part with a room of its own stays in it.
    assert model.devices[own_room.id].area_id == hall.id

    overview = async_overview(hass, model)
    rows = {row["id"]: row for row in overview["devices"]}
    # Its room comes from the device it is in, not from a twin.
    assert rows[outlet.id]["area_inherited"] is False
    assert outlet.id not in overview["no_room"]
    assert inner.id not in overview["no_room"]
    kitchen_devices = next(
        area["devices"] for area in overview["areas"] if area["id"] == kitchen.id
    )
    assert outlet.id in kitchen_devices
    assert inner.id in kitchen_devices
    assert strip.id in kitchen_devices


@pytest.mark.parametrize(
    ("via_model", "model", "same_entry"),
    [
        pytest.param("ConBee III", "TRADFRI bulb", True, id="another model"),
        pytest.param("L42", "L42", False, id="another config entry"),
        pytest.param(None, None, True, id="no model at all"),
    ],
)
async def test_a_device_behind_another_product_stays_behind(
    hass: HomeAssistant, via_model: str | None, model: str | None, *, same_entry: bool
) -> None:
    """Test only the same product, of the same config entry, makes a part."""
    registry = dr.async_get(hass)
    entry = _entry(hass, "zha")
    hub = registry.async_get_or_create(
        config_entry_id=entry.entry_id,
        identifiers={("zha", "hub")},
        manufacturer="Maker",
        model=via_model,
    )
    behind = registry.async_get_or_create(
        config_entry_id=(entry if same_entry else _entry(hass, "zha")).entry_id,
        identifiers={("zha", "behind")},
        manufacturer="Maker",
        model=model,
        via_device_id=hub.id,
    )

    found = async_read_model(hass)

    assert found.devices[hub.id].kind == KIND_HUB
    assert found.devices[hub.id].parts == ()
    assert found.devices[behind.id].hub_id == hub.id
    assert found.devices[behind.id].part_of is None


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


@pytest.mark.parametrize(
    ("levels", "top_down"),
    [
        pytest.param(
            {"Ground": 0, "First": 1, "Attic": 2},
            ["Attic", "First", "Ground"],
            id="listed from the ground up",
        ),
        pytest.param(
            {"Attic": 2, "First": 1, "Ground": 0},
            ["Attic", "First", "Ground"],
            id="listed from the top down",
        ),
        pytest.param(
            {"Ground": 0, "Basement": -1, "First": 1},
            ["First", "Ground", "Basement"],
            id="a basement under the ground",
        ),
        pytest.param(
            {"Ground": 0, "Annex": 1, "First": 1, "Attic": 2},
            ["Attic", "Annex", "First", "Ground"],
            id="two floors on one level",
        ),
        pytest.param(
            {"Ground": 0, "Garden": None, "First": 1},
            ["Ground", "Garden", "First"],
            id="one floor without a level",
        ),
        pytest.param(
            {"Ground": None, "First": None},
            ["Ground", "First"],
            id="no levels at all",
        ),
    ],
)
async def test_the_floors_go_top_down_by_level(
    hass: HomeAssistant, levels: dict[str, int | None], top_down: list[str]
) -> None:
    """Test the highest level is on top, unless a floor has no level.

    Each still says its place in Home Assistant's own order, for the lists.
    """
    registry = fr.async_get(hass)
    for name, level in levels.items():
        registry.async_create(name, level=level)

    floors = async_overview(hass, async_read_model(hass))["floors"]

    assert [floor["name"] for floor in floors] == top_down
    in_the_list = sorted(floors, key=lambda floor: floor["position"])
    assert [floor["name"] for floor in in_the_list] == list(levels)


@pytest.mark.parametrize(
    ("levels", "outside", "top_down"),
    [
        pytest.param(
            {"Garden": None, "Ground": 0, "First": 1},
            {"Garden"},
            ["Garden", "First", "Ground"],
            id="an outside floor without a level keeps its place",
        ),
        pytest.param(
            {"Ground": 0, "Garden": None, "First": 1, "Basement": -1},
            {"Garden"},
            ["First", "Garden", "Ground", "Basement"],
            id="the others are sorted around it",
        ),
        pytest.param(
            {"Ground": 0, "Garden": -1, "First": 1},
            {"Garden"},
            ["First", "Ground", "Garden"],
            id="an outside floor with a level is sorted by it",
        ),
        pytest.param(
            {"Ground": 0, "Garden": None, "First": None},
            {"Garden"},
            ["Ground", "Garden", "First"],
            id="a floor inside without a level still keeps the order",
        ),
    ],
)
async def test_an_outside_floor_needs_no_level(
    hass: HomeAssistant,
    levels: dict[str, int | None],
    outside: set[str],
    top_down: list[str],
) -> None:
    """Test a floor marked outside without a level does not stop the sorting."""
    registry = fr.async_get(hass)
    settings = async_get_settings(hass)
    for name, level in levels.items():
        floor = registry.async_create(name, level=level)
        if name in outside:
            settings.async_set_outside("floor", floor.floor_id, outside=True)

    floors = async_overview(hass, async_read_model(hass))["floors"]

    assert [floor["name"] for floor in floors] == top_down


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
            "outside": False,
            "position": 0,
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
        "outside": False,
        "outside_from": None,
        "devices": [],
    }
    assert overview["no_room"] == [loose.id]
    assert overview["services"] == [sun.id]
    assert {row["id"]: row for row in overview["devices"]}[lamp.id] == {
        "id": lamp.id,
        "name": "Lamp",
        "kind": KIND_DEVICE,
        "domain": None,
        "device_class": None,
        "icon": None,
        "integration": "hue",
        # Its name is looked up before the model is read, as that may wait.
        "integration_name": None,
        "hub": None,
        "part_of": None,
        "same_as": [],
        "twin_of": None,
        "area_inherited": False,
        "area_from_whole": False,
        "state": STATE_OK,
        "battery": None,
        "battery_low": False,
    }
    assert overview["counts"] == {
        "floors": 1,
        "areas": 2,
        "devices": 4,
        "things": 4,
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

    # Packs of its own: several levels that are none would not count.
    pack = {
        "original_device_class": "battery",
        "entity_category": EntityCategory.DIAGNOSTIC,
    }
    fine = device("fine")
    hass.states.async_set(entity(fine, "fine_1"), STATE_UNAVAILABLE)
    hass.states.async_set(entity(fine, "fine_2"), "21")
    hass.states.async_set(entity(fine, "battery_1", **pack), "57")
    hass.states.async_set(entity(fine, "battery_2", **pack), "12.4")
    hass.states.async_set(entity(fine, "battery_3", **pack), "unknown")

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


async def test_an_unavailable_service_is_not_counted(hass: HomeAssistant) -> None:
    """Test the unavailable count holds only what X-ray draws.

    A service is drawn nowhere. Counted, it is one to go and look at that
    the person cannot find on any page.
    """
    entities = er.async_get(hass)
    sun = _device(hass, "sun", "sun", entry_type=dr.DeviceEntryType.SERVICE)
    lamp = _device(hass, "hue", "lamp")
    for device in (sun, lamp):
        hass.states.async_set(
            entities.async_get_or_create(
                "sensor",
                device.name,
                device.id,
                config_entry=hass.config_entries.async_get_entry(
                    device.config_entry_id
                ),
                device_id=device.id,
            ).entity_id,
            STATE_UNAVAILABLE,
        )

    overview = async_overview(hass, async_read_model(hass))

    rows = {row["id"]: row for row in overview["devices"]}
    assert rows[sun.id]["state"] == STATE_DEVICE_UNAVAILABLE
    assert rows[lamp.id]["state"] == STATE_DEVICE_UNAVAILABLE
    assert overview["counts"]["unavailable"] == 1


async def test_a_disabled_service_is_not_counted(hass: HomeAssistant) -> None:
    """Test the disabled count holds only what X-ray draws, like unavailable."""
    kitchen = ar.async_get(hass).async_create("Kitchen")
    registry = dr.async_get(hass)
    sun = _device(hass, "sun", "sun", entry_type=dr.DeviceEntryType.SERVICE)
    lamp = _device(hass, "hue", "lamp")
    # In a room: one switched off without a room is drawn nowhere either.
    registry.async_update_device(lamp.id, area_id=kitchen.id)
    for device in (sun, lamp):
        registry.async_update_device(device.id, disabled_by=dr.DeviceEntryDisabler.USER)

    overview = async_overview(hass, async_read_model(hass))

    rows = {row["id"]: row for row in overview["devices"]}
    assert rows[sun.id]["state"] == STATE_DISABLED
    assert rows[lamp.id]["state"] == STATE_DISABLED
    assert overview["counts"]["disabled"] == 1


async def test_a_disabled_device_asks_for_no_room(  # pylint: disable=too-many-locals
    hass: HomeAssistant,
) -> None:
    """Test a device disabled on purpose is not on the No room yet list.

    Like a cloud account that brings in every mower on it, with the ones
    not used here disabled. It asks nothing, so it is not counted there or
    as switched off. One whose twin still works is a thing that works, and
    stays. One with a room stays in it, switched off. A device that still
    connects through it says where that one is.
    """
    kitchen = ar.async_get(hass).async_create("Kitchen")
    registry = dr.async_get(hass)
    entry = _entry(hass, "sunseeker")
    mower = registry.async_get_or_create(
        config_entry_id=entry.entry_id,
        identifiers={("sunseeker", "mower")},
        name="Mower",
    )
    station = registry.async_get_or_create(
        config_entry_id=entry.entry_id,
        identifiers={("sunseeker", "station")},
        name="Station",
    )
    used = registry.async_get_or_create(
        config_entry_id=entry.entry_id,
        identifiers={("sunseeker", "used")},
        name="Used mower",
        via_device_id=station.id,
    )
    mac = {(dr.CONNECTION_NETWORK_MAC, _MAC)}
    plug = _device(hass, "shelly", "plug", name="Plug", connections=mac)
    client = _device(hass, "unifi", "client", name="Client", connections=mac)
    kettle = _device(hass, "shelly", "kettle", name="Kettle")
    registry.async_update_device(kettle.id, area_id=kitchen.id)
    for device in (mower, station, plug, kettle):
        registry.async_update_device(device.id, disabled_by=dr.DeviceEntryDisabler.USER)

    model = async_read_model(hass)
    overview = async_overview(hass, model)

    assert set(overview["no_room"]) == {used.id, plug.id, client.id}
    assert overview["areas"][0]["devices"] == [kettle.id]
    assert overview["counts"]["no_room"] == len(overview["no_room"])
    # The mower and the station are drawn nowhere, so not counted as off.
    assert overview["counts"]["disabled"] == len((kettle, plug))

    no_room = async_area(hass, model, None)
    assert no_room is not None
    assert {device["id"] for device in no_room["devices"]} == {
        used.id,
        plug.id,
        client.id,
    }
    assert no_room["others"] == {station.id: {"name": "Station", "area": None}}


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
        {
            "entity_id": temperature,
            "name": "Temperature",
            "domain": "sensor",
            "icon": None,
        }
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

    def counted_read(hass: HomeAssistant, *args: Any) -> Model:
        reads.append(None)
        return async_read_model(hass, *args)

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


async def test_a_new_bluetooth_twin_in_any_case_ticks_where_it_lands(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    ticks: list[tuple[list[str], set[str | None]]],
) -> None:
    """Test a sensor that turns out to be the one in the kitchen ticks there.

    Its address comes in another case than the kitchen's: one thing all
    the same.
    """
    kitchen = ar.async_get(hass).async_create("Kitchen")
    registry = dr.async_get(hass)
    thermometer = _device(
        hass,
        "inkbird",
        "thermometer",
        connections={(dr.CONNECTION_BLUETOOTH, "A4:C1:38:00:00:09")},
    )
    registry.async_update_device(thermometer.id, area_id=kitchen.id)
    gateway = _device(hass, "shelly", "gateway")
    xray = async_get_xray(hass)
    await xray.async_index()

    registry.async_update_device(
        gateway.id,
        new_connections={(dr.CONNECTION_BLUETOOTH, "a4:C1:38:00:00:09")},
    )
    await _pass(hass, freezer)

    assert ticks == [(["devices"], {kitchen.id, None})]
    assert (await xray.async_index()).devices[gateway.id].area_id == kitchen.id


async def test_a_twin_of_a_twin_ticks_where_it_lands(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    ticks: list[tuple[list[str], set[str | None]]],
) -> None:
    """Test a sensor that joins the plug in the kitchen through a client ticks there.

    The client shares the plug's MAC and the sensor's Bluetooth address, so
    the three are one thing, in the kitchen: the way the model joins them.
    """
    kitchen = ar.async_get(hass).async_create("Kitchen")
    registry = dr.async_get(hass)
    plug = _device(
        hass, "shelly", "plug", connections={(dr.CONNECTION_NETWORK_MAC, _MAC)}
    )
    registry.async_update_device(plug.id, area_id=kitchen.id)
    _device(
        hass,
        "unifi",
        "client",
        connections={
            (dr.CONNECTION_NETWORK_MAC, _MAC),
            (dr.CONNECTION_BLUETOOTH, "AA:BB:CC:DD:EE:02"),
        },
    )
    thermometer = _device(hass, "inkbird", "thermometer")
    xray = async_get_xray(hass)
    await xray.async_index()

    registry.async_update_device(
        thermometer.id,
        new_connections={(dr.CONNECTION_BLUETOOTH, "AA:BB:CC:DD:EE:02")},
    )
    await _pass(hass, freezer)

    assert ticks == [(["devices"], {kitchen.id, None})]
    assert (await xray.async_index()).devices[thermometer.id].area_id == kitchen.id


async def test_a_device_without_connections_ticks_only_where_it_is(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    ticks: list[tuple[list[str], set[str | None]]],
) -> None:
    """Test a device with no connections is its own only twin, coming and going.

    Another device without connections, in the hall, is not one with it.
    """
    areas = ar.async_get(hass)
    kitchen = areas.async_create("Kitchen")
    hall = areas.async_create("Hall")
    registry = dr.async_get(hass)
    registry.async_update_device(_device(hass, "hue", "other").id, area_id=hall.id)
    xray = async_get_xray(hass)
    await xray.async_index()

    lamp = _device(hass, "hue", "lamp")
    assert xray_module.async_twins(hass, lamp) == [lamp]
    await _pass(hass, freezer)
    assert ticks == [(["devices"], {None})]

    ticks.clear()
    registry.async_update_device(lamp.id, area_id=kitchen.id)
    await _pass(hass, freezer)
    assert ticks == [(["devices"], {kitchen.id, None})]

    ticks.clear()
    registry.async_remove_device(lamp.id)
    await _pass(hass, freezer)
    assert ticks == [(["devices"], {kitchen.id})]


async def test_connections_are_not_mixed_up(hass: HomeAssistant) -> None:
    """Test connections that read the same when glued together stay apart."""
    one = _device(hass, "zha", "one", connections={("a", "b:c")})
    other = _device(hass, "hue", "other", connections={("a:b", "c")})

    model = async_read_model(hass)

    assert model.devices[one.id].same_as == ()
    assert model.devices[other.id].same_as == ()


async def test_a_bluetooth_address_in_any_case_is_one_thing(
    hass: HomeAssistant,
) -> None:
    """Test one Bluetooth address is one thing, in capitals or not.

    Home Assistant keeps a Bluetooth address the way an integration gives
    it. Another address stays apart, and so does another kind of
    connection that only differs in case.
    """
    upper = _device(
        hass,
        "inkbird",
        "thermometer",
        connections={(dr.CONNECTION_BLUETOOTH, "A4:C1:38:00:00:09")},
    )
    lower = _device(
        hass,
        "shelly",
        "gateway",
        connections={(dr.CONNECTION_BLUETOOTH, "a4:c1:38:00:00:09")},
    )
    other = _device(
        hass,
        "govee",
        "sensor",
        connections={(dr.CONNECTION_BLUETOOTH, "A4:C1:38:00:00:0A")},
    )
    upnp = _device(hass, "dlna", "one", connections={(dr.CONNECTION_UPNP, "uuid:ABC")})
    upnp_lower = _device(
        hass, "sonos", "two", connections={(dr.CONNECTION_UPNP, "uuid:abc")}
    )

    model = async_read_model(hass)

    assert model.devices[upper.id].same_as == (lower.id,)
    assert model.devices[lower.id].same_as == (upper.id,)
    assert model.devices[other.id].same_as == ()
    assert model.devices[upnp.id].same_as == ()
    assert model.devices[upnp_lower.id].same_as == ()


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


async def test_a_device_is_what_its_main_entities_do(  # pylint: disable=too-many-locals
    hass: HomeAssistant,
) -> None:
    """Test a lamp with one light and five sensors is a light.

    What a device does comes before what it measures, whatever there is
    most of. A setting, a hidden or a disabled entity says nothing about
    what a device is. A domain not in the order comes after it, by name.
    """
    entities = er.async_get(hass)
    entry = _entry(hass, "zha")
    registry = dr.async_get(hass)

    def device(key: str, *domains: str, **kwargs: Any) -> str:
        device_id = registry.async_get_or_create(
            config_entry_id=entry.entry_id, identifiers={("zha", key)}, name=key
        ).id
        for number, domain in enumerate(domains):
            entities.async_get_or_create(
                domain,
                "zha",
                f"{key}_{number}",
                config_entry=entry,
                device_id=device_id,
                **kwargs,
            )
        return device_id

    lamp = device("lamp", "sensor", "sensor", "sensor", "sensor", "sensor", "light")
    thermostat = device("thermostat", "sensor", "switch", "climate")
    contact = device("contact", "sensor", "binary_sensor")
    meter = device("meter", "sensor", "sensor")
    remote = device("remote", "update", "select", "number", "event", "button")
    empty = device("empty")
    # Only what is not main, or not enabled: it says nothing.
    plug = device("plug", "sensor")
    device("plug", "switch", entity_category=er.EntityCategory.CONFIG)
    device("plug", "light", hidden_by=er.RegistryEntryHider.USER)
    device("plug", "climate", disabled_by=er.RegistryEntryDisabler.USER)
    hidden = device("hidden", "light", hidden_by=er.RegistryEntryHider.USER)

    model = async_read_model(hass)

    assert model.devices[lamp].domain == "light"
    assert model.devices[thermostat].domain == "climate"
    assert model.devices[contact].domain == "binary_sensor"
    assert model.devices[meter].domain == "sensor"
    assert model.devices[remote].domain == "button"
    assert model.devices[empty].domain is None
    assert model.devices[plug].domain == "sensor"
    assert model.devices[hidden].domain is None
    rows = {row["id"]: row for row in async_overview(hass, model)["devices"]}
    assert rows[lamp]["domain"] == "light"
    # The same answer whatever order the entities come in.
    # pylint: disable-next=protected-access
    main_domain = xray_module._main_domain  # noqa: SLF001
    assert main_domain(["update", "button"]) == main_domain(["button", "update"])


async def test_a_sensor_says_what_it_senses(hass: HomeAssistant) -> None:
    """Test a motion sensor is a motion sensor, not just a binary sensor.

    The device class of its main entities of the domain it is, the one
    most of them have. A class the user set beats the integration's. A
    light has none: its class says nothing of what the thing is.
    """
    entities = er.async_get(hass)
    entry = _entry(hass, "zha")
    registry = dr.async_get(hass)

    def device(key: str, *classes: tuple[str, str | None, str | None]) -> str:
        device_id = registry.async_get_or_create(
            config_entry_id=entry.entry_id, identifiers={("zha", key)}, name=key
        ).id
        for number, (domain, original, own) in enumerate(classes):
            entity = entities.async_get_or_create(
                domain,
                "zha",
                f"{key}_{number}",
                config_entry=entry,
                device_id=device_id,
                original_device_class=original,
            )
            if own is not None:
                entities.async_update_entity(entity.entity_id, device_class=own)
        return device_id

    motion = device(
        "motion",
        ("binary_sensor", "motion", None),
        ("sensor", "illuminance", None),
        ("sensor", "temperature", None),
    )
    window = device("window", ("binary_sensor", "opening", "window"))
    climate = device(
        "climate",
        ("sensor", "humidity", None),
        ("sensor", "temperature", None),
        ("sensor", "temperature", None),
    )
    plain = device("plain", ("binary_sensor", None, None))
    lamp = device("lamp", ("light", None, None), ("sensor", "power", None))

    model = async_read_model(hass)

    assert model.devices[motion].device_class == "motion"
    assert model.devices[window].device_class == "window"
    assert model.devices[climate].device_class == "temperature"
    assert model.devices[plain].device_class is None
    assert model.devices[lamp].device_class is None
    rows = {row["id"]: row for row in async_overview(hass, model)["devices"]}
    assert rows[motion]["device_class"] == "motion"


async def test_a_device_has_the_icon_somebody_gave_it(  # pylint: disable=too-many-locals
    hass: HomeAssistant,
) -> None:
    """Test a device takes the icon its main entities of its domain agree on.

    Only one somebody gave it, never the integration's. Main entities of
    another domain, or that are no main entity, say nothing. Two different
    ones are no answer. A hub has it too: what to draw is for the panel.
    """
    entities = er.async_get(hass)
    entry = _entry(hass, "zha")
    registry = dr.async_get(hass)
    coordinator = registry.async_get_or_create(
        config_entry_id=entry.entry_id, identifiers={("zha", "hub")}, name="hub"
    ).id

    def device(
        key: str, *made: tuple[str, str | None, dict[str, Any]], **kwargs: Any
    ) -> str:
        device_id = registry.async_get_or_create(
            config_entry_id=entry.entry_id,
            identifiers={("zha", key)},
            name=key,
            **kwargs,
        ).id
        for number, (domain, icon, options) in enumerate(made):
            entity = entities.async_get_or_create(
                domain,
                "zha",
                f"{key}_{number}",
                config_entry=entry,
                device_id=device_id,
                **options,
            )
            if icon is not None:
                entities.async_update_entity(entity.entity_id, icon=icon)
        return device_id

    lamp = device(
        "lamp",
        ("light", "mdi:lamp", {}),
        ("sensor", "mdi:flash", {"original_device_class": "power"}),
        via_device_id=coordinator,
    )
    # One of three switches has one: it is the device's.
    fan = device(
        "fan",
        ("switch", None, {}),
        ("switch", "mdi:fan", {}),
        ("switch", None, {}),
    )
    twice = device("twice", ("light", "mdi:lamp", {}), ("light", "mdi:lamp", {}))
    split = device(
        "split", ("light", "mdi:lamp", {}), ("light", "mdi:ceiling-light", {})
    )
    own = device("own", ("light", None, {"original_icon": "mdi:lightbulb"}))
    setting = device(
        "setting",
        ("light", None, {}),
        ("switch", "mdi:cog", {"entity_category": er.EntityCategory.CONFIG}),
    )
    blank = device("blank", ("light", " ", {}))
    entities.async_get_or_create(
        "light", "zha", "hub_light", config_entry=entry, device_id=coordinator
    )
    hub_light = entities.async_get_entity_id("light", "zha", "hub_light")
    assert hub_light is not None
    entities.async_update_entity(hub_light, icon="mdi:zigbee")

    model = async_read_model(hass)

    icons = {
        device_id: model.devices[device_id].icon
        for device_id in (lamp, fan, twice, split, own, setting, blank)
    }
    assert icons == {
        lamp: "mdi:lamp",
        fan: "mdi:fan",
        twice: "mdi:lamp",
        split: None,
        own: None,
        setting: None,
        blank: None,
    }
    assert model.devices[coordinator].kind == KIND_HUB
    rows = {row["id"]: row for row in async_overview(hass, model)["devices"]}
    assert rows[coordinator]["icon"] == "mdi:zigbee"
    assert rows[lamp]["icon"] == "mdi:lamp"
    assert rows[split]["icon"] is None


async def test_an_entity_has_the_icon_somebody_gave_it(hass: HomeAssistant) -> None:
    """Test an entity of an area says the icon somebody gave it, not its own."""
    entities = er.async_get(hass)
    lamp = _device(hass, "zha", "lamp")
    given, own, none = (
        entities.async_get_or_create(
            "light", "zha", key, device_id=lamp.id, original_icon=original_icon
        ).entity_id
        for key, original_icon in (
            ("given", None),
            ("own", "mdi:lightbulb"),
            ("none", None),
        )
    )
    entities.async_update_entity(given, icon="mdi:lamp")

    area = async_area(hass, async_read_model(hass), None)

    assert area is not None
    assert len(area["devices"]) == 1
    icons = {row["entity_id"]: row["icon"] for row in area["devices"][0]["entities"]}
    assert icons == {given: "mdi:lamp", own: None, none: None}


async def test_a_new_icon_reads_the_model_again(hass: HomeAssistant) -> None:
    """Test an icon somebody gives an entity is heard, and the device has it.

    The premise: the registry says so, with the icon in the changes.
    """
    lamp = _device(hass, "zha", "lamp")
    entity = er.async_get(hass).async_get_or_create(
        "light", "zha", "lamp", device_id=lamp.id
    )
    xray = async_get_xray(hass)
    model = await xray.async_index()
    assert model.devices[lamp.id].icon is None
    heard: list[Any] = []
    hass.bus.async_listen(er.EVENT_ENTITY_REGISTRY_UPDATED, heard.append)

    er.async_get(hass).async_update_entity(entity.entity_id, icon="mdi:lamp")
    await hass.async_block_till_done()

    assert heard[0].data["changes"] == {"icon": None}
    again = await xray.async_index()
    assert again is not model
    assert again.devices[lamp.id].icon == "mdi:lamp"


async def test_the_integration_has_the_name_home_assistant_shows(
    hass: HomeAssistant,
) -> None:
    """Test a device of `zha` says Zigbee Home Automation, from its manifest.

    Looked up before the model is read, as a lookup may wait for the disk.
    An integration that is gone has no name, and the rest still has one.
    """
    stick = _device(hass, "zha", "stick")
    gone = _device(hass, "not_an_integration", "thing")
    part = dr.async_get(hass).async_get_or_create_child(
        config_entry_id=stick.config_entry_id,
        identifiers={("zha", "stick-1")},
        parent_device_id=stick.id,
    )

    # The premise: Home Assistant names it so, and finds no other.
    assert (await async_get_integration(hass, "zha")).name == "Zigbee Home Automation"
    with pytest.raises(IntegrationNotFound):
        await async_get_integration(hass, "not_an_integration")

    names = await async_integration_names(hass)
    assert names["zha"] == "Zigbee Home Automation"
    assert "not_an_integration" not in names

    model = await async_get_xray(hass).async_index()
    rows = {row["id"]: row for row in async_overview(hass, model)["devices"]}
    assert rows[stick.id]["integration"] == "zha"
    assert rows[stick.id]["integration_name"] == "Zigbee Home Automation"
    assert rows[gone.id]["integration"] == "not_an_integration"
    assert rows[gone.id]["integration_name"] is None
    assert rows[part.id]["integration_name"] == "Zigbee Home Automation"


async def test_a_battery_is_low_at_spook_s_level(  # pylint: disable=too-many-locals
    hass: HomeAssistant,
) -> None:
    """Test a battery at or under Spook's level is low, the way happiness says.

    A phone charges itself, so it is never low. A device that says low on
    its own is low. One that cannot say, or has no battery, is not. A new
    level counts at the next ask, on the same model.
    """
    entities = er.async_get(hass)
    entry = _entry(hass, "zha")
    registry = dr.async_get(hass)

    def device(key: str, state: str, **kwargs: Any) -> str:
        platform = kwargs.pop("platform", "zha")
        device_id = registry.async_get_or_create(
            config_entry_id=entry.entry_id, identifiers={("zha", key)}, name=key
        ).id
        entity = entities.async_get_or_create(
            kwargs.pop("domain", "sensor"),
            platform,
            key,
            config_entry=entry,
            device_id=device_id,
            original_device_class="battery",
            **kwargs,
        )
        hass.states.async_set(entity.entity_id, state)
        return device_id

    at_level = device("at_level", "20", unit_of_measurement=PERCENTAGE)
    above = device("above", "21", unit_of_measurement=PERCENTAGE)
    says_low = device("says_low", STATE_ON, domain="binary_sensor")
    phone = device("phone", "5", platform="mobile_app")
    cannot_say = device("cannot_say", STATE_UNAVAILABLE)
    no_battery = _device(hass, "hue", "lamp").id

    xray = async_get_xray(hass)
    model = await xray.async_index()

    def low() -> set[str]:
        return {
            row["id"]
            for row in async_overview(hass, model)["devices"]
            if row["battery_low"]
        }

    assert low() == {at_level, says_low}
    # The premise: Spook's own list of low batteries says the same.
    assert {
        row["device_id"]
        for row in async_low_batteries(
            hass, async_get_settings(hass).low_battery_level
        ).rows
    } == {at_level, says_low}
    assert {phone, cannot_say, no_battery}.isdisjoint(low())

    async_get_settings(hass).async_set_numbers({LOW_BATTERY_LEVEL: 21})

    assert await xray.async_index() is model
    assert low() == {at_level, above, says_low}
    area = async_area(hass, model, None)
    assert area is not None
    assert {row["id"] for row in area["devices"] if row["battery_low"]} == {
        at_level,
        above,
        says_low,
    }


async def test_a_home_battery_shows_its_level_and_is_never_low(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    ticks: list[tuple[list[str], set[str | None]]],
) -> None:
    """Test the battery of the energy dashboard is never low, at 5 percent too.

    Its level still shows. A battery at 5 percent next to it is low. Taken
    out of the energy dashboard, it is a battery like any other again: the
    model is read again, and every area ticks.
    """

    def battery(key: str) -> str:
        device = _device(hass, "zha", key)
        entity = er.async_get(hass).async_get_or_create(
            "sensor",
            "zha",
            key,
            device_id=device.id,
            original_device_class="battery",
            unit_of_measurement=PERCENTAGE,
        )
        hass.states.async_set(entity.entity_id, "5")
        return device.id

    remote = battery("remote")
    home_battery = battery("home_battery")
    await async_make_home_battery(hass, home_battery)
    xray = async_get_xray(hass)
    model = await xray.async_index()
    await _pass(hass, freezer)
    ticks.clear()

    rows = {row["id"]: row for row in async_overview(hass, model)["devices"]}
    assert rows[home_battery]["battery"] == 5  # noqa: PLR2004
    assert not rows[home_battery]["battery_low"]
    assert rows[remote]["battery_low"]

    energy = await async_get_manager(hass)
    await async_save_energy(energy, {"energy_sources": []})
    await _pass(hass, freezer)

    assert ticks == [(["states"], {None})]
    model = await xray.async_index()
    rows = {row["id"]: row for row in async_overview(hass, model)["devices"]}
    assert rows[home_battery]["battery_low"]


@pytest.mark.parametrize(
    ("parts", "level"), [(SOLIS, None), (HELIOS, 15)], ids=["solis", "helios"]
)
async def test_a_limit_is_no_level_in_x_ray(
    hass: HomeAssistant, parts: BatteryDeviceParts, level: int | None
) -> None:
    """Test the devices of #3179 and #3181 are not low, and a limit is not shown.

    Of the levels of the inverter nobody can tell which is the battery's,
    so X-ray says none. Never the 0 percent of a limit.
    """
    device_id = add_battery_device(hass, parts)
    await async_setup_home_batteries(hass)

    (row,) = async_overview(hass, async_read_model(hass))["devices"]

    assert row["id"] == device_id
    assert row["battery"] == level
    assert not row["battery_low"]


async def test_a_skipped_battery_leaves_x_ray_at_once(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    ticks: list[tuple[list[str], set[str | None]]],
) -> None:
    """Test a battery skipped in the panel is not low in X-ray, and ticks.

    Off the list again, it is low again. The device itself stays: skipping
    says not to report it, not to hide it.
    """
    await async_follow_exclusions(hass)
    device_id = add_battery_device(hass, BatteryDeviceParts("hue", {"battery": "5"}))
    xray = async_get_xray(hass)

    async def row() -> dict[str, Any]:
        (found,) = async_overview(hass, await xray.async_index())["devices"]
        return found

    assert (await row())["battery_low"]
    await _pass(hass, freezer)
    ticks.clear()

    settings = async_get_settings(hass)
    settings.async_add_exclusion("device", device_id)
    await _pass(hass, freezer)

    assert ticks == [(["states"], {None})]
    skipped = await row()
    assert skipped["id"] == device_id
    assert skipped["battery"] is None
    assert not skipped["battery_low"]

    settings.async_remove_exclusion("device", device_id)
    await _pass(hass, freezer)
    assert (await row())["battery_low"]


async def test_a_skipped_device_that_went_is_not_marked_at_once(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    ticks: list[tuple[list[str], set[str | None]]],
) -> None:
    """Test #3374: a device behind a hub with Spook's label is not unreachable.

    The hub has no entities, so no entity is skipped with it: only the
    device. X-ray still ticks, and the device is still drawn where it was.
    The label off again, it is not reachable again.
    """
    await async_follow_exclusions(hass)
    label_id = async_get_settings(hass).exclusion_label_id
    assert label_id is not None
    hub = _device(hass, "hue", "bridge")
    lamp = _device(hass, "hue", "lamp", via_device_id=hub.id)
    light = er.async_get(hass).async_get_or_create(
        "light", "hue", "lamp", device_id=lamp.id
    )
    hass.states.async_set(light.entity_id, STATE_UNAVAILABLE)
    xray = async_get_xray(hass)

    async def lamp_and_count() -> tuple[str, int, list[str]]:
        overview = async_overview(hass, await xray.async_index())
        rows = {row["id"]: row for row in overview["devices"]}
        return (
            rows[lamp.id]["state"],
            overview["counts"]["unavailable"],
            overview["no_room"],
        )

    assert (await lamp_and_count())[:2] == (STATE_DEVICE_UNAVAILABLE, 1)
    await _pass(hass, freezer)
    ticks.clear()

    dr.async_get(hass).async_update_device(hub.id, labels={label_id})
    await _pass(hass, freezer)

    assert any("states" in changed for changed, _ in ticks)
    state, count, no_room = await lamp_and_count()
    assert (state, count) == (STATE_OK, 0)
    assert lamp.id in no_room

    dr.async_get(hass).async_update_device(hub.id, labels=set())
    await _pass(hass, freezer)
    assert (await lamp_and_count())[:2] == (STATE_DEVICE_UNAVAILABLE, 1)


async def test_a_device_moved_behind_a_skipped_hub_ticks_where_it_is(  # pylint: disable=too-many-locals
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    ticks: list[tuple[list[str], set[str | None]]],
) -> None:
    """Test a hub that moves behind a labelled one ticks the rooms behind it.

    The lamp behind it, in another room, is kept out of Spook from then on,
    and that room has to hear it. The focus of the lamp says it is fine,
    and no moment since when it is not.
    """
    await async_follow_exclusions(hass)
    label_id = async_get_settings(hass).exclusion_label_id
    assert label_id is not None
    kitchen = ar.async_get(hass).async_create("Kitchen")
    router = _device(hass, "unifi", "router")
    bridge = _device(hass, "hue", "bridge")
    lamp = _device(hass, "hue", "lamp", via_device_id=bridge.id)
    # Two steps down, in a room of its own: the walk goes all the way.
    hall = ar.async_get(hass).async_create("Hall")
    remote = _device(hass, "hue", "remote", via_device_id=lamp.id)
    registry = dr.async_get(hass)
    registry.async_update_device(lamp.id, area_id=kitchen.id)
    registry.async_update_device(remote.id, area_id=hall.id)
    registry.async_update_device(router.id, labels={label_id})
    light = er.async_get(hass).async_get_or_create(
        "light", "hue", "lamp", device_id=lamp.id
    )
    hass.states.async_set(light.entity_id, STATE_UNAVAILABLE)
    xray = async_get_xray(hass)
    went = Unreachable(at=dt_util.utcnow(), exact=True)

    def focus() -> dict[str, Any]:
        with patch.object(xray_module, "async_unreachable_since", return_value=went):
            found = async_focus(hass, model, device_id=lamp.id)
        assert found is not None
        return found["device"]

    model = await xray.async_index()
    assert focus()["state"] == STATE_DEVICE_UNAVAILABLE
    assert focus()["unavailable_since"] == went.as_dict()
    await _pass(hass, freezer)
    ticks.clear()

    registry.async_update_device(bridge.id, via_device_id=router.id)
    await _pass(hass, freezer)

    assert any(kitchen.id in areas for _, areas in ticks)
    assert any(hall.id in areas for _, areas in ticks)
    model = await xray.async_index()
    assert focus()["state"] == STATE_OK
    assert focus()["unavailable_since"] is None


async def test_a_hub_moved_into_a_skipped_room_ticks_where_it_is(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    ticks: list[tuple[list[str], set[str | None]]],
) -> None:
    """Test a hub moved into a skipped room ticks the rooms of what is behind it.

    The lamp behind it, in the kitchen, is kept out of Spook with it.
    """
    await async_follow_exclusions(hass)
    kitchen = ar.async_get(hass).async_create("Kitchen")
    attic = ar.async_get(hass).async_create("Attic")
    async_get_settings(hass).async_add_exclusion("area", attic.id)
    bridge = _device(hass, "hue", "bridge")
    lamp = _device(hass, "hue", "lamp", via_device_id=bridge.id)
    registry = dr.async_get(hass)
    registry.async_update_device(lamp.id, area_id=kitchen.id)
    light = er.async_get(hass).async_get_or_create(
        "light", "hue", "lamp", device_id=lamp.id
    )
    hass.states.async_set(light.entity_id, STATE_UNAVAILABLE)
    xray = async_get_xray(hass)

    async def lamp_state() -> str:
        overview = async_overview(hass, await xray.async_index())
        return {row["id"]: row for row in overview["devices"]}[lamp.id]["state"]

    assert await lamp_state() == STATE_DEVICE_UNAVAILABLE
    await _pass(hass, freezer)
    ticks.clear()

    registry.async_update_device(bridge.id, area_id=attic.id)
    await _pass(hass, freezer)

    assert any(kitchen.id in areas for _, areas in ticks)
    assert await lamp_state() == STATE_OK


async def test_a_device_is_judged_by_its_own_entities(hass: HomeAssistant) -> None:
    """Test a helper put on a skipped device does not keep it reported.

    Every entity of the lamp's own integration is skipped. A template sensor
    somebody put on it is not, and is unavailable with it. The same as the
    unavailable devices card: the lamp is kept out.
    """
    await async_follow_exclusions(hass)
    label_id = async_get_settings(hass).exclusion_label_id
    assert label_id is not None
    lamp = _device(hass, "hue", "lamp")
    entities = er.async_get(hass)
    light = entities.async_get_or_create(
        "light",
        "hue",
        "lamp",
        device_id=lamp.id,
        config_entry=hass.config_entries.async_get_entry(lamp.config_entry_id),
    )
    helper = entities.async_get_or_create(
        "sensor",
        "template",
        "lamp_power",
        device_id=lamp.id,
        config_entry=_entry(hass, "template"),
    )
    entities.async_update_entity(light.entity_id, labels={label_id})
    for entity_id in (light.entity_id, helper.entity_id):
        hass.states.async_set(entity_id, STATE_UNAVAILABLE)
    await hass.async_block_till_done()

    (row,) = async_overview(hass, async_read_model(hass))["devices"]

    assert row["state"] == STATE_OK


async def test_a_room_from_a_twin_says_so(hass: HomeAssistant) -> None:
    """Test a device in its twin's room says it is there, and why.

    Home Assistant has it in no area: that is the difference. So has a
    part of it, without an area of its own. A device in a room of its
    own, or in none at all, did not inherit one.
    """
    kitchen = ar.async_get(hass).async_create("Kitchen")
    registry = dr.async_get(hass)
    mac = {(dr.CONNECTION_NETWORK_MAC, _MAC)}
    plug = _device(hass, "shelly", "plug", connections=mac)
    client = _device(hass, "unifi", "client", connections=mac)
    registry.async_update_device(plug.id, area_id=kitchen.id)
    channel = registry.async_get_or_create_child(
        config_entry_id=client.config_entry_id,
        identifiers={("unifi", "client-port")},
        name="Port",
        parent_device_id=client.id,
    )
    own_channel = registry.async_get_or_create_child(
        config_entry_id=plug.config_entry_id,
        identifiers={("shelly", "plug-1")},
        name="Channel",
        parent_device_id=plug.id,
    )
    loose = _device(hass, "zha", "button")

    # The premise: Home Assistant has the client, and its part, nowhere.
    client = registry.async_get(client.id)
    assert client is not None
    assert dr.async_get_effective_area_id(hass, client) is None
    channel = registry.async_get(channel.id)
    assert channel is not None
    assert dr.async_get_effective_area_id(hass, channel) is None

    model = async_read_model(hass)

    assert model.devices[client.id].area_id == kitchen.id
    assert model.devices[client.id].area_inherited
    assert model.devices[channel.id].area_id == kitchen.id
    assert model.devices[channel.id].area_inherited
    assert not model.devices[plug.id].area_inherited
    assert model.devices[own_channel.id].area_id == kitchen.id
    assert not model.devices[own_channel.id].area_inherited
    assert model.devices[loose.id].area_id is None
    assert not model.devices[loose.id].area_inherited
    area = async_area(hass, model, kitchen.id)
    assert area is not None
    assert {row["id"]: row["area_inherited"] for row in area["devices"]} == {
        plug.id: False,
        client.id: True,
        channel.id: True,
        own_channel.id: False,
    }


async def test_a_child_of_a_part_is_in_its_room_but_not_in_a_room_of_its_own(  # pylint: disable=too-many-locals
    hass: HomeAssistant,
) -> None:
    """Test a child of a part takes the part's room, and Home Assistant has it in none.

    A part with no room of its own is in the room of its whole, and a child
    device of that part is drawn in the same room. Neither is in a room Home
    Assistant knows about, so no room reaches the child through it.
    """
    registry = dr.async_get(hass)
    areas = ar.async_get(hass)
    kitchen = areas.async_create("Kitchen")
    shelly = _entry(hass, "shelly")

    def device(key: str, **kwargs: Any) -> dr.DeviceEntry:
        return registry.async_get_or_create(
            config_entry_id=shelly.entry_id,
            identifiers={("shelly", key)},
            name=key,
            manufacturer="Shelly",
            model="Plus 1",
            **kwargs,
        )

    whole = device("whole")
    registry.async_update_device(whole.id, area_id=kitchen.id)
    part = device("part", via_device_id=whole.id)
    child = registry.async_get_or_create_child(
        config_entry_id=shelly.entry_id,
        identifiers={("shelly", "part-1")},
        name="Channel",
        parent_device_id=part.id,
    )

    model = async_read_model(hass)

    assert model.devices[part.id].area_id == kitchen.id
    assert model.devices[part.id].area_from_whole
    assert model.devices[child.id].area_id == kitchen.id
    assert model.devices[child.id].area_from_whole
    assert not model.devices[child.id].area_inherited

    ways = async_ways_in(hass, model, [child.id], [])
    assert kitchen.id not in ways.areas


async def test_one_twin_stands_for_the_thing(  # pylint: disable=too-many-locals
    hass: HomeAssistant,
) -> None:
    """Test one twin leads, and the things count each twin group once.

    The one with an area of its own leads, then the one with the most
    enabled main entities, then the integration. A twin may have more of
    them and still follow one with an area.
    """
    kitchen = ar.async_get(hass).async_create("Kitchen")
    registry = dr.async_get(hass)
    entities = er.async_get(hass)

    def twin(domain: str, mac: str) -> str:
        return _device(
            hass, domain, mac, connections={(dr.CONNECTION_NETWORK_MAC, mac)}
        ).id

    def give(device_id: str, main: int, disabled: int = 0) -> None:
        for number in range(main + disabled):
            entities.async_get_or_create(
                "sensor",
                "zha",
                f"{device_id}_{number}",
                device_id=device_id,
                disabled_by=(er.RegistryEntryDisabler.USER if number >= main else None),
            )

    # An area of its own beats more entities.
    in_kitchen = twin("shelly", "02:00:00:00:00:01")
    busy = twin("unifi", "02:00:00:00:00:01")
    registry.async_update_device(in_kitchen, area_id=kitchen.id)
    give(busy, main=3)
    # Without areas, the most enabled main entities lead, even with the
    # higher ID. Disabled ones do not count.
    one, two = sorted(
        (twin("shelly", "02:00:00:00:00:02"), twin("unifi", "02:00:00:00:00:02"))
    )
    give(two, main=2)
    give(one, main=1, disabled=3)
    # No area, as many entities: the integration, whatever the IDs are.
    first = twin("shelly", "02:00:00:00:00:03")
    second = twin("unifi", "02:00:00:00:00:03")
    alone = _device(hass, "hue", "lamp").id

    model = async_read_model(hass)

    assert model.devices[in_kitchen].twin_of is None
    assert model.devices[busy].twin_of == in_kitchen
    assert model.devices[two].twin_of is None
    assert model.devices[one].twin_of == two
    assert model.devices[first].twin_of is None
    assert model.devices[second].twin_of == first
    assert model.devices[alone].twin_of is None
    # The same answer every time.
    for _ in range(3):
        again = async_read_model(hass)
        assert {
            device_id: device.twin_of for device_id, device in again.devices.items()
        } == {device_id: device.twin_of for device_id, device in model.devices.items()}

    overview = async_overview(hass, model)
    assert overview["counts"]["devices"] == 7  # noqa: PLR2004
    assert overview["counts"]["things"] == 4  # noqa: PLR2004
    rows = {row["id"]: row for row in overview["devices"]}
    assert rows[busy]["twin_of"] == in_kitchen
    assert rows[in_kitchen]["twin_of"] is None


def _twin(device_id: str, integration: str, name: str, *others: str) -> ModelDevice:
    """Return a device of a twin group, nothing else known of it."""
    return ModelDevice(
        id=device_id,
        name=name,
        area_id=None,
        integration=integration,
        integration_name=None,
        manufacturer=None,
        model=None,
        hub_id=None,
        part_of=None,
        service=False,
        disabled=False,
        same_as=others,
    )


def test_a_tie_between_twins_survives_new_ids() -> None:
    """Test a tie the area and the entities leave goes the same in every home.

    Before, the lowest ID broke it, and an ID is made at random. So two
    homes with the same devices, like a fresh one for the screenshots, could
    draw the thing as either. A tie between two integrations re-leads now,
    by the integration. Twins of one integration still go by the ID, never
    by the name: a rename must not change which twin leads.
    """
    devices = {
        device.id: device
        for device in (
            # Re-leads: the lower ID is the later integration.
            _twin("a", "unifi", "Hue Bridge", "b"),
            _twin("b", "hue", "Hue Bridge", "a"),
            # Unchanged: one integration, the ID, whatever the names.
            _twin("c", "zha", "Plug", "d"),
            _twin("d", "zha", "Kitchen plug", "c"),
        )
    }

    assert _twin_leaders(devices, {}) == {
        "a": "b",
        "b": "b",
        "c": "c",
        "d": "c",
    }
    # The area and the entities still come first.
    assert _twin_leaders(devices, {"a": 1}) == {
        "a": "a",
        "b": "a",
        "c": "c",
        "d": "c",
    }


async def test_one_twin_stands_for_a_chain_of_twins(hass: HomeAssistant) -> None:
    """Test a, b and c are one thing with one lead, when a and c share nothing.

    A shares a MAC with b, and b a Bluetooth address with c. The one with
    an area of its own leads all three, from either end.
    """
    kitchen = ar.async_get(hass).async_create("Kitchen")
    registry = dr.async_get(hass)
    plug = _device(
        hass, "shelly", "plug", connections={(dr.CONNECTION_NETWORK_MAC, _MAC)}
    ).id
    client = _device(
        hass,
        "unifi",
        "client",
        connections={
            (dr.CONNECTION_NETWORK_MAC, _MAC),
            (dr.CONNECTION_BLUETOOTH, "AA:BB:CC:DD:EE:02"),
        },
    ).id
    thermometer = _device(
        hass,
        "inkbird",
        "thermometer",
        connections={(dr.CONNECTION_BLUETOOTH, "AA:BB:CC:DD:EE:02")},
    ).id
    registry.async_update_device(thermometer, area_id=kitchen.id)

    model = async_read_model(hass)

    assert model.devices[thermometer].twin_of is None
    assert model.devices[client].twin_of == thermometer
    assert model.devices[plug].twin_of == thermometer
    assert async_overview(hass, model)["counts"]["things"] == 1


async def test_a_new_unit_reads_the_batteries_again(hass: HomeAssistant) -> None:
    """Test a battery that changes its unit is heard: no percent, no level.

    The premise: the registry says so, with the unit in the changes.
    """
    lamp = _device(hass, "zha", "lamp")
    entity = er.async_get(hass).async_get_or_create(
        "sensor",
        "zha",
        "battery",
        device_id=lamp.id,
        original_device_class="battery",
        unit_of_measurement=PERCENTAGE,
    )
    hass.states.async_set(entity.entity_id, "5")
    xray = async_get_xray(hass)
    model = await xray.async_index()
    assert model.batteries[lamp.id].level_sensors == [entity.entity_id]
    heard: list[Any] = []
    hass.bus.async_listen(er.EVENT_ENTITY_REGISTRY_UPDATED, heard.append)

    er.async_get(hass).async_update_entity(entity.entity_id, unit_of_measurement="mV")
    await hass.async_block_till_done()

    assert heard[0].data["changes"] == {"unit_of_measurement": PERCENTAGE}
    again = await xray.async_index()
    assert again is not model
    assert lamp.id not in again.batteries


async def test_it_hears_every_entity_field_it_reads(hass: HomeAssistant) -> None:
    """Test every field of an entity the model reads is one a change is heard of.

    A field read but not listened for leaves the model out of date when it
    changes. Read on a home with every kind of entity the model tells apart.
    """
    kitchen = ar.async_get(hass).async_create("Kitchen")
    entities = er.async_get(hass)
    lamp = _device(hass, "zha", "lamp")
    phone = _device(hass, "mobile_app", "phone")
    for domain, platform, device, kwargs in (
        # Only an entity with a name of its own can have an area of its own.
        ("light", "zha", lamp, {"original_name": "Reading light"}),
        ("sensor", "zha", lamp, {"original_device_class": "battery"}),
        ("binary_sensor", "zha", lamp, {"original_device_class": "battery"}),
        ("switch", "zha", lamp, {"entity_category": er.EntityCategory.CONFIG}),
        ("sensor", "mobile_app", phone, {"original_device_class": "battery"}),
        ("vacuum", "zha", None, {}),
    ):
        entities.async_get_or_create(
            domain,
            platform,
            f"{domain}_{platform}",
            device_id=device.id if device else None,
            **kwargs,
        )

    reading_light = entities.async_get_entity_id("light", "zha", "light_zha")
    assert reading_light is not None
    entities.async_update_entity(reading_light, area_id=kitchen.id)

    with registry_reads.reading() as fields:
        async_read_model(hass)

    assert fields
    assert fields <= _ENTITY_FIELDS, fields - _ENTITY_FIELDS


async def test_a_moved_entity_is_heard(hass: HomeAssistant) -> None:
    """Test an entity moved to another integration reads the model again.

    The premise: Home Assistant says so, with the platform in the changes.
    """
    phone = _device(hass, "zha", "phone")
    entity = er.async_get(hass).async_get_or_create(
        "sensor",
        "zha",
        "battery",
        config_entry=_entry(hass, "zha"),
        device_id=phone.id,
        original_device_class="battery",
    )
    xray = async_get_xray(hass)
    model = await xray.async_index()
    assert phone.id in model.batteries
    heard: list[Any] = []
    hass.bus.async_listen(er.EVENT_ENTITY_REGISTRY_UPDATED, heard.append)

    er.async_get(hass).async_update_entity_platform(
        entity.entity_id,
        "mobile_app",
        new_config_entry_id=_entry(hass, "mobile_app").entry_id,
    )
    await hass.async_block_till_done()

    assert "platform" in heard[0].data["changes"]
    again = await xray.async_index()
    assert again is not model
    assert phone.id not in again.batteries


async def test_a_new_lead_ticks_where_the_other_twin_is(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    ticks: list[tuple[list[str], set[str | None]]],
) -> None:
    """Test a twin that takes the lead ticks for the area of the one that lost it.

    Both are in a room of their own, so the one in the office changes while
    nothing in the office moved.
    """
    areas = ar.async_get(hass)
    hall = areas.async_create("Hall")
    office = areas.async_create("Office")
    registry = dr.async_get(hass)
    entities = er.async_get(hass)
    mac = {(dr.CONNECTION_NETWORK_MAC, _MAC)}
    plug = _device(hass, "shelly", "plug", connections=mac)
    client = _device(hass, "unifi", "client", connections=mac)
    registry.async_update_device(plug.id, area_id=hall.id)
    registry.async_update_device(client.id, area_id=office.id)
    for key in ("one", "two"):
        entities.async_get_or_create("sensor", "unifi", key, device_id=client.id)
    xray = async_get_xray(hass)
    assert (await xray.async_index()).devices[plug.id].twin_of == client.id
    await _pass(hass, freezer)
    ticks.clear()

    for key in ("one", "two", "three"):
        entities.async_get_or_create("switch", "shelly", key, device_id=plug.id)
    await _pass(hass, freezer)

    assert ticks == [(["entities"], {hall.id, office.id})]
    assert (await xray.async_index()).devices[client.id].twin_of == plug.id

    # And back, when they go: the model knows where they were.
    ticks.clear()
    for key in ("one", "two", "three"):
        entity_id = entities.async_get_entity_id("switch", "shelly", key)
        assert entity_id is not None
        entities.async_remove(entity_id)
    await _pass(hass, freezer)

    assert ticks == [(["entities"], {hall.id, office.id})]
    assert (await xray.async_index()).devices[plug.id].twin_of == client.id


async def test_a_device_that_loses_its_room_ticks_where_its_twin_is(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    ticks: list[tuple[list[str], set[str | None]]],
) -> None:
    """Test a device without a room of its own any more lands in its twin's.

    That room gets it, so it ticks too, even though the change only names
    the room it left.
    """
    areas = ar.async_get(hass)
    hall = areas.async_create("Hall")
    office = areas.async_create("Office")
    registry = dr.async_get(hass)
    mac = {(dr.CONNECTION_NETWORK_MAC, _MAC)}
    plug = _device(hass, "shelly", "plug", connections=mac)
    client = _device(hass, "unifi", "client", connections=mac)
    registry.async_update_device(plug.id, area_id=hall.id)
    registry.async_update_device(client.id, area_id=office.id)
    xray = async_get_xray(hass)
    await xray.async_index()
    await _pass(hass, freezer)
    ticks.clear()

    registry.async_update_device(plug.id, area_id=None)
    await _pass(hass, freezer)

    assert ticks == [(["devices"], {hall.id, office.id, None})]
    model = await xray.async_index()
    assert model.devices[plug.id].area_id == office.id
    assert model.devices[plug.id].area_inherited


async def test_an_entity_elsewhere_ticks_where_its_device_is(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    ticks: list[tuple[list[str], set[str | None]]],
) -> None:
    """Test a battery placed in the hall ticks for its device in the kitchen too.

    What the device is and how its battery is doing are on its row in the
    kitchen, whatever room the entity itself is in.
    """
    areas = ar.async_get(hass)
    kitchen = areas.async_create("Kitchen")
    hall = areas.async_create("Hall")
    entities = er.async_get(hass)
    sensor = _device(hass, "zha", "sensor")
    dr.async_get(hass).async_update_device(sensor.id, area_id=kitchen.id)
    # Only an entity with a name of its own can have an area of its own.
    battery = entities.async_get_or_create(
        "sensor",
        "zha",
        "battery",
        device_id=sensor.id,
        original_name="Battery",
        original_device_class="battery",
        unit_of_measurement=PERCENTAGE,
    )
    entities.async_update_entity(battery.entity_id, area_id=hall.id)
    xray = async_get_xray(hass)
    assert sensor.id in (await xray.async_index()).batteries
    await _pass(hass, freezer)
    ticks.clear()

    entities.async_update_entity(battery.entity_id, unit_of_measurement="mV")
    await _pass(hass, freezer)

    assert ticks == [(["entities"], {kitchen.id, hall.id})]
    assert sensor.id not in (await xray.async_index()).batteries


async def test_an_entity_of_a_twin_ticks_where_the_twin_is_drawn(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    ticks: list[tuple[list[str], set[str | None]]],
) -> None:
    """Test an entity of the router's view of the kitchen plug ticks the kitchen.

    Home Assistant has that device in no area, X-ray draws it in the kitchen.
    """
    kitchen = ar.async_get(hass).async_create("Kitchen")
    mac = {(dr.CONNECTION_NETWORK_MAC, _MAC)}
    plug = _device(hass, "shelly", "plug", connections=mac)
    client = _device(hass, "unifi", "client", connections=mac)
    dr.async_get(hass).async_update_device(plug.id, area_id=kitchen.id)
    xray = async_get_xray(hass)
    assert (await xray.async_index()).devices[client.id].area_id == kitchen.id
    await _pass(hass, freezer)
    ticks.clear()

    er.async_get(hass).async_get_or_create(
        "device_tracker", "unifi", "client", device_id=client.id
    )
    await _pass(hass, freezer)

    assert ticks == [(["entities"], {kitchen.id, None})]


async def test_a_device_going_unreachable_ticks_where_it_is(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    ticks: list[tuple[list[str], set[str | None]]],
) -> None:
    """Test a device becoming unreachable, and back, ticks its area.

    The model stays as it is: states are read at every ask. A state that
    leaves it reachable, or an entity of no device, ticks nothing.
    """
    kitchen = ar.async_get(hass).async_create("Kitchen")
    lamp = _device(hass, "hue", "lamp")
    dr.async_get(hass).async_update_device(lamp.id, area_id=kitchen.id)
    light = er.async_get(hass).async_get_or_create(
        "light", "hue", "lamp", device_id=lamp.id
    )
    hass.states.async_set(light.entity_id, "on")
    hass.states.async_set("sensor.outside", "12")
    xray = async_get_xray(hass)
    model = await xray.async_index()
    await _pass(hass, freezer)
    ticks.clear()

    hass.states.async_set(light.entity_id, "off")
    hass.states.async_set("sensor.outside", STATE_UNAVAILABLE)
    await _pass(hass, freezer)
    assert ticks == []

    hass.states.async_set(light.entity_id, STATE_UNAVAILABLE)
    await _pass(hass, freezer)
    assert ticks == [(["states"], {kitchen.id})]

    hass.states.async_set(light.entity_id, "on")
    await _pass(hass, freezer)
    assert ticks[1:] == [(["states"], {kitchen.id})]
    assert await xray.async_index() is model


async def test_a_part_going_unreachable_ticks_where_its_device_is(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    ticks: list[tuple[list[str], set[str | None]]],
) -> None:
    """Test the last part of a device that goes ticks the device's area too.

    The device is reachable through its part: it goes along.
    """
    kitchen = ar.async_get(hass).async_create("Kitchen")
    hall = ar.async_get(hass).async_create("Hall")
    registry = dr.async_get(hass)
    entry = _entry(hass, "lightwave_smart")
    product = {"manufacturer": "LightwaveRF", "model": "L42"}
    sockets = registry.async_get_or_create(
        config_entry_id=entry.entry_id,
        identifiers={("lightwave_smart", "d")},
        **product,
    )
    socket = registry.async_get_or_create(
        config_entry_id=entry.entry_id,
        identifiers={("lightwave_smart", "s")},
        via_device_id=sockets.id,
        **product,
    )
    registry.async_update_device(sockets.id, area_id=kitchen.id)
    registry.async_update_device(socket.id, area_id=hall.id)
    switch = er.async_get(hass).async_get_or_create(
        "switch", "lightwave_smart", "s", device_id=socket.id
    )
    hass.states.async_set(switch.entity_id, "on")
    xray = async_get_xray(hass)
    await xray.async_index()
    await _pass(hass, freezer)
    ticks.clear()

    hass.states.async_set(switch.entity_id, STATE_UNAVAILABLE)
    await _pass(hass, freezer)
    assert ticks == [(["states"], {kitchen.id, hall.id})]


async def test_a_battery_changing_ticks_where_its_device_is(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    ticks: list[tuple[list[str], set[str | None]]],
) -> None:
    """Test a new battery level ticks, a new attribute on it does not."""
    kitchen = ar.async_get(hass).async_create("Kitchen")
    sensor = _device(hass, "zha", "sensor")
    dr.async_get(hass).async_update_device(sensor.id, area_id=kitchen.id)
    battery = er.async_get(hass).async_get_or_create(
        "sensor",
        "zha",
        "battery",
        device_id=sensor.id,
        original_device_class="battery",
        unit_of_measurement=PERCENTAGE,
    )
    hass.states.async_set(battery.entity_id, "40")
    xray = async_get_xray(hass)
    await xray.async_index()
    await _pass(hass, freezer)
    ticks.clear()

    hass.states.async_set(battery.entity_id, "40", {"voltage": 2.9})
    await _pass(hass, freezer)
    assert ticks == []

    hass.states.async_set(battery.entity_id, "15")
    await _pass(hass, freezer)
    assert ticks == [(["states"], {kitchen.id})]


async def test_a_home_battery_level_still_ticks(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    ticks: list[tuple[list[str], set[str | None]]],
) -> None:
    """Test a home battery's level changing ticks: it is never low, and shows."""
    kitchen = ar.async_get(hass).async_create("Kitchen")
    inverter = _device(hass, "zha", "inverter")
    dr.async_get(hass).async_update_device(inverter.id, area_id=kitchen.id)
    battery = er.async_get(hass).async_get_or_create(
        "sensor",
        "zha",
        "battery",
        device_id=inverter.id,
        original_device_class="battery",
        unit_of_measurement=PERCENTAGE,
    )
    hass.states.async_set(battery.entity_id, "40")
    await async_make_home_battery(hass, inverter.id)
    xray = async_get_xray(hass)
    await xray.async_index()
    await _pass(hass, freezer)
    ticks.clear()

    hass.states.async_set(battery.entity_id, "15")
    await _pass(hass, freezer)

    assert ticks == [(["states"], {kitchen.id})]


async def test_a_new_battery_level_ticks_everywhere(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    ticks: list[tuple[list[str], set[str | None]]],
) -> None:
    """Test a new level for a low battery ticks every area, other settings not."""
    kitchen = ar.async_get(hass).async_create("Kitchen")
    lamp = _device(hass, "hue", "lamp")
    _device(hass, "shelly", "plug")
    dr.async_get(hass).async_update_device(lamp.id, area_id=kitchen.id)
    xray = async_get_xray(hass)
    await xray.async_index()
    await _pass(hass, freezer)
    ticks.clear()
    settings = async_get_settings(hass)

    settings.async_set_switches({XRAY_IN_SIDEBAR: True})
    await _pass(hass, freezer)
    assert ticks == []

    settings.async_set_numbers({LOW_BATTERY_LEVEL: settings.low_battery_level + 5})
    await _pass(hass, freezer)
    assert ticks == [(["states"], {kitchen.id, None})]
