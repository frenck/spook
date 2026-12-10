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
from homeassistant.components.light import ColorMode, LightEntity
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
from homeassistant.util import dt as dt_util, slugify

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


COORDINATOR = "Zigbee coordinator"

# The Zigbee network, the coordinator first and each one after its parent.
ZIGBEE = [
    Device(name=COORDINATOR, room="meter_cupboard", router=True),
    Device(
        name="Hallway plug",
        room="hallway",
        main="switch",
        measures={"power": 4, "energy": 21.4},
        via=COORDINATOR,
        heard=228,
        router=True,
    ),
    Device(
        name="Heat pump meter",
        room="meter_cupboard",
        measures={"power": 1320, "energy": 3412.8},
        via=COORDINATOR,
        heard=236,
        router=True,
    ),
    Device(
        name="Kitchen group",
        room="meter_cupboard",
        measures={"power": 450, "energy": 1873.2},
        via=COORDINATOR,
        heard=241,
        router=True,
    ),
    Device(
        name="Fridge plug",
        room="kitchen",
        main="switch",
        measures={"power": 92, "energy": 412.6},
        via=COORDINATOR,
        heard=182,
        router=True,
    ),
    Device(
        name="Washing machine plug",
        room="kitchen",
        main="switch",
        measures={"power": 640, "energy": 287.9},
        via="Fridge plug",
        heard=205,
        router=True,
    ),
    Device(
        name="Coffee machine plug",
        room="kitchen",
        main="switch",
        measures={"power": 7, "energy": 64.1},
        via="Fridge plug",
        heard=190,
        router=True,
    ),
    Device(
        name="Oven",
        room="kitchen",
        measures={"power": 300, "energy": 512.3},
        via="Fridge plug",
        heard=176,
        router=True,
    ),
    # Its power sensor has no number right now, so the kitchen uses at least
    # what the rest says.
    Device(
        name="Dishwasher",
        room="kitchen",
        measures={"power": None, "energy": 398.0},
        via="Fridge plug",
        heard=168,
        router=True,
    ),
    Device(
        name="Freezer plug",
        room="basement",
        main="switch",
        measures={"power": 60, "energy": 702.5},
        via=COORDINATOR,
        heard=124,
        router=True,
    ),
    Device(
        name="Reading lamp",
        room="living_room",
        main="light",
        via="Hallway plug",
        heard=162,
        router=True,
    ),
    Device(
        name="TV plug",
        room="living_room",
        main="switch",
        measures={"power": 85, "energy": 233.7},
        via="Reading lamp",
        heard=151,
        router=True,
    ),
    Device(
        name="Floor lamp",
        room="living_room",
        main="light",
        via="Reading lamp",
        heard=140,
        router=True,
    ),
    Device(
        name="Landing light",
        room="landing",
        main="light",
        via="Hallway plug",
        heard=118,
        router=True,
    ),
    Device(
        name="Bedroom ceiling",
        room="bedroom",
        main="light",
        via="Landing light",
        heard=133,
        router=True,
    ),
    Device(
        name="Heater plug",
        room="bedroom",
        main="switch",
        measures={"power": 166, "energy": 145.2},
        via="Landing light",
        heard=112,
        router=True,
    ),
    Device(
        name="Homelab plug",
        room="office",
        main="switch",
        measures={"power": 118, "energy": 1034.6},
        via="Landing light",
        heard=92,
        router=True,
    ),
    Device(
        name="Desk lamp",
        room="office",
        main="light",
        via="Homelab plug",
        heard=171,
        router=True,
    ),
    Device(
        name="Mirror light",
        room="bathroom",
        main="light",
        via="Landing light",
        heard=139,
        router=True,
    ),
    Device(
        name="Shed plug",
        room="garden",
        main="switch",
        via="Washing machine plug",
        heard=46,
        router=True,
    ),
    # The end devices: they sleep, and only talk through their parent.
    Device(
        name="Front door lock",
        room="hallway",
        main="lock",
        measures={"battery": 8},
        via="Hallway plug",
        heard=201,
    ),
    Device(
        name="Hallway motion",
        room="hallway",
        main="motion",
        measures={"battery": 64},
        via="Hallway plug",
        heard=148,
    ),
    Device(
        name="Living room climate",
        room="living_room",
        measures={"temperature": 21.5, "battery": 62},
        via="Reading lamp",
        heard=183,
    ),
    Device(
        name="Window sensor",
        room="living_room",
        main="window",
        measures={"battery": 90},
        via="Floor lamp",
        heard=160,
    ),
    Device(
        name="Sink leak sensor",
        room="kitchen",
        main="moisture",
        measures={"battery": 75},
        via="Fridge plug",
        heard=199,
    ),
    Device(
        name="Bedroom window",
        room="bedroom",
        main="window",
        measures={"battery": 55},
        reachable=False,
        via="Heater plug",
        heard=121,
    ),
    Device(
        name="Bathroom climate",
        room="bathroom",
        measures={"temperature": 23.0, "battery": 11},
        via="Mirror light",
        heard=152,
    ),
    Device(
        name="Gate sensor",
        room="garden",
        main="door",
        measures={"battery": 40},
        reachable=False,
        via="Shed plug",
        heard=58,
    ),
    Device(
        name="Mailbox sensor",
        room=None,
        main="opening",
        measures={"battery": 70},
        via="Shed plug",
        heard=33,
    ),
]

HUE_BRIDGE = "Hue Bridge"

