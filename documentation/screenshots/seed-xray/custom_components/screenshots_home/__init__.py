"""The X-ray home on spook.boo: every device, in its room, on its network.

Set up from configuration.yaml, before the stand-ins. The `zha`, `unifi`,
`hue` and `zwave_js` stand-ins next to it each hold their network in memory, the way Spook's own
readers read it, and get their devices from here: through `hass.data`, as
one custom integration cannot import another. Each device is registered in
its room, with what it switches and measures as real entities, the way an
integration makes them. So X-ray finds them the way it finds any device.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import timedelta
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any

from homeassistant.components.binary_sensor import BinarySensorEntity
from homeassistant.components.light import (
    ATTR_BRIGHTNESS,
    ColorMode,
    LightEntity,
)
from homeassistant.components.sensor import (
    SensorDeviceClass,
    SensorEntity,
    SensorStateClass,
)
from homeassistant.components.switch import SwitchEntity
from homeassistant.const import (
    PERCENTAGE,
    Platform,
    UnitOfEnergy,
    UnitOfPower,
    UnitOfTemperature,
)
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers.device_registry import DeviceInfo
from homeassistant.util import dt as dt_util

if TYPE_CHECKING:
    from collections.abc import Iterable

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.entity import Entity
    from homeassistant.helpers.entity_platform import AddEntitiesCallback
    from homeassistant.helpers.typing import ConfigType

DOMAIN = "screenshots_home"

#: The platforms of a stand-in, each holding entities of its devices.
PLATFORMS = [Platform.BINARY_SENSOR, Platform.LIGHT, Platform.SENSOR, Platform.SWITCH]

# What a sensor measures: its device class, unit and state class.
_SENSORS: dict[str, tuple[SensorDeviceClass, str, SensorStateClass]] = {
    "battery": (SensorDeviceClass.BATTERY, PERCENTAGE, SensorStateClass.MEASUREMENT),
    "power": (SensorDeviceClass.POWER, UnitOfPower.WATT, SensorStateClass.MEASUREMENT),
    "energy": (
        SensorDeviceClass.ENERGY,
        UnitOfEnergy.KILO_WATT_HOUR,
        SensorStateClass.TOTAL_INCREASING,
    ),
    "temperature": (
        SensorDeviceClass.TEMPERATURE,
        UnitOfTemperature.CELSIUS,
        SensorStateClass.MEASUREMENT,
    ),
}


@dataclass(frozen=True, kw_only=True)
class Device:  # pylint: disable=too-many-instance-attributes
    """One device of the home, what it has, and how it talks."""

    #: What the others here, the history and the shots know it by: the same
    #: in every language.
    key: str
    #: What people read, from `seed/names/<language>.yml`.
    name: str
    #: Its area ID. None for no room yet.
    room: str | None
    #: What it is: "light", "switch", the device class of a binary sensor,
    #: or None for a device with nothing to switch, like a meter.
    main: str | None = None
    #: What it measures, by `_SENSORS`. None measures, but has no number now.
    measures: dict[str, float | None] = field(default_factory=dict)
    #: False for a device Home Assistant cannot reach: every entity of it is
    #: unavailable.
    reachable: bool = True
    #: What it talks through: its Zigbee parent, its access point, or the
    #: switch or UniFi device it is plugged in. None for the top of a network.
    via: str | None = None
    #: How well that hears it: Zigbee's link quality, or Wi-Fi's dBm.
    heard: int | None = None
    #: The port it is plugged in, by cable.
    port: int | None = None
    #: A Zigbee or Z-Wave device that passes others on.
    router: bool = False
    #: How bright a light that dims is, from 1 to 255. None for one that only
    #: switches.
    brightness: int | None = None


COORDINATOR = "zigbee_coordinator"

# The Zigbee network, the coordinator first and each one after its parent.
ZIGBEE = [
    Device(
        key=COORDINATOR,
        name="${xray.device.zigbee_coordinator}",
        room="meter_cupboard",
        router=True,
    ),
    Device(
        key="hallway_plug",
        name="${xray.device.hallway_plug}",
        room="hallway",
        main="switch",
        measures={"power": 4, "energy": 21.4},
        via=COORDINATOR,
        heard=228,
        router=True,
    ),
    Device(
        key="heat_pump_meter",
        name="${xray.device.heat_pump_meter}",
        room="meter_cupboard",
        measures={"power": 1320, "energy": 3412.8},
        via=COORDINATOR,
        heard=236,
        router=True,
    ),
    Device(
        key="kitchen_group",
        name="${xray.device.kitchen_group}",
        room="meter_cupboard",
        measures={"power": 450, "energy": 1873.2},
        via=COORDINATOR,
        heard=241,
        router=True,
    ),
    Device(
        key="fridge_plug",
        name="${xray.device.fridge_plug}",
        room="kitchen",
        main="switch",
        measures={"power": 92, "energy": 412.6},
        via=COORDINATOR,
        heard=182,
        router=True,
    ),
    Device(
        key="washing_machine_plug",
        name="${xray.device.washing_machine_plug}",
        room="kitchen",
        main="switch",
        measures={"power": 640, "energy": 287.9},
        via="fridge_plug",
        heard=205,
        router=True,
    ),
    Device(
        key="coffee_machine_plug",
        name="${xray.device.coffee_machine_plug}",
        room="kitchen",
        main="switch",
        measures={"power": 7, "energy": 64.1},
        via="fridge_plug",
        heard=190,
        router=True,
    ),
    Device(
        key="oven",
        name="${xray.device.oven}",
        room="kitchen",
        measures={"power": 300, "energy": 512.3},
        via="fridge_plug",
        heard=176,
        router=True,
    ),
    # Its power sensor has no number right now, so the kitchen uses at least
    # what the rest says.
    Device(
        key="dishwasher",
        name="${xray.device.dishwasher}",
        room="kitchen",
        measures={"power": None, "energy": 398.0},
        via="fridge_plug",
        heard=168,
        router=True,
    ),
    Device(
        key="freezer_plug",
        name="${xray.device.freezer_plug}",
        room="basement",
        main="switch",
        measures={"power": 60, "energy": 702.5},
        via=COORDINATOR,
        heard=124,
        router=True,
    ),
    Device(
        key="reading_lamp",
        name="${xray.device.reading_lamp}",
        room="living_room",
        main="light",
        via="hallway_plug",
        heard=162,
        router=True,
        brightness=178,
    ),
    Device(
        key="tv_plug",
        name="${xray.device.tv_plug}",
        room="living_room",
        main="switch",
        measures={"power": 85, "energy": 233.7},
        via="reading_lamp",
        heard=151,
        router=True,
    ),
    Device(
        key="floor_lamp",
        name="${xray.device.floor_lamp}",
        room="living_room",
        main="light",
        via="reading_lamp",
        heard=140,
        router=True,
    ),
    Device(
        key="landing_light",
        name="${xray.device.landing_light}",
        room="landing",
        main="light",
        via="hallway_plug",
        heard=118,
        router=True,
    ),
    Device(
        key="bedroom_ceiling",
        name="${xray.device.bedroom_ceiling}",
        room="bedroom",
        main="light",
        via="landing_light",
        heard=133,
        router=True,
    ),
    Device(
        key="heater_plug",
        name="${xray.device.heater_plug}",
        room="bedroom",
        main="switch",
        measures={"power": 166, "energy": 145.2},
        via="landing_light",
        heard=112,
        router=True,
    ),
    Device(
        key="homelab_plug",
        name="${xray.device.homelab_plug}",
        room="office",
        main="switch",
        measures={"power": 118, "energy": 1034.6},
        via="landing_light",
        heard=92,
        router=True,
    ),
    Device(
        key="desk_lamp",
        name="${xray.device.desk_lamp}",
        room="office",
        main="light",
        via="homelab_plug",
        heard=171,
        router=True,
    ),
    Device(
        key="mirror_light",
        name="${xray.device.mirror_light}",
        room="bathroom",
        main="light",
        via="landing_light",
        heard=139,
        router=True,
    ),
    Device(
        key="shed_plug",
        name="${xray.device.shed_plug}",
        room="garden",
        main="switch",
        via="washing_machine_plug",
        heard=46,
        router=True,
    ),
    # The end devices: they sleep, and only talk through their parent.
    Device(
        key="front_door_lock",
        name="${xray.device.front_door_lock}",
        room="hallway",
        main="lock",
        measures={"battery": 8},
        via="hallway_plug",
        heard=201,
    ),
    Device(
        key="hallway_motion",
        name="${xray.device.hallway_motion}",
        room="hallway",
        main="motion",
        measures={"battery": 64},
        via="hallway_plug",
        heard=148,
    ),
    Device(
        key="living_room_climate",
        name="${xray.device.living_room_climate}",
        room="living_room",
        measures={"temperature": 21.5, "battery": 62},
        via="reading_lamp",
        heard=183,
    ),
    Device(
        key="window_sensor",
        name="${xray.device.window_sensor}",
        room="living_room",
        main="window",
        measures={"battery": 90},
        via="floor_lamp",
        heard=160,
    ),
    Device(
        key="sink_leak_sensor",
        name="${xray.device.sink_leak_sensor}",
        room="kitchen",
        main="moisture",
        measures={"battery": 75},
        via="fridge_plug",
        heard=199,
    ),
    Device(
        key="bedroom_window",
        name="${xray.device.bedroom_window}",
        room="bedroom",
        main="window",
        measures={"battery": 55},
        reachable=False,
        via="heater_plug",
        heard=121,
    ),
    Device(
        key="bathroom_climate",
        name="${xray.device.bathroom_climate}",
        room="bathroom",
        measures={"temperature": 23.0, "battery": 11},
        via="mirror_light",
        heard=152,
    ),
    Device(
        key="gate_sensor",
        name="${xray.device.gate_sensor}",
        room="garden",
        main="door",
        measures={"battery": 40},
        reachable=False,
        via="shed_plug",
        heard=58,
    ),
    Device(
        key="mailbox_sensor",
        name="${xray.device.mailbox_sensor}",
        room=None,
        main="opening",
        measures={"battery": 70},
        via="shed_plug",
        heard=33,
    ),
]

HUE_BRIDGE = "hue_bridge"

# The Hue Bridge and the lamps on its own Zigbee network. The bridge says of
# each only whether it reaches it: the bedside lamp does not.
HUE = [
    Device(key=HUE_BRIDGE, name="${xray.device.hue_bridge}", room="living_room"),
    Device(
        key="sofa_lamp",
        name="${xray.device.sofa_lamp}",
        room="living_room",
        main="light",
        via=HUE_BRIDGE,
    ),
    Device(
        key="light_strip",
        name="${xray.device.light_strip}",
        room="living_room",
        main="light",
        via=HUE_BRIDGE,
    ),
    Device(
        key="kitchen_pendant",
        name="${xray.device.kitchen_pendant}",
        room="kitchen",
        main="light",
        via=HUE_BRIDGE,
    ),
    Device(
        key="counter_light",
        name="${xray.device.counter_light}",
        room="kitchen",
        main="light",
        via=HUE_BRIDGE,
    ),
    Device(
        key="bedside_lamp",
        name="${xray.device.bedside_lamp}",
        room="bedroom",
        main="light",
        reachable=False,
        via=HUE_BRIDGE,
    ),
    Device(
        key="wardrobe_light",
        name="${xray.device.wardrobe_light}",
        room="bedroom",
        main="light",
        via=HUE_BRIDGE,
    ),
    Device(
        key="office_spot",
        name="${xray.device.office_spot}",
        room="office",
        main="light",
        via=HUE_BRIDGE,
    ),
    Device(
        key="hallway_spot",
        name="${xray.device.hallway_spot}",
        room="hallway",
        main="light",
        via=HUE_BRIDGE,
    ),
    # Paired, and never given a room.
    Device(
        key="hue_color_lamp_1",
        name="${xray.device.hue_color_lamp_1}",
        room=None,
        main="light",
        via=HUE_BRIDGE,
    ),
    Device(
        key="hue_color_lamp_2",
        name="${xray.device.hue_color_lamp_2}",
        room=None,
        main="light",
        via=HUE_BRIDGE,
    ),
]

ZWAVE_STICK = "z_wave_stick"

# The Z-Wave network, the stick first, each after the node it routes home
# through, with how well the stick or that node heard its last answer. The
# shed door sensor is dead: its last message was tried through both plugs,
# and broke between them.
ZWAVE = [
    Device(
        key=ZWAVE_STICK,
        name="${xray.device.z_wave_stick}",
        room="meter_cupboard",
        router=True,
    ),
    Device(
        key="basement_plug",
        name="${xray.device.basement_plug}",
        room="basement",
        main="switch",
        via=ZWAVE_STICK,
        heard=-58,
        router=True,
    ),
    Device(
        key="garden_plug",
        name="${xray.device.garden_plug}",
        room="garden",
        main="switch",
        via="basement_plug",
        heard=-74,
        router=True,
    ),
    Device(
        key="shed_door_sensor",
        name="${xray.device.shed_door_sensor}",
        room="garden",
        main="door",
        measures={"battery": 35},
        reachable=False,
        via="garden_plug",
    ),
]

GATEWAY = "gateway"
CORE_SWITCH = "core_switch"
HALLWAY_ACCESS_POINT = "hallway_access_point"
OFFICE_ACCESS_POINT = "office_access_point"

# The UniFi devices, each after the one it hangs on, by cable. The gateway
# hangs on nothing UniFi knows.
UNIFI = [
    Device(key=GATEWAY, name="${xray.device.gateway}", room="meter_cupboard"),
    Device(
        key=CORE_SWITCH,
        name="${xray.device.core_switch}",
        room="meter_cupboard",
        via=GATEWAY,
        port=2,
    ),
    Device(
        key=HALLWAY_ACCESS_POINT,
        name="${xray.device.hallway_access_point}",
        room="hallway",
        via=CORE_SWITCH,
        port=1,
    ),
    Device(
        key=OFFICE_ACCESS_POINT,
        name="${xray.device.office_access_point}",
        room="office",
        via=CORE_SWITCH,
        port=3,
    ),
]

# The clients UniFi sees: on an access point, or plugged in the core switch.
CLIENTS = [
    Device(
        key="p1_meter",
        name="${xray.device.p1_meter}",
        room="meter_cupboard",
        measures={"power": 1860, "energy": 9431.2},
        via=HALLWAY_ACCESS_POINT,
        heard=-61,
    ),
    Device(
        key="inverter",
        name="${xray.device.inverter}",
        room="meter_cupboard",
        measures={"power": 1520, "energy": 6120.4},
        via=CORE_SWITCH,
        port=5,
    ),
    Device(
        key="television",
        name="${xray.device.television}",
        room="living_room",
        main="switch",
        via=CORE_SWITCH,
        port=6,
    ),
    Device(
        key="laptop_dock",
        name="${xray.device.laptop_dock}",
        room="office",
        via=CORE_SWITCH,
        port=7,
    ),
    # The same Hue Bridge the `hue` stand-in holds: one device, by its MAC.
    Device(
        key=HUE_BRIDGE,
        name="${xray.device.hue_bridge}",
        room="living_room",
        via=CORE_SWITCH,
        port=4,
    ),
    Device(
        key="robot_vacuum",
        name="${xray.device.robot_vacuum}",
        room="kitchen",
        main="switch",
        via=HALLWAY_ACCESS_POINT,
        heard=-71,
    ),
    Device(
        key="doorbell",
        name="${xray.device.doorbell}",
        room="hallway",
        main="occupancy",
        via=HALLWAY_ACCESS_POINT,
        heard=-58,
    ),
    Device(
        key="bedroom_speaker",
        name="${xray.device.bedroom_speaker}",
        room="bedroom",
        main="switch",
        via=OFFICE_ACCESS_POINT,
        heard=-63,
    ),
]

# Phones and laptops Home Assistant has no device for, by the access point
# they are on and how well it hears them. Only counted on where they are.
PHONES = [
    (HALLWAY_ACCESS_POINT, -55),
    (OFFICE_ACCESS_POINT, -49),
    (OFFICE_ACCESS_POINT, -67),
]


class Seen(SimpleNamespace):  # pylint: disable=too-few-public-methods
    """Something a network holds, last seen a few minutes ago whenever asked.

    So a picture taken an hour after the start says the same as one taken
    right away, and nothing goes stale while the shots are taken.
    """

    def __init__(self, minutes_ago: int, **held: Any) -> None:
        """Hold these, seen this many minutes ago."""
        super().__init__(**held)
        self._minutes_ago = minutes_ago

    @property
    def last_seen(self) -> int:
        """Return when it was last seen, in epoch seconds."""
        moment = dt_util.utcnow() - timedelta(minutes=self._minutes_ago)
        return int(moment.timestamp())


class Home:
    """What the stand-ins get from `hass.data`: the home, and how to add it."""

    zigbee = ZIGBEE
    coordinator = COORDINATOR
    hue = HUE
    hue_bridge = HUE_BRIDGE
    zwave = ZWAVE
    zwave_stick = ZWAVE_STICK
    unifi = UNIFI
    clients = CLIENTS
    phones = PHONES
    seen = Seen
    platforms = PLATFORMS

    def __init__(self, hass: HomeAssistant) -> None:
        """Hold the entities of each stand-in, until its platforms set up."""
        self._hass = hass
        self._entities: dict[str, list[tuple[Platform, Entity]]] = {}

    def mac(self, key: str) -> str:
        """Return the MAC address UniFi knows a device or client by.

        The Hue Bridge is a client too: the `hue` stand-in gives it the same
        one, so it is one device, seen by both.
        """
        every = [*self.unifi, *self.clients]
        index = next(index for index, device in enumerate(every) if device.key == key)
        return f"02:00:00:00:00:{index + 1:02x}"

    def add_devices(
        self, entry: ConfigEntry, devices: Iterable[tuple[Device, dict[str, Any]]]
    ) -> None:
        """Register the devices in their rooms, and hold their entities.

        Next to each, how its network knows it: its `identifiers` or
        `connections`, and the identifier of what it connects through,
        `via_device`, which comes before it.
        """
        registry = dr.async_get(self._hass)
        entities: list[tuple[Platform, Entity]] = []

        for device, known_by in devices:
            identifiers = known_by.get("identifiers", set())
            connections = known_by.get("connections", set())
            via = known_by.get("via_device")
            through = (
                registry.async_get_device_by_identifier(via, entry.entry_id)
                if via is not None
                else None
            )
            made = registry.async_get_or_create(
                config_entry_id=entry.entry_id,
                name=device.name,
                identifiers=identifiers,
                connections=connections,
                via_device_id=through.id if through is not None else None,
            )
            registry.async_update_device(made.id, area_id=device.room)
            info = DeviceInfo(identifiers=identifiers, connections=connections)
            entities.extend(_entities(device, info))

        self._entities[entry.entry_id] = entities

    def add_entities(
        self,
        entry: ConfigEntry,
        platform: Platform,
        async_add_entities: AddEntitiesCallback,
    ) -> None:
        """Add the entities of one platform of a stand-in."""
        async_add_entities(
            entity
            for kind, entity in self._entities[entry.entry_id]
            if kind is platform
        )


async def async_setup(hass: HomeAssistant, _config: ConfigType) -> bool:
    """Hand the home to the stand-ins."""
    hass.data[DOMAIN] = Home(hass)
    return True


def _entities(device: Device, info: DeviceInfo) -> Iterable[tuple[Platform, Entity]]:
    """Return the entities of one device."""
    if device.main == "light":
        yield Platform.LIGHT, _Light(device, info, "light")
    elif device.main == "switch":
        yield Platform.SWITCH, _Switch(device, info, "switch")
    elif device.main is not None:
        yield Platform.BINARY_SENSOR, _BinarySensor(device, info, device.main)

    for kind, value in device.measures.items():
        yield Platform.SENSOR, _Sensor(device, info, kind, value)


class _Part:  # pylint: disable=too-few-public-methods
    """What every entity of a device shares."""

    _attr_has_entity_name = True
    _attr_should_poll = False
    _platform: Platform

    def __init__(self, device: Device, info: DeviceInfo, kind: str) -> None:
        """Belong to the device, reachable when it is."""
        self._attr_unique_id = f"{device.key}_{kind}"
        # Home Assistant makes the ID of an entity out of its name, which is
        # in the language of the run. By the key, it is the same in each.
        self.entity_id = f"{self._platform}.{device.key}"
        self._attr_device_info = info
        self._attr_available = device.reachable


class _Light(_Part, LightEntity):
    """A lamp that is on, and switches."""

    _platform = Platform.LIGHT
    _attr_name = None
    _attr_color_mode = ColorMode.ONOFF
    _attr_supported_color_modes = {ColorMode.ONOFF}
    _attr_is_on = True

    def __init__(self, device: Device, info: DeviceInfo, kind: str) -> None:
        """Dim, when the device does."""
        super().__init__(device, info, kind)
        if device.brightness is not None:
            self._attr_color_mode = ColorMode.BRIGHTNESS
            self._attr_supported_color_modes = {ColorMode.BRIGHTNESS}
            self._attr_brightness = device.brightness

    async def async_turn_on(self, **kwargs: Any) -> None:
        """Switch it on."""
        self._attr_is_on = True
        if ATTR_BRIGHTNESS in kwargs:
            self._attr_brightness = kwargs[ATTR_BRIGHTNESS]
        self.async_write_ha_state()

    async def async_turn_off(self, **_kwargs: Any) -> None:
        """Switch it off."""
        self._attr_is_on = False
        self.async_write_ha_state()


class _Switch(_Part, SwitchEntity):
    """A plug that is on, and switches."""

    _platform = Platform.SWITCH
    _attr_name = None
    _attr_is_on = True

    async def async_turn_on(self, **_kwargs: Any) -> None:
        """Switch it on."""
        self._attr_is_on = True
        self.async_write_ha_state()

    async def async_turn_off(self, **_kwargs: Any) -> None:
        """Switch it off."""
        self._attr_is_on = False
        self.async_write_ha_state()


class _BinarySensor(_Part, BinarySensorEntity):
    """A sensor that sees nothing right now."""

    _platform = Platform.BINARY_SENSOR
    _attr_name = None
    _attr_is_on = False

    def __init__(self, device: Device, info: DeviceInfo, device_class: str) -> None:
        """Be the kind of sensor the device is."""
        super().__init__(device, info, device_class)
        self._attr_device_class = device_class


class _Sensor(_Part, SensorEntity):
    """A number the device measures, named after what it measures."""

    _platform = Platform.SENSOR

    def __init__(
        self, device: Device, info: DeviceInfo, kind: str, value: float | None
    ) -> None:
        """Measure one thing, and keep that number."""
        super().__init__(device, info, kind)
        self.entity_id = f"{self._platform}.{device.key}_{kind}"
        device_class, unit, state_class = _SENSORS[kind]
        self._attr_device_class = device_class
        self._attr_native_unit_of_measurement = unit
        self._attr_state_class = state_class
        self._attr_native_value = value
