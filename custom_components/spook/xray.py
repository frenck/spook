"""Spook - Your homie. X-ray: the home as a model of floors, areas and devices.

Read from Home Assistant's registries only, and only their public parts. It
answers where a device is, what it connects through, what it is part of, and
which devices are one physical thing. What a device is doing right now is
not in it: states change all day long, so they are read when asked.

Built the first time somebody asks, never when Spook sets up. A change to a
registry marks it out of date and it is built again at the next ask, not
straight away: nobody may be looking. Changes that leave everything in the
model alone, like a new firmware version on a device, are not even heard.

Whoever follows the model gets a tick a moment after it changed, saying what
changed, so a page asks again for what it shows. A device becoming reachable
or not ticks too, and so does a battery changing, or the level Spook calls a
battery low at: the model stays, what a page shows of it does not.

Devices that are one physical thing are joined here. Since Home Assistant
2026.8 a device belongs to one integration, so a plug that a router also
sees is two devices. They share a connection, like a MAC address, and a
device split from one that used to belong to several integrations keeps the
ID of the old one as `composite_device_id`.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field, replace
from typing import TYPE_CHECKING, Any, Final, override

from homeassistant.components.sensor import SensorDeviceClass
from homeassistant.const import EVENT_STATE_CHANGED, STATE_UNAVAILABLE
from homeassistant.core import Event, EventStateChangedData, HomeAssistant, callback
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
    floor_registry as fr,
)
from homeassistant.helpers.debounce import Debouncer
from homeassistant.helpers.dispatcher import (
    async_dispatcher_connect,
    async_dispatcher_send,
)
from homeassistant.loader import Integration, async_get_integrations
from homeassistant.util.hass_dict import HassKey

from .const import LOGGER
from .core_compat import async_get_child_devices, async_get_device_entries
from .happiness.sources.batteries import async_battery_devices, async_battery_is_low
from .llm_tools import async_on_put_away
from .settings import SIGNAL_SETTINGS_CHANGED, async_get_settings
from .word_search import KeptIndex

if TYPE_CHECKING:
    from collections.abc import Iterable, Mapping

    from homeassistant.core import CALLBACK_TYPE

    from .happiness.sources.batteries import BatteryDevice

DATA_XRAY: HassKey[Xray] = HassKey("spook_xray")

# Sent with what changed, a moment after the model changed.
SIGNAL_XRAY_CHANGED: Final = "spook_xray_changed"

# How long a tick waits for more changes. A reload of an integration changes
# a hundred entities at once, and that is one tick.
_TICK_COOLDOWN: Final = 1.0

# What in a registry entry the model reads. A change to anything else, like
# a firmware version, leaves the model alone.
_DEVICE_FIELDS: Final = frozenset(
    {
        "area_id",
        "composite_device_id",
        "config_entry_id",
        "connections",
        "disabled_by",
        "entry_type",
        "manufacturer",
        "model",
        "name",
        "name_by_user",
        "parent_device_id",
        "via_device_id",
    }
)
# What makes a device the same thing as another.
_TWIN_FIELDS: Final = frozenset({"composite_device_id", "connections"})
_ENTITY_FIELDS: Final = frozenset(
    {
        "area_id",
        "device_class",
        "device_id",
        "disabled_by",
        "entity_category",
        "hidden_by",
        "original_device_class",
        # A battery of a phone charges itself, known by its integration.
        "platform",
        # A battery in another unit than percent says no level.
        "unit_of_measurement",
    }
)

# What a device is, by its main entities: the first domain here it has. What
# a device does comes before what it measures, so a lamp with one light and
# five sensors is a light. A domain not named here comes after all of them,
# by name.
_DOMAIN_PREFERENCE: Final = (
    "light",
    "climate",
    "water_heater",
    "cover",
    "valve",
    "lock",
    "media_player",
    "vacuum",
    "lawn_mower",
    "fan",
    "humidifier",
    "camera",
    "alarm_control_panel",
    "siren",
    "switch",
    "remote",
    "binary_sensor",
    "sensor",
)
_DOMAIN_RANK: Final = {domain: rank for rank, domain in enumerate(_DOMAIN_PREFERENCE)}

# What a tick says changed.
CHANGED_FLOORS: Final = "floors"
CHANGED_AREAS: Final = "areas"
CHANGED_DEVICES: Final = "devices"
CHANGED_ENTITIES: Final = "entities"
# A device became reachable or not, or how its battery is doing changed.
CHANGED_STATES: Final = "states"

# What a device is, in X-ray.
KIND_DEVICE: Final = "device"
KIND_HUB: Final = "hub"
KIND_SERVICE: Final = "service"

# What a device is doing, summed up from its entities.
STATE_OK: Final = "ok"
STATE_DISABLED: Final = "disabled"
STATE_DEVICE_UNAVAILABLE: Final = "unavailable"

# How a device links to another.
LINK_THROUGH: Final = "through"
LINK_PART_OF: Final = "part_of"
LINK_SAME_THING: Final = "same_thing"


@dataclass(frozen=True, slots=True)
class ModelFloor:
    """A floor of the home."""

    id: str
    name: str
    level: int | None
    icon: str | None


@dataclass(frozen=True, slots=True)
class ModelArea:
    """An area of the home, on a floor or not."""

    id: str
    name: str
    floor_id: str | None
    icon: str | None


@dataclass(frozen=True, slots=True)
class ModelEntity:
    """An entity, as far as the model needs it."""

    entity_id: str
    device_id: str | None
    #: Its own area, or else its device's.
    area_id: str | None
    disabled: bool
    #: What it is about: not hidden, not a setting or a diagnostic.
    main: bool
    battery: bool


@dataclass(frozen=True, slots=True)
class ModelDevice:  # pylint: disable=too-many-instance-attributes
    """A device, or a child device, the way X-ray shows it."""

    id: str
    name: str
    #: Its own area, or else that of the device it is part of, or of a
    #: device that is the same thing.
    area_id: str | None
    integration: str | None
    #: The name of the integration, the way Home Assistant shows it.
    integration_name: str | None
    manufacturer: str | None
    model: str | None
    #: The device it connects through, like a Zigbee coordinator.
    hub_id: str | None
    #: The device it is a part of, for a child device.
    part_of: str | None
    service: bool
    disabled: bool
    #: In the area of a device that is the same thing, while Home Assistant
    #: has it in no area.
    area_inherited: bool = False
    #: The other devices that are the same physical thing.
    same_as: tuple[str, ...] = ()
    #: The device that stands for the physical thing, when it is not this
    #: one: None on that device, and on a device without twins.
    twin_of: str | None = None
    #: What the device is, by its main entities, like a light.
    domain: str | None = None
    #: The devices that connect through this one.
    behind: tuple[str, ...] = ()
    entity_ids: tuple[str, ...] = ()

    @property
    def kind(self) -> str:
        """Return what the device is: a hub, a service, or a device."""
        if self.behind:
            return KIND_HUB
        if self.service:
            return KIND_SERVICE
        return KIND_DEVICE


@dataclass(frozen=True, slots=True)
class Model:  # pylint: disable=too-many-instance-attributes
    """The home, read from the registries at one moment."""

    floors: dict[str, ModelFloor]
    areas: dict[str, ModelArea]
    devices: dict[str, ModelDevice]
    entities: dict[str, ModelEntity]
    #: The devices in each area, by name. None is the group without a room.
    devices_in: dict[str | None, tuple[str, ...]]
    #: The entities in an area while their device is not, or that have none.
    loose_in: dict[str, tuple[str, ...]] = field(default_factory=dict)
    #: The battery entities of each device with a battery that does not
    #: charge itself, the way Spook's happiness reads them.
    batteries: dict[str, BatteryDevice] = field(default_factory=dict)
    #: The entities of all of those, to hear a battery change by.
    battery_entities: frozenset[str] = frozenset()


def _device_name(device: dr.DeviceEntry | dr.ChildDeviceEntry) -> str:
    """Return the name a device shows with."""
    return device.name_by_user or device.name or device.id


def _same_things(devices: Iterable[dr.DeviceEntry]) -> dict[str, tuple[str, ...]]:
    """Return, per device, the other devices that are the same physical thing.

    Two devices sharing a connection, like a MAC address, are one thing, and
    so are devices split from the same old device. The join goes on from
    there: a shares a MAC with b and b one with c, so a, b and c are one.
    """
    parent: dict[str, str] = {}

    def root(device_id: str) -> str:
        while parent[device_id] != device_id:
            parent[device_id] = parent[parent[device_id]]
            device_id = parent[device_id]
        return device_id

    first_with: dict[tuple[str, ...], str] = {}
    for device in devices:
        parent.setdefault(device.id, device.id)
        keys = [("connection", kind, value) for kind, value in device.connections]
        if device.composite_device_id is not None:
            keys.append(("composite", device.composite_device_id))
        for key in keys:
            if (other := first_with.setdefault(key, device.id)) != device.id:
                parent[root(device.id)] = root(other)

    groups: dict[str, list[str]] = defaultdict(list)
    for device_id in parent:
        groups[root(device_id)].append(device_id)

    return {
        device_id: tuple(sorted(other for other in group if other != device_id))
        for group in groups.values()
        if len(group) > 1
        for device_id in group
    }


def _is_battery(entry: er.RegistryEntry) -> bool:
    """Return whether an entity says how full a battery is."""
    return (
        entry.domain == "sensor"
        and (entry.device_class or entry.original_device_class)
        == SensorDeviceClass.BATTERY
    )


def _areas_of(
    devices: Iterable[dr.DeviceEntry],
    same_things: Mapping[str, tuple[str, ...]],
    areas: Mapping[str, ModelArea],
) -> dict[str, str | None]:
    """Return the area of each device: its own, or else that of its twins.

    The router's client of a plug in the kitchen is in the kitchen: it is
    the same thing. Without this, every such client waits for a room. Only
    when its twins agree on one, though: a guess is worse than asking.
    """
    own_area = {
        device.id: device.area_id for device in devices if device.area_id in areas
    }

    area_of: dict[str, str | None] = {}
    for device in devices:
        if device.id in own_area:
            area_of[device.id] = own_area[device.id]
            continue

        twin_areas = {
            own_area[twin]
            for twin in same_things.get(device.id, ())
            if twin in own_area
        }
        area_of[device.id] = twin_areas.pop() if len(twin_areas) == 1 else None

    return area_of


def _main_domain(domains: Iterable[str]) -> str | None:
    """Return what a device is, out of the domains of its main entities."""
    return min(
        domains,
        key=lambda domain: (_DOMAIN_RANK.get(domain, len(_DOMAIN_RANK)), domain),
        default=None,
    )


def _twin_leaders(
    devices: Mapping[str, ModelDevice], main_entities: Mapping[str, int]
) -> dict[str, str]:
    """Return, per device that is a twin, the twin that stands for the thing.

    The one with an area of its own leads, then the one with the most enabled
    main entities, then the lowest ID. The same answer every time, whatever
    order the registry has them in.
    """

    def rank(device_id: str) -> tuple[bool, int, str]:
        device = devices[device_id]
        has_own_area = device.area_id is not None and not device.area_inherited
        return (not has_own_area, -main_entities.get(device_id, 0), device_id)

    leaders: dict[str, str] = {}
    for device in devices.values():
        if device.same_as and device.id not in leaders:
            group = (device.id, *device.same_as)
            leader = min(group, key=rank)
            leaders.update(dict.fromkeys(group, leader))
    return leaders


@callback
def _async_read_devices(  # pylint: disable=too-many-locals
    hass: HomeAssistant,
    areas: Mapping[str, ModelArea],
    integration_names: Mapping[str, str],
) -> dict[str, ModelDevice]:
    """Read the devices and the child devices, without their entities yet."""
    device_registry = dr.async_get(hass)
    main_devices = async_get_device_entries(device_registry)
    child_devices: list[dr.ChildDeviceEntry] = async_get_child_devices(device_registry)
    known = {device.id for device in main_devices} | {
        device.id for device in child_devices
    }
    same_things = _same_things(main_devices)

    behind: dict[str, list[str]] = defaultdict(list)
    for device in main_devices:
        if device.via_device_id in known:
            behind[device.via_device_id].append(device.id)

    integrations = {
        entry.entry_id: entry.domain for entry in hass.config_entries.async_entries()
    }
    area_of_main = _areas_of(main_devices, same_things, areas)

    devices: dict[str, ModelDevice] = {}
    for device in main_devices:
        area_id = area_of_main.get(device.id)
        integration = integrations.get(device.config_entry_id)
        devices[device.id] = ModelDevice(
            id=device.id,
            name=_device_name(device),
            area_id=area_id,
            integration=integration,
            integration_name=integration_names.get(integration or ""),
            manufacturer=device.manufacturer,
            model=device.model,
            hub_id=device.via_device_id if device.via_device_id in known else None,
            part_of=None,
            service=device.entry_type is dr.DeviceEntryType.SERVICE,
            disabled=device.disabled_by is not None,
            area_inherited=area_id is not None and device.area_id not in areas,
            same_as=same_things.get(device.id, ()),
            behind=tuple(behind.get(device.id, ())),
        )

    # A child device has no connections, hub, maker or model of its own:
    # those are its parent's. Asking it for them anyway gets a warning.
    for child in child_devices:
        inherited = False
        if child.area_id is None:
            # Without an area of its own, it is where its parent is. Home
            # Assistant says so too, unless the parent is in its twin's.
            area_id = area_of_main.get(child.parent_device_id)
            parent = devices.get(child.parent_device_id)
            inherited = parent is not None and parent.area_inherited
        else:
            area_id = child.area_id if child.area_id in areas else None

        integration = integrations.get(child.config_entry_id)
        devices[child.id] = ModelDevice(
            id=child.id,
            name=_device_name(child),
            area_id=area_id,
            integration=integration,
            integration_name=integration_names.get(integration or ""),
            manufacturer=None,
            model=None,
            hub_id=None,
            part_of=(
                child.parent_device_id if child.parent_device_id in known else None
            ),
            service=False,
            disabled=child.disabled_by is not None,
            area_inherited=inherited,
        )

    return devices


async def async_integration_names(hass: HomeAssistant) -> dict[str, str]:
    """Return the name of each integration with a config entry.

    Home Assistant keeps an integration once it looked it up, and it looked
    up every one with a config entry while setting them up. One it did not,
    it reads from disk, away from the event loop. One that is gone has no
    name.
    """
    domains = {entry.domain for entry in hass.config_entries.async_entries()}
    found = await async_get_integrations(hass, domains)
    return {
        domain: integration.name
        for domain, integration in found.items()
        if isinstance(integration, Integration)
    }


@callback
def async_read_model(  # pylint: disable=too-many-locals
    hass: HomeAssistant, integration_names: Mapping[str, str] | None = None
) -> Model:
    """Read the home from the registries, as it is right now.

    Each registry is walked once. Nothing here waits, so it all happens
    between two other things on the event loop, and nothing changes halfway.
    The names of the integrations are looked up before, as that may wait.
    """
    floors = {
        floor.floor_id: ModelFloor(
            id=floor.floor_id, name=floor.name, level=floor.level, icon=floor.icon
        )
        for floor in fr.async_get(hass).async_list_floors()
    }
    areas = {
        area.id: ModelArea(
            id=area.id, name=area.name, floor_id=area.floor_id, icon=area.icon
        )
        for area in ar.async_get(hass).async_list_areas()
    }
    devices = _async_read_devices(hass, areas, integration_names or {})

    entities: dict[str, ModelEntity] = {}
    of_device: dict[str, list[str]] = defaultdict(list)
    main_domains: dict[str, set[str]] = defaultdict(set)
    main_entities: dict[str, int] = defaultdict(int)
    loose: dict[str, list[str]] = defaultdict(list)
    for entry in er.async_get(hass).entities.values():
        device = devices.get(entry.device_id) if entry.device_id else None
        own_area = entry.area_id if entry.area_id in areas else None
        area_id = own_area or (device.area_id if device else None)
        entity = entities[entry.entity_id] = ModelEntity(
            entity_id=entry.entity_id,
            device_id=device.id if device else None,
            area_id=area_id,
            disabled=entry.disabled_by is not None,
            main=entry.entity_category is None and entry.hidden_by is None,
            battery=_is_battery(entry),
        )

        if device is not None:
            of_device[device.id].append(entry.entity_id)
            if entity.main and not entity.disabled:
                main_domains[device.id].add(entry.domain)
                main_entities[device.id] += 1
        if area_id is not None and (device is None or device.area_id != area_id):
            loose[area_id].append(entry.entity_id)

    # Only what has entities or twins has more to say than it did.
    leaders = _twin_leaders(devices, main_entities)
    for device_id in of_device.keys() | leaders.keys():
        devices[device_id] = replace(
            devices[device_id],
            entity_ids=tuple(sorted(of_device.get(device_id, ()))),
            domain=_main_domain(main_domains.get(device_id, ())),
            twin_of=leader if (leader := leaders.get(device_id)) != device_id else None,
        )

    in_area: dict[str | None, list[ModelDevice]] = defaultdict(list)
    for device in sorted(devices.values(), key=lambda device: device.name.casefold()):
        in_area[device.area_id].append(device)

    batteries = async_battery_devices(hass)
    return Model(
        floors=floors,
        areas=areas,
        devices=devices,
        entities=entities,
        devices_in={
            area_id: tuple(device.id for device in found)
            for area_id, found in in_area.items()
        },
        loose_in={area_id: tuple(sorted(ids)) for area_id, ids in loose.items()},
        batteries=batteries,
        battery_entities=frozenset(
            entity_id
            for battery in batteries.values()
            for entity_id in (*battery.low_sensors, *battery.level_sensors)
        ),
    )


@callback
def async_device_state(hass: HomeAssistant, model: Model, device: ModelDevice) -> str:
    """Return what a device is doing, summed up from its entities right now.

    Unavailable when none of its enabled entities has a state that says
    otherwise, which includes having no state at all, like when its
    integration did not load. A device with no enabled entities is fine:
    there is nothing to say it is not.
    """
    if device.disabled:
        return STATE_DISABLED

    enabled = [
        entity_id
        for entity_id in device.entity_ids
        if not model.entities[entity_id].disabled
    ]
    if not enabled:
        return STATE_OK

    for entity_id in enabled:
        state = hass.states.get(entity_id)
        if state is not None and state.state != STATE_UNAVAILABLE:
            return STATE_OK
    return STATE_DEVICE_UNAVAILABLE


@callback
def async_device_battery(
    hass: HomeAssistant, model: Model, device: ModelDevice
) -> int | None:
    """Return how full the emptiest battery of a device is, in percent, if it says."""
    levels: list[int] = []
    for entity_id in device.entity_ids:
        if not model.entities[entity_id].battery:
            continue
        if (state := hass.states.get(entity_id)) is None:
            continue
        try:
            levels.append(round(float(state.state)))
        except ValueError:
            continue
    return min(levels, default=None)


@callback
def async_device_battery_low(
    hass: HomeAssistant, model: Model, device: ModelDevice, low_at: int
) -> bool:
    """Return whether a device's battery is low right now, at Spook's level.

    Read the way Spook's happiness and its batteries card read it: one that
    charges itself, like a phone, is never low, and a device that says low
    on its own is. One that cannot say right now is not low.
    """
    if (battery := model.batteries.get(device.id)) is None:
        return False
    return async_battery_is_low(hass, battery, low_at) is True


@callback
def _async_device_row(
    hass: HomeAssistant, model: Model, device: ModelDevice, low_at: int
) -> dict[str, Any]:
    """Return a device the way the overview shows it."""
    return {
        "id": device.id,
        "name": device.name,
        "kind": device.kind,
        "domain": device.domain,
        "integration": device.integration,
        "integration_name": device.integration_name,
        "hub": device.hub_id,
        "part_of": device.part_of,
        "same_as": list(device.same_as),
        "twin_of": device.twin_of,
        "area_inherited": device.area_inherited,
        "state": async_device_state(hass, model, device),
        "battery": async_device_battery(hass, model, device),
        "battery_low": async_device_battery_low(hass, model, device, low_at),
    }


def _in_no_room(model: Model) -> tuple[list[str], list[str]]:
    """Return the devices without an area: the ones in a home, and services.

    A service, like a weather forecast, is nowhere, so it is no room to
    assign yet either.
    """
    no_room: list[str] = []
    services: list[str] = []
    for device_id in model.devices_in.get(None, ()):
        if model.devices[device_id].service:
            services.append(device_id)
        else:
            no_room.append(device_id)
    return no_room, services


@callback
def async_overview(hass: HomeAssistant, model: Model) -> dict[str, Any]:
    """Return the whole home: floors, areas, a row per device, and counts.

    Floors and areas come in the order the user put them in. The devices of
    an area come by name. The states are read now, the rest is the model.
    """
    no_room, services = _in_no_room(model)
    # Read when asked: a new level needs no new model.
    low_at = async_get_settings(hass).low_battery_level
    rows = {
        device.id: _async_device_row(hass, model, device, low_at)
        for device in model.devices.values()
    }
    return {
        "floors": [
            {
                "id": floor.id,
                "name": floor.name,
                "level": floor.level,
                "icon": floor.icon,
                "areas": [
                    area.id
                    for area in model.areas.values()
                    if area.floor_id == floor.id
                ],
            }
            for floor in model.floors.values()
        ],
        "areas": [
            {
                "id": area.id,
                "name": area.name,
                "floor": area.floor_id,
                "icon": area.icon,
                "devices": list(model.devices_in.get(area.id, ())),
            }
            for area in model.areas.values()
        ],
        "devices": list(rows.values()),
        "no_room": no_room,
        "services": services,
        "counts": {
            "floors": len(model.floors),
            "areas": len(model.areas),
            "devices": len(model.devices),
            # Twins are one physical thing, and count once.
            "things": sum(row["twin_of"] is None for row in rows.values()),
            "entities": len(model.entities),
            "hubs": sum(row["kind"] == KIND_HUB for row in rows.values()),
            "no_room": len(no_room),
            "services": len(services),
            "unavailable": sum(
                row["state"] == STATE_DEVICE_UNAVAILABLE for row in rows.values()
            ),
            "disabled": sum(row["state"] == STATE_DISABLED for row in rows.values()),
        },
    }


@callback
def _async_entity_row(hass: HomeAssistant, entity_id: str) -> dict[str, Any]:
    """Return an entity the way an area shows it, with its name as it is now."""
    state = hass.states.get(entity_id)
    return {
        "entity_id": entity_id,
        "name": state.name if state is not None else entity_id,
        "domain": entity_id.partition(".")[0],
    }


def _links_leaving(
    model: Model, area_id: str | None, device_ids: Iterable[str]
) -> list[dict[str, Any]]:
    """Return the links between the devices of an area and devices elsewhere.

    Each link goes from a device to the one it connects through, is part
    of, or is the same thing as. `outside` says which end is not in the
    area. A link inside the area is drawn by the area itself.
    """
    links: list[dict[str, Any]] = []

    def link(kind: str, from_id: str, to_id: str, outside: str) -> None:
        links.append(
            {
                "kind": kind,
                "from": from_id,
                "to": to_id,
                "outside": outside,
                "outside_area": model.devices[outside].area_id,
            }
        )

    for device_id in device_ids:
        device = model.devices[device_id]
        hub = model.devices.get(device.hub_id) if device.hub_id else None
        if hub is not None and hub.area_id != area_id:
            link(LINK_THROUGH, device.id, hub.id, hub.id)
        for behind_id in device.behind:
            if model.devices[behind_id].area_id != area_id:
                link(LINK_THROUGH, behind_id, device.id, behind_id)
        parent = model.devices.get(device.part_of) if device.part_of else None
        if parent is not None and parent.area_id != area_id:
            link(LINK_PART_OF, device.id, parent.id, parent.id)
        for same_id in device.same_as:
            if model.devices[same_id].area_id != area_id:
                link(LINK_SAME_THING, device.id, same_id, same_id)

    return links


@callback
def async_area(
    hass: HomeAssistant, model: Model, area_id: str | None
) -> dict[str, Any] | None:
    """Return one area: its devices with their main entities, and links out.

    None for the area is the devices in no room yet. Returns None for an area
    that does not exist.
    """
    if area_id is None:
        area = None
        device_ids, _ = _in_no_room(model)
    elif (found := model.areas.get(area_id)) is not None:
        area = {
            "id": found.id,
            "name": found.name,
            "floor": found.floor_id,
            "icon": found.icon,
        }
        device_ids = list(model.devices_in.get(area_id, ()))
    else:
        return None

    low_at = async_get_settings(hass).low_battery_level
    devices = []
    for device_id in device_ids:
        device = model.devices[device_id]
        devices.append(
            {
                **_async_device_row(hass, model, device, low_at),
                "manufacturer": device.manufacturer,
                "model": device.model,
                # One placed in another area is shown there, on its own.
                "entities": [
                    _async_entity_row(hass, entity_id)
                    for entity_id in device.entity_ids
                    if (entity := model.entities[entity_id]).main
                    and not entity.disabled
                    and entity.area_id == device.area_id
                ],
            }
        )

    links = _links_leaving(model, area_id, device_ids)
    others = sorted({link["outside"] for link in links})
    loose = model.loose_in.get(area_id, ()) if area_id is not None else ()
    return {
        "area": area,
        "devices": devices,
        # Entities in the area while their device is elsewhere, or without
        # a device at all, like a helper.
        "entities": [
            _async_entity_row(hass, entity_id)
            for entity_id in loose
            if not model.entities[entity_id].disabled
        ],
        "links": links,
        # Enough of each device at the other end to name it.
        "others": {
            other: {
                "name": model.devices[other].name,
                "area": model.devices[other].area_id,
            }
            for other in others
        },
    }


def _areas_drawn(model: Model | None, device_id: str | None) -> set[str | None]:
    """Return the areas a device and its twins were drawn in, by the model.

    A change to one twin can move another: one without a room of its own is
    in the room of its twins, and another twin may take the lead. And a
    change to an entity changes the row of its device, wherever the entity
    itself is.
    """
    if model is None or device_id is None:
        return set()
    if (device := model.devices.get(device_id)) is None:
        return set()
    return {device.area_id} | {
        model.devices[twin].area_id for twin in device.same_as if twin in model.devices
    }


@callback
def _async_device_areas(
    hass: HomeAssistant, model: Model | None, data: Mapping[str, Any]
) -> set[str | None]:
    """Return the areas a change to a device touched: where it was, and is.

    Where it was comes from the change itself, and from the model for what
    the change does not say, like where the parts of a moved device were.
    """
    device_id = data["device_id"]
    areas: set[str | None] = set()
    before = model.devices.get(device_id) if model is not None else None
    if before is not None:
        areas.add(before.area_id)

    if data["action"] == "remove":
        areas.add(data["device"].get("area_id"))
    elif data["action"] == "update" and "area_id" in data["changes"]:
        areas.add(data["changes"]["area_id"])

    registry = dr.async_get(hass)
    if (now := registry.async_get(device_id)) is not None:
        areas.add(dr.async_get_effective_area_id(hass, now))

    areas.update(_areas_drawn(model, device_id))

    # A device that came, went, or got another connection may have joined
    # a twin it was not one with yet.
    joining = data["action"] != "update" or not _TWIN_FIELDS.isdisjoint(data["changes"])
    if joining and isinstance(now, dr.DeviceEntry):
        twins = registry.async_get_devices(connections=now.connections)
        if now.composite_device_id is not None:
            twins += registry.async_get_devices_for_composite_device_id(
                now.composite_device_id
            )
        areas.update(twin.area_id for twin in twins)

    return areas


@callback
def _async_area_of_entity(
    hass: HomeAssistant, area_id: str | None, device_id: str | None
) -> str | None:
    """Return the area of an entity: its own, or else its device's."""
    if area_id is not None or device_id is None:
        return area_id
    if (device := dr.async_get(hass).async_get(device_id)) is None:
        return None
    return dr.async_get_effective_area_id(hass, device)