# The Hue Bridge and the lamps on its own Zigbee network. The bridge says of
# each only whether it reaches it: the bedside lamp does not.
HUE = [
    Device(name=HUE_BRIDGE, room="living_room"),
    Device(name="Sofa lamp", room="living_room", main="light", via=HUE_BRIDGE),
    Device(name="Light strip", room="living_room", main="light", via=HUE_BRIDGE),
    Device(name="Kitchen pendant", room="kitchen", main="light", via=HUE_BRIDGE),
    Device(name="Counter light", room="kitchen", main="light", via=HUE_BRIDGE),
    Device(
        name="Bedside lamp",
        room="bedroom",
        main="light",
        reachable=False,
        via=HUE_BRIDGE,
    ),
    Device(name="Wardrobe light", room="bedroom", main="light", via=HUE_BRIDGE),
    Device(name="Office spot", room="office", main="light", via=HUE_BRIDGE),
    Device(name="Hallway spot", room="hallway", main="light", via=HUE_BRIDGE),
    # Paired, and never given a room.
    Device(name="Hue color lamp 1", room=None, main="light", via=HUE_BRIDGE),
    Device(name="Hue color lamp 2", room=None, main="light", via=HUE_BRIDGE),
]

ZWAVE_STICK = "Z-Wave stick"

# The Z-Wave network, the stick first, each after the node it routes home
# through, with how well the stick or that node heard its last answer. The
# shed door sensor is dead: its last message was tried through both plugs,
# and broke between them.
ZWAVE = [
    Device(name=ZWAVE_STICK, room="meter_cupboard", router=True),
    Device(
        name="Basement plug",
        room="basement",
        main="switch",
        via=ZWAVE_STICK,
        heard=-58,
        router=True,
    ),
    Device(
        name="Garden plug",
        room="garden",
        main="switch",
        via="Basement plug",
        heard=-74,
        router=True,
    ),
    Device(
        name="Shed door sensor",
        room="garden",
        main="door",
        measures={"battery": 35},
        reachable=False,
        via="Garden plug",
    ),
]

GATEWAY = "Gateway"
CORE_SWITCH = "Core switch"
HALLWAY_ACCESS_POINT = "Hallway access point"
OFFICE_ACCESS_POINT = "Office access point"

# The UniFi devices, each after the one it hangs on, by cable. The gateway
# hangs on nothing UniFi knows.
UNIFI = [
    Device(name=GATEWAY, room="meter_cupboard"),
    Device(name=CORE_SWITCH, room="meter_cupboard", via=GATEWAY, port=2),
    Device(name=HALLWAY_ACCESS_POINT, room="hallway", via=CORE_SWITCH, port=1),
    Device(name=OFFICE_ACCESS_POINT, room="office", via=CORE_SWITCH, port=3),
]

# The clients UniFi sees: on an access point, or plugged in the core switch.
CLIENTS = [
    Device(
        name="P1 meter",
        room="meter_cupboard",
        measures={"power": 1860, "energy": 9431.2},
        via=HALLWAY_ACCESS_POINT,
        heard=-61,
    ),
    Device(
        name="Inverter",
        room="meter_cupboard",
        measures={"power": 1520, "energy": 6120.4},
        via=CORE_SWITCH,
        port=5,
    ),
    Device(
        name="Television", room="living_room", main="switch", via=CORE_SWITCH, port=6
    ),
    Device(name="Laptop dock", room="office", via=CORE_SWITCH, port=7),
    # The same Hue Bridge the `hue` stand-in holds: one device, by its MAC.
    Device(name=HUE_BRIDGE, room="living_room", via=CORE_SWITCH, port=4),
    Device(
        name="Robot vacuum",
        room="kitchen",
        main="switch",
        via=HALLWAY_ACCESS_POINT,
        heard=-71,
    ),
    Device(
        name="Doorbell",
        room="hallway",
        main="occupancy",
        via=HALLWAY_ACCESS_POINT,
        heard=-58,
    ),
    Device(
        name="Bedroom speaker",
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

    def mac(self, name: str) -> str:
        """Return the MAC address UniFi knows a device or client by.

        The Hue Bridge is a client too: the `hue` stand-in gives it the same
        one, so it is one device, seen by both.
        """
        every = [*self.unifi, *self.clients]
        index = next(index for index, device in enumerate(every) if device.name == name)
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

    def __init__(self, device: Device, info: DeviceInfo, kind: str) -> None:
        """Belong to the device, reachable when it is."""
        self._attr_unique_id = f"{slugify(device.name)}_{kind}"
        self._attr_device_info = info
        self._attr_available = device.reachable


class _Light(_Part, LightEntity):
    """A lamp that is on, and switches."""

    _attr_name = None
    _attr_color_mode = ColorMode.ONOFF
    _attr_supported_color_modes = {ColorMode.ONOFF}
    _attr_is_on = True

    async def async_turn_on(self, **_kwargs: Any) -> None:
        """Switch it on."""
        self._attr_is_on = True
        self.async_write_ha_state()

    async def async_turn_off(self, **_kwargs: Any) -> None:
        """Switch it off."""
        self._attr_is_on = False
        self.async_write_ha_state()


class _Switch(_Part, SwitchEntity):
    """A plug that is on, and switches."""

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

    _attr_name = None
    _attr_is_on = False

    def __init__(self, device: Device, info: DeviceInfo, device_class: str) -> None:
        """Be the kind of sensor the device is."""
        super().__init__(device, info, device_class)
        self._attr_device_class = device_class


class _Sensor(_Part, SensorEntity):
    """A number the device measures, named after what it measures."""

    def __init__(
        self, device: Device, info: DeviceInfo, kind: str, value: float | None
    ) -> None:
        """Measure one thing, and keep that number."""
        super().__init__(device, info, kind)
        device_class, unit, state_class = _SENSORS[kind]
        self._attr_device_class = device_class
        self._attr_native_unit_of_measurement = unit
        self._attr_state_class = state_class
        self._attr_native_value = value