@callback
def _async_entity_areas(
    hass: HomeAssistant, model: Model | None, data: Mapping[str, Any]
) -> set[str | None]:
    """Return the areas a change to an entity touched: where it was, and is.

    Where its device and the twins of it are drawn too: the row of the
    device says what it is and how its battery is doing, and an entity more
    or less can give the lead to another twin.
    """
    areas: set[str | None] = set()
    if model is not None:
        for entity_id in (data.get("old_entity_id"), data["entity_id"]):
            if (before := model.entities.get(entity_id or "")) is not None:
                areas.add(before.area_id)
                areas.update(_areas_drawn(model, before.device_id))

    if (now := er.async_get(hass).async_get(data["entity_id"])) is None:
        return areas

    areas.add(_async_area_of_entity(hass, now.area_id, now.device_id))
    areas.update(_areas_drawn(model, now.device_id))
    if data["action"] == "update":
        changes = data["changes"]
        areas.add(
            _async_area_of_entity(
                hass,
                changes.get("area_id", now.area_id),
                changes.get("device_id", now.device_id),
            )
        )
    return areas


@callback
def _device_event_matters(event_data: Mapping[str, Any]) -> bool:
    """Return whether a change to a device changes the model."""
    if event_data["action"] != "update":
        return True
    return not _DEVICE_FIELDS.isdisjoint(event_data["changes"])


@callback
def _entity_event_matters(event_data: Mapping[str, Any]) -> bool:
    """Return whether a change to an entity changes the model."""
    if event_data["action"] != "update" or "old_entity_id" in event_data:
        return True
    return not _ENTITY_FIELDS.isdisjoint(event_data["changes"])


class Xray(KeptIndex[Model]):
    """The model of the home, read when first asked, and kept until it changes."""

    def __init__(self, hass: HomeAssistant) -> None:
        """Get ready, without reading anything yet."""
        super().__init__(hass, DATA_XRAY)
        self._changed: set[str] = set()
        self._changed_areas: set[str | None] = set()
        # The level a battery is low at, to tick only when it changes.
        self._low_at: int | None = None
        self._tick = Debouncer(
            hass,
            LOGGER,
            cooldown=_TICK_COOLDOWN,
            immediate=False,
            function=self._async_tick,
        )

    @override
    @callback
    def _async_follow(self) -> list[CALLBACK_TYPE]:
        """Follow what matters to the model, and to the states it shows.

        The registries, for the model. The states and Spook's battery level,
        for a device becoming reachable or not and a battery running low.
        """
        bus = self.hass.bus
        self._low_at = async_get_settings(self.hass).low_battery_level
        return [
            bus.async_listen(EVENT_STATE_CHANGED, self._async_state_changed),
            async_dispatcher_connect(
                self.hass, SIGNAL_SETTINGS_CHANGED, self._async_settings_changed
            ),
            bus.async_listen(
                fr.EVENT_FLOOR_REGISTRY_UPDATED, self._async_floor_changed
            ),
            bus.async_listen(ar.EVENT_AREA_REGISTRY_UPDATED, self._async_area_changed),
            bus.async_listen(
                dr.EVENT_DEVICE_REGISTRY_UPDATED,
                self._async_device_changed,
                event_filter=_device_event_matters,
            ),
            bus.async_listen(
                er.EVENT_ENTITY_REGISTRY_UPDATED,
                self._async_entity_changed,
                event_filter=_entity_event_matters,
            ),
        ]

    @override
    async def _async_build_index(self) -> Model:
        """Read the home now."""
        names = await async_integration_names(self.hass)
        return async_read_model(self.hass, names)

    @override
    @callback
    def async_stop(self) -> None:
        """Stop following, and tick no more."""
        self._tick.async_shutdown()
        super().async_stop()

    @override
    @callback
    def async_changed(self, *_: Any) -> None:
        """Mark the model out of date, to be read again at the next ask.

        Not read again in the background like a search index: the model is
        cheap to read, and a tick tells whoever looks to ask again.
        """
        self._stale = True

    @callback
    def _async_note(self, what: str, areas: Iterable[str | None] = ()) -> None:
        """Mark the model out of date, and tick about it in a moment."""
        self.async_changed()
        self._async_tick_about(what, areas)

    @callback
    def _async_tick_about(self, what: str, areas: Iterable[str | None]) -> None:
        """Tick about a change in a moment, with the model as it is."""
        self._changed.add(what)
        self._changed_areas.update(areas)
        self._tick.async_schedule_call()

    @callback
    def _async_state_changed(self, event: Event[EventStateChangedData]) -> None:
        """Note a device that became reachable or not, or a battery of one.

        The model stays as it is: the states are read at every ask. Only the
        tick goes, for where the device is drawn.
        """
        if (model := self._index) is None:
            return

        entity_id = event.data["entity_id"]
        entity = model.entities.get(entity_id)
        if entity is None or entity.device_id is None:
            return

        old, new = event.data["old_state"], event.data["new_state"]
        reachable_before = old is not None and old.state != STATE_UNAVAILABLE
        reachable_now = new is not None and new.state != STATE_UNAVAILABLE
        battery_changed = entity_id in model.battery_entities and (
            old is None or new is None or old.state != new.state
        )
        if reachable_before == reachable_now and not battery_changed:
            return

        self._async_tick_about(CHANGED_STATES, _areas_drawn(model, entity.device_id))

    @callback
    def _async_settings_changed(self) -> None:
        """Tick for every area once the level a battery is low at changed."""
        low_at = async_get_settings(self.hass).low_battery_level
        if low_at == self._low_at:
            return

        self._low_at = low_at
        if (model := self._index) is not None:
            self._async_tick_about(CHANGED_STATES, model.devices_in)

    @callback
    def _async_floor_changed(self, _: Event[Any]) -> None:
        """Note a floor that came, went or changed."""
        self._async_note(CHANGED_FLOORS)

    @callback
    def _async_area_changed(self, event: Event[Any]) -> None:
        """Note an area that came, went or changed."""
        self._async_note(CHANGED_AREAS, [event.data.get("area_id")])

    @callback
    def _async_device_changed(self, event: Event[Any]) -> None:
        """Note a device that came, went or moved, and the areas it touched."""
        self._async_note(
            CHANGED_DEVICES, _async_device_areas(self.hass, self._index, event.data)
        )

    @callback
    def _async_entity_changed(self, event: Event[Any]) -> None:
        """Note an entity that came, went or moved, and the areas it touched."""
        self._async_note(
            CHANGED_ENTITIES, _async_entity_areas(self.hass, self._index, event.data)
        )

    @callback
    def _async_tick(self) -> None:
        """Say what changed since the last tick."""
        changed, self._changed = self._changed, set()
        areas, self._changed_areas = self._changed_areas, set()
        async_dispatcher_send(self.hass, SIGNAL_XRAY_CHANGED, sorted(changed), areas)


@callback
def async_get_xray(hass: HomeAssistant) -> Xray:
    """Return the model of the home, following the registries from the first ask.

    Stopped with Spook's tools, which go when Spook unloads, like the search
    of the home.
    """
    if (xray := hass.data.get(DATA_XRAY)) is None:
        xray = hass.data[DATA_XRAY] = Xray(hass)
        xray.async_start()
        async_on_put_away(hass, xray.async_stop)
    return xray
