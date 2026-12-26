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

from collections import Counter, defaultdict, deque
from dataclasses import dataclass, field, replace
from typing import TYPE_CHECKING, Any, Final, override
from urllib.parse import urlencode

from homeassistant.const import EVENT_STATE_CHANGED, STATE_UNAVAILABLE
from homeassistant.core import Event, EventStateChangedData, HomeAssistant, callback
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
    floor_registry as fr,
    issue_registry as ir,
)
from homeassistant.helpers.debounce import Debouncer
from homeassistant.helpers.dispatcher import (
    async_dispatcher_connect,
    async_dispatcher_send,
)
from homeassistant.loader import Integration, async_get_integrations
from homeassistant.util.hass_dict import HassKey

from ..base.core_compat import async_get_child_devices, async_get_device_entries
from ..base.settings import (
    SIGNAL_OUTSIDE_CHANGED,
    SIGNAL_SETTINGS_CHANGED,
    OutsideKind,
    async_get_settings,
)
from ..const import LOGGER
from ..energy_dashboard.home_batteries import (
    SIGNAL_HOME_BATTERIES_CHANGED,
    async_home_battery_devices,
)
from ..happiness.sources.batteries import (
    async_battery_is_low,
    async_every_battery_device,
    async_judged_battery_devices,
)
from ..house.outside import async_outside
from ..issues.exclusions import SIGNAL_EXCLUDED_CHANGED, UnreachableKeptOut
from ..llm_tools.base import async_on_put_away
from ..search.word_search import KeptIndex
from .links import SIGNAL_XRAY_LINKS_CHANGED
from .links.link import same_connection
from .links.zigbee2mqtt_routes import SIGNAL_XRAY_ZIGBEE2MQTT_ROUTES_CHANGED
from .parts import async_whole_of, is_part_of
from .unreachable import SIGNAL_XRAY_UNREACHABLE_NOTED, async_unreachable_since

if TYPE_CHECKING:
    from collections.abc import Iterable, Mapping

    from homeassistant.core import CALLBACK_TYPE

    from ..happiness.sources.batteries import BatteryDevice
    from ..issues.exclusions import ExcludedKind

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
# What decides the device another device hangs off: its hub, or the device
# it is part of.
_CHAIN_FIELDS: Final = frozenset({"via_device_id", "parent_device_id"})
_ENTITY_FIELDS: Final = frozenset(
    {
        "area_id",
        "device_class",
        "device_id",
        "disabled_by",
        "entity_category",
        "hidden_by",
        # The icon somebody gave it, which a device takes from its main
        # entities.
        "icon",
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
# What uses a device may have changed: an automation, script, scene, group,
# helper or dashboard changed, or what an area, floor or label reaches.
CHANGED_USAGES: Final = "usages"

# A real link of a device, its route or one it only hears, came, went, or
# got another strength in words. Not in the model: the networks know, see
# `xray/links/`.
CHANGED_LINKS: Final = "links"

# A request for Zigbee2MQTT's routes started or ended. Not in the model:
# see `xray/links/zigbee2mqtt_routes.py`. The routes it brings tick as
# links.
CHANGED_ZIGBEE2MQTT_ROUTES: Final = "zigbee2mqtt_routes"

# What measures power and energy, or how the energy settings count it,
# changed. Not in the model either: see `xray/energy.py`.
CHANGED_ENERGY: Final = "energy"

# A repair came, went, was ignored or changed. Where it sits is read when
# asked, see `xray/problems.py`.
CHANGED_PROBLEMS: Final = "problems"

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
    #: Its place in Home Assistant's own order, the one a list keeps.
    position: int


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
    #: Says how full a battery of its device is.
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
    #: The device it is a part of: for a child device, or a device registered
    #: behind one that is the same product, see `xray/parts.py`.
    part_of: str | None
    service: bool
    disabled: bool
    #: In the area of a device that is the same thing, while Home Assistant
    #: has it in no area.
    area_inherited: bool = False
    #: Its area is that of the device it is a part of, which has one.
    area_from_whole: bool = False
    #: The other devices that are the same physical thing.
    same_as: tuple[str, ...] = ()
    #: The device that stands for the physical thing, when it is not this
    #: one: None on that device, and on a device without twins.
    twin_of: str | None = None
    #: What the device is, by its main entities, like a light.
    domain: str | None = None
    #: For a sensor, what it senses, like motion: the device class most of
    #: its main entities of that domain have.
    device_class: str | None = None
    #: The icon somebody gave its main entities of that domain in Home
    #: Assistant, when they all have the same one.
    icon: str | None = None
    #: The devices that connect through this one.
    behind: tuple[str, ...] = ()
    #: The child devices that are a part of this one.
    parts: tuple[str, ...] = ()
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

    #: Top down, see `_async_read_floors`.
    floors: dict[str, ModelFloor]
    areas: dict[str, ModelArea]
    devices: dict[str, ModelDevice]
    entities: dict[str, ModelEntity]
    #: The devices in each area, by name. None is the group without a room.
    devices_in: dict[str | None, tuple[str, ...]]
    #: The entities in an area while their device is not, or that have none.
    loose_in: dict[str, tuple[str, ...]] = field(default_factory=dict)
    #: The battery entities of each device with a battery that does not
    #: charge itself and is no home battery, the way Spook's happiness reads
    #: them.
    batteries: dict[str, BatteryDevice] = field(default_factory=dict)
    #: The entities of all of those, and the levels of the home batteries, to
    #: hear a battery change by.
    battery_entities: frozenset[str] = frozenset()


def _device_name(device: dr.DeviceEntry | dr.ChildDeviceEntry) -> str:
    """Return the name a device shows with."""
    return device.name_by_user or device.name or device.id


def _twin_keys(device: dr.DeviceEntry) -> list[tuple[str, ...]]:
    """Return what makes a device the same thing as another that has it too.

    A connection, compared the way twins are, and the old device it was
    split from.
    """
    keys = [
        ("connection", *same_connection(kind, value))
        for kind, value in device.connections
    ]
    if device.composite_device_id is not None:
        keys.append(("composite", device.composite_device_id))
    return keys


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
        for key in _twin_keys(device):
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


def _areas_of(
    devices: Iterable[dr.DeviceEntry],
    same_things: Mapping[str, tuple[str, ...]],
    areas: Mapping[str, ModelArea],
    part_of: Mapping[str, str],
) -> tuple[dict[str, str | None], set[str]]:
    """Return the area of each device: its own, its twins', or its whole's.

    The router's client of a plug in the kitchen is in the kitchen: it is
    the same thing. Without this, every such client waits for a room. Only
    when its twins agree on one, though: a guess is worse than asking.

    A part is where the device it is in is, all the way up, unless it has a
    room of its own: an outlet of a strip is in the room of the strip, the
    way a child device is where its parent is.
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

    from_whole: set[str] = set()
    for device_id, area in area_of.items():
        if area is not None:
            continue

        seen = {device_id}
        whole = part_of.get(device_id)
        while whole is not None and whole not in seen:
            seen.add(whole)
            if (found := area_of.get(whole)) is not None:
                area_of[device_id] = found
                from_whole.add(device_id)
                break
            whole = part_of.get(whole)

    return area_of, from_whole


def _main_domain(domains: Iterable[str]) -> str | None:
    """Return what a device is, out of the domains of its main entities."""
    return min(
        domains,
        key=lambda domain: (_DOMAIN_RANK.get(domain, len(_DOMAIN_RANK)), domain),
        default=None,
    )


# The domains where a device class says what the thing is.
_SENSING_DOMAINS: Final = frozenset({"binary_sensor", "sensor"})


def _main_class(domain: str | None, classes: Mapping[str, list[str]]) -> str | None:
    """Return what a sensor senses: the class most of its main entities have.

    Of the domain the device is only, and the same answer whatever order
    the entities come in.
    """
    if domain not in _SENSING_DOMAINS:
        return None
    counted = Counter(classes.get(domain, ()))
    return min(counted, key=lambda name: (-counted[name], name), default=None)


def person_icon(icon: str | None) -> str | None:
    """Return the icon somebody gave a thing, None for none.

    Whether its set can draw it is for the panel to say. Only nothing, or
    only spaces, is no icon at all.
    """
    return icon if icon and icon.strip() else None


def _main_icon(domain: str | None, icons: Mapping[str, set[str]]) -> str | None:
    """Return the icon of a device: the one its main entities agree on.

    Only those of the domain the device is count. Main entities with two
    different icons are no answer: which one is meant is a guess.
    """
    found = icons.get(domain, set()) if domain is not None else set()
    return next(iter(found)) if len(found) == 1 else None


def _twin_leaders(
    devices: Mapping[str, ModelDevice], main_entities: Mapping[str, int]
) -> dict[str, str]:
    """Return, per device that is a twin, the twin that stands for the thing.

    The one with an area of its own leads, then the one with the most enabled
    main entities, then the integration, the ID only last. The same answer
    every time, whatever order the registry has them in. And the same in
    another home with the same devices: an ID is made at random when the
    device is, so a tie it breaks lands differently there. Never the name:
    renaming a device must not change which twin leads.
    """

    def rank(device_id: str) -> tuple[bool, int, str, str]:
        device = devices[device_id]
        has_own_area = (
            device.area_id is not None
            and not device.area_inherited
            and not device.area_from_whole
        )
        return (
            not has_own_area,
            -main_entities.get(device_id, 0),
            device.integration or "",
            device_id,
        )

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

    main_by_id = {device.id: device for device in main_devices}
    behind: dict[str, list[str]] = defaultdict(list)
    parts: dict[str, list[str]] = defaultdict(list)
    part_of: dict[str, str] = {}
    for device in main_devices:
        if device.via_device_id not in known:
            continue

        via = main_by_id.get(device.via_device_id)
        if via is not None and is_part_of(device, via):
            parts[via.id].append(device.id)
            part_of[device.id] = via.id
        else:
            behind[device.via_device_id].append(device.id)
    for child in child_devices:
        if child.parent_device_id in known:
            parts[child.parent_device_id].append(child.id)

    integrations = {
        entry.entry_id: entry.domain for entry in hass.config_entries.async_entries()
    }
    area_of_main, area_from_whole = _areas_of(main_devices, same_things, areas, part_of)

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
            # A part goes the way of the device it is in, like a child device.
            hub_id=(
                device.via_device_id
                if device.via_device_id in known and device.id not in part_of
                else None
            ),
            part_of=part_of.get(device.id),
            service=device.entry_type is dr.DeviceEntryType.SERVICE,
            disabled=device.disabled_by is not None,
            area_inherited=(
                area_id is not None
                and device.area_id not in areas
                and device.id not in area_from_whole
            ),
            area_from_whole=device.id in area_from_whole,
            same_as=same_things.get(device.id, ()),
            behind=tuple(behind.get(device.id, ())),
            parts=tuple(parts.get(device.id, ())),
        )

    # A child device has no connections, hub, maker or model of its own:
    # those are its parent's. Asking it for them anyway gets a warning.
    for child in child_devices:
        inherited = False
        from_whole = False
        if child.area_id is None:
            # Without an area of its own, it is where its parent is. Home
            # Assistant says so too, unless the parent is in its twin's or
            # in the room of the device it is a part of.
            area_id = area_of_main.get(child.parent_device_id)
            parent = devices.get(child.parent_device_id)
            inherited = parent is not None and parent.area_inherited
            from_whole = parent is not None and parent.area_from_whole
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
            area_from_whole=from_whole,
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
def _async_read_floors(hass: HomeAssistant) -> dict[str, ModelFloor]:
    """Return the floors top down: the highest level first.

    The one place that says which floor is above which, for the picture of
    the house and for the words about it. Home Assistant lists floors as they
    were made, or as somebody put them, which can be from the ground up.

    A floor does not need a level. With one missing, nothing says where that
    floor goes, so all of them stay in Home Assistant's order. Floors on the
    same level keep that order among themselves.

    A floor marked outside, like the garden, is no storey of the house, so
    it needs no level. Without one, it keeps its place in Home Assistant's
    order and the others are sorted around it.
    """
    floors = [
        ModelFloor(
            id=floor.floor_id,
            name=floor.name,
            level=floor.level,
            icon=floor.icon,
            position=position,
        )
        for position, floor in enumerate(fr.async_get(hass).async_list_floors())
    ]

    outside = async_outside(hass)
    storeys = [
        floor
        for floor in floors
        if floor.level is not None or not outside.floor_is_outside(floor.id)
    ]
    levels = {floor.id: floor.level for floor in storeys if floor.level is not None}
    if len(levels) < len(storeys):
        return {floor.id: floor for floor in floors}

    # The storeys fill the places they had, top down. An outside floor
    # without a level stays where it is.
    top_down = iter(sorted(storeys, key=lambda floor: -levels[floor.id]))
    floors = [next(top_down) if floor.id in levels else floor for floor in floors]

    return {floor.id: floor for floor in floors}


@callback
def async_read_model(  # pylint: disable=too-many-locals
    hass: HomeAssistant, integration_names: Mapping[str, str] | None = None
) -> Model:
    """Read the home from the registries, as it is right now.

    Each registry is walked once. Nothing here waits, so it all happens
    between two other things on the event loop, and nothing changes halfway.
    The names of the integrations are looked up before, as that may wait.
    """
    floors = _async_read_floors(hass)
    areas = {
        area.id: ModelArea(
            id=area.id, name=area.name, floor_id=area.floor_id, icon=area.icon
        )
        for area in ar.async_get(hass).async_list_areas()
    }
    devices = _async_read_devices(hass, areas, integration_names or {})

    every_battery = async_every_battery_device(hass)
    batteries = async_judged_battery_devices(hass, every_battery)
    levels = {
        entity_id
        for battery in every_battery.values()
        for entity_id in battery.level_sensors
    }

    entities: dict[str, ModelEntity] = {}
    of_device: dict[str, list[str]] = defaultdict(list)
    main_domains: dict[str, set[str]] = defaultdict(set)
    main_classes: dict[str, dict[str, list[str]]] = defaultdict(
        lambda: defaultdict(list)
    )
    main_icons: dict[str, dict[str, set[str]]] = defaultdict(lambda: defaultdict(set))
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
            battery=entry.entity_id in levels,
        )

        if device is not None:
            of_device[device.id].append(entry.entity_id)
            if entity.main and not entity.disabled:
                main_domains[device.id].add(entry.domain)
                if device_class := entry.device_class or entry.original_device_class:
                    main_classes[device.id][entry.domain].append(device_class)
                if icon := person_icon(entry.icon):
                    main_icons[device.id][entry.domain].add(icon)
                main_entities[device.id] += 1
        if area_id is not None and (device is None or device.area_id != area_id):
            loose[area_id].append(entry.entity_id)

    # Only what has entities or twins has more to say than it did.
    leaders = _twin_leaders(devices, main_entities)
    for device_id in of_device.keys() | leaders.keys():
        devices[device_id] = replace(
            devices[device_id],
            entity_ids=tuple(sorted(of_device.get(device_id, ()))),
            domain=(domain := _main_domain(main_domains.get(device_id, ()))),
            device_class=_main_class(domain, main_classes.get(device_id, {})),
            icon=_main_icon(domain, main_icons.get(device_id, {})),
            twin_of=leader if (leader := leaders.get(device_id)) != device_id else None,
        )

    in_area: dict[str | None, list[ModelDevice]] = defaultdict(list)
    for device in sorted(devices.values(), key=lambda device: device.name.casefold()):
        in_area[device.area_id].append(device)

    home_batteries = async_home_battery_devices(hass)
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
        )
        # A home battery is never low, and its level still shows.
        | {
            entity.entity_id
            for entity in entities.values()
            if entity.battery and entity.device_id in home_batteries
        },
    )


@callback
def async_device_state(
    hass: HomeAssistant,
    model: Model,
    device: ModelDevice,
    kept_out: UnreachableKeptOut | None = None,
) -> str:
    """Return what a device is doing, summed up from its entities right now.

    Unavailable when none of its enabled entities has a state that says
    otherwise, which includes having no state at all, like when its
    integration did not load. A device with no enabled entities is fine:
    there is nothing to say it is not.

    Nor is one that a part of it still hears from, like a socket of a
    double socket. The device itself may only have a firmware update or a
    connectivity sensor, which can go unavailable while all is well: a part
    that reports says the thing it is in is reachable.

    Nor is one that Spook's list or label keeps out, the same rule as the
    unavailable devices card (`UnreachableKeptOut`). Skipping a device
    means Spook does not report it, so it gets no mark and is no problem.
    It is still drawn, where it is. `kept_out` is one made for many
    devices at once, like for a whole overview.
    """
    if device.disabled:
        return STATE_DISABLED

    enabled = _enabled_entities(model, device)
    if not enabled:
        return STATE_OK

    if _async_any_reports(hass, enabled) or any(
        _async_any_reports(hass, _enabled_entities(model, model.devices[part_id]))
        for part_id in _parts_of(model, device.id)
        if not model.devices[part_id].disabled
    ):
        return STATE_OK

    if kept_out is None:
        kept_out = UnreachableKeptOut(hass)
    if kept_out.is_kept_out(device.id):
        return STATE_OK
    return STATE_DEVICE_UNAVAILABLE


def _enabled_entities(model: Model, device: ModelDevice) -> list[str]:
    """Return the enabled entities of a device itself."""
    return [
        entity_id
        for entity_id in device.entity_ids
        if not model.entities[entity_id].disabled
    ]


@callback
def _async_any_reports(hass: HomeAssistant, entity_ids: Iterable[str]) -> bool:
    """Return whether any of these entities has a state other than unavailable."""
    for entity_id in entity_ids:
        state = hass.states.get(entity_id)
        if state is not None and state.state != STATE_UNAVAILABLE:
            return True
    return False


def _parts_of(model: Model, device_id: str) -> list[str]:
    """Return the parts of a device, and their parts, all the way down."""
    found: list[str] = []
    seen = {device_id}
    waiting = [*model.devices[device_id].parts]
    while waiting:
        part_id = waiting.pop()
        if part_id in seen or part_id not in model.devices:
            continue

        seen.add(part_id)
        found.append(part_id)
        waiting.extend(model.devices[part_id].parts)
    return found


def _wholes_of(model: Model, device_id: str) -> list[str]:
    """Return the device a device is a part of, and the one that is in, up."""
    found: list[str] = []
    seen = {device_id}
    current = model.devices.get(device_id)
    while current is not None and (whole_id := current.part_of) is not None:
        if whole_id in seen:
            break

        seen.add(whole_id)
        found.append(whole_id)
        current = model.devices.get(whole_id)
    return found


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
    charges itself, like a phone, is never low, nor is a home battery, and a
    device that says low on its own is. One that cannot say right now is not
    low. Its level still shows, see `async_device_battery`.
    """
    if (battery := model.batteries.get(device.id)) is None:
        return False
    return async_battery_is_low(hass, battery, low_at) is True


@callback
def _async_device_row(
    hass: HomeAssistant,
    model: Model,
    device: ModelDevice,
    low_at: int,
    kept_out: UnreachableKeptOut,
) -> dict[str, Any]:
    """Return a device the way the overview shows it."""
    return {
        "id": device.id,
        "name": device.name,
        "kind": device.kind,
        "domain": device.domain,
        "device_class": device.device_class,
        "icon": device.icon,
        "integration": device.integration,
        "integration_name": device.integration_name,
        "hub": device.hub_id,
        "part_of": device.part_of,
        "same_as": list(device.same_as),
        "twin_of": device.twin_of,
        "area_inherited": device.area_inherited,
        "area_from_whole": device.area_from_whole,
        "state": async_device_state(hass, model, device, kept_out),
        "battery": async_device_battery(hass, model, device),
        "battery_low": async_device_battery_low(hass, model, device, low_at),
    }


def _switched_off(model: Model, device: ModelDevice) -> bool:
    """Return whether a device is disabled, and every twin of it too.

    One whose twin still works is a thing that works, the way the panel's
    `withTwins` reads it.
    """
    return device.disabled and all(
        model.devices[twin_id].disabled for twin_id in device.same_as
    )


def _in_no_room(model: Model) -> tuple[list[str], list[str]]:
    """Return the devices without an area: the ones in a home, and services.

    A service, like a weather forecast, is nowhere, so it is no room to
    assign yet either. Nor is a device somebody disabled: it asks for
    nothing, like the mowers of a cloud account that are not used here.
    It is not drawn. One with a room stays in it, switched off.
    """
    no_room: list[str] = []
    services: list[str] = []
    for device_id in model.devices_in.get(None, ()):
        device = model.devices[device_id]
        if device.service:
            services.append(device_id)
        elif not _switched_off(model, device):
            no_room.append(device_id)
    return no_room, services


@callback
def async_overview(hass: HomeAssistant, model: Model) -> dict[str, Any]:
    """Return the whole home: floors, areas, a row per device, and counts.

    Floors come top down, each with its place in Home Assistant's own order.
    Areas come in the order the user put them in. The devices of an area come
    by name. The states are read now, the rest is the model.
    What is outside too: Spook's setting, not the registries.
    """
    no_room, services = _in_no_room(model)
    # Read when asked: a new level needs no new model.
    low_at = async_get_settings(hass).low_battery_level
    # The same: marking a place outside needs no new model either.
    outside = async_outside(hass)
    kept_out = UnreachableKeptOut(hass)
    rows = {
        device.id: _async_device_row(hass, model, device, low_at, kept_out)
        for device in model.devices.values()
    }
    # Switched off with no room: drawn nowhere, so not counted as off.
    not_drawn = set(model.devices_in.get(None, ())) - {*no_room, *services}
    return {
        "floors": [
            {
                "id": floor.id,
                "name": floor.name,
                "level": floor.level,
                "icon": floor.icon,
                "outside": outside.floor_is_outside(floor.id),
                "position": floor.position,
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
                **outside.area_fields(area.id, area.floor_id),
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
            # A service is drawn nowhere, so it is not one to go and look at.
            "unavailable": sum(
                row["state"] == STATE_DEVICE_UNAVAILABLE and row["kind"] != KIND_SERVICE
                for row in rows.values()
            ),
            "disabled": sum(
                row["state"] == STATE_DISABLED
                and row["kind"] != KIND_SERVICE
                and row["id"] not in not_drawn
                for row in rows.values()
            ),
        },
    }


@callback
def _async_entity_row(hass: HomeAssistant, entity_id: str) -> dict[str, Any]:
    """Return an entity the way an area shows it, with its name as it is now."""
    state = hass.states.get(entity_id)
    entry = er.async_get(hass).async_get(entity_id)
    return {
        "entity_id": entity_id,
        "name": state.name if state is not None else entity_id,
        "domain": entity_id.partition(".")[0],
        # The one somebody gave it, never the one of its integration.
        "icon": person_icon(entry.icon) if entry is not None else None,
    }


def _links_leaving(model: Model, device_ids: list[str]) -> list[dict[str, Any]]:
    """Return the links between the devices of an area and devices elsewhere.

    Each link goes from a device to the one it connects through, is part
    of, or is the same thing as. `outside` says which end is not in the
    area. A link inside the area is drawn by the area itself. In the area
    means on its list: a switched off device without a room is not on the
    one of No room yet, so a link to it leaves.
    """
    listed = set(device_ids)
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
        if hub is not None and hub.id not in listed:
            link(LINK_THROUGH, device.id, hub.id, hub.id)
        for behind_id in device.behind:
            if behind_id not in listed:
                link(LINK_THROUGH, behind_id, device.id, behind_id)
        parent = model.devices.get(device.part_of) if device.part_of else None
        if parent is not None and parent.id not in listed:
            link(LINK_PART_OF, device.id, parent.id, parent.id)
        for same_id in device.same_as:
            if same_id not in listed:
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
    kept_out = UnreachableKeptOut(hass)
    devices = []
    for device_id in device_ids:
        device = model.devices[device_id]
        devices.append(
            {
                **_async_device_row(hass, model, device, low_at, kept_out),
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

    links = _links_leaving(model, device_ids)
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


def device_page(device_id: str) -> str:
    """Return the path of a device's page in Home Assistant, a child device's too."""
    return f"/config/devices/device/{device_id}"


def entity_page(entity_id: str, device_id: str | None) -> str:
    """Return the path that opens an entity's settings in Home Assistant.

    An entity has no page of its own. Its settings open on top of the page
    of its device, or of the list of entities when it has none, and closing
    them leaves you there.
    """
    page = device_page(device_id) if device_id is not None else "/config/entities"
    query = urlencode({"more-info-entity-id": entity_id, "more-info-view": "settings"})
    return f"{page}?{query}"


def _link(kind: str, from_id: str, to_id: str) -> dict[str, str]:
    """Return a link, the way an area gives one.

    `from` connects through, is part of, or is the same thing as `to`.
    """
    return {"kind": kind, "from": from_id, "to": to_id}


def _up(device: ModelDevice) -> tuple[str, str] | None:
    """Return how a device hangs on the next one up, and that one.

    A child device hangs on the device it is part of, any other device on
    the hub it connects through. Never both: a child device has no hub.
    """
    if device.part_of is not None:
        return LINK_PART_OF, device.part_of
    if device.hub_id is not None:
        return LINK_THROUGH, device.hub_id
    return None


def _up_through_twin(
    model: Model, device: ModelDevice, seen: set[str]
) -> tuple[str, str] | None:
    """Return the twin to go on through, for a device that hangs on nothing.

    The one that stands for the thing first, then by ID: the same answer
    every time.
    """
    leader = device.twin_of or device.id
    for twin_id in sorted(device.same_as, key=lambda twin: (twin != leader, twin)):
        if twin_id in seen:
            continue
        up = _up(model.devices[twin_id])
        if up is not None and up[1] not in seen:
            return LINK_SAME_THING, twin_id
    return None


def one_thing(model: Model, device_id: str) -> list[str]:
    """Return a device and its twins: the one physical thing, in a fixed order.

    The device itself first, then the twin that stands for the thing, then
    the others by ID. A part, like one socket of a power strip, shares the
    radio of the device it is part of: that device and its twins follow.
    """
    thing: list[str] = []
    device: ModelDevice | None = model.devices[device_id]
    while device is not None and device.id not in thing:
        leader = device.twin_of or device.id
        thing.append(device.id)
        thing.extend(
            twin
            for twin in sorted(device.same_as, key=lambda twin: (twin != leader, twin))
            if twin not in thing
        )
        device = model.devices.get(device.part_of) if device.part_of else None

    return thing


def way_home(model: Model, device_id: str) -> list[dict[str, str]]:
    """Return the way home of a device: the links up to where it all ends.

    Up from a part to its device, and from a device to the hub it connects
    through, until a device that hangs on nothing, like a Zigbee coordinator.
    A device that hangs on nothing itself goes on through a twin that does:
    they are one physical thing, so the plug a router also sees is home
    where the router is. The overview draws twins as one for the same
    reason. A hub goes on through its twin too: a Hue Bridge the router
    also sees takes its lights on to the access point. A `same_thing`
    step is where the chain changes network, and what comes before it is
    the hub the device talks to.

    No device is passed twice, so a loop in a broken registry ends too.
    """
    links: list[dict[str, str]] = []
    seen = {device_id}
    device = model.devices[device_id]
    while (up := _up(device) or _up_through_twin(model, device, seen)) is not None:
        kind, next_id = up
        if next_id in seen:
            break

        links.append(_link(kind, device.id, next_id))
        seen.add(next_id)
        device = model.devices[next_id]

    return links


def neighbours(model: Model, device_id: str) -> list[dict[str, str]]:
    """Return the links of a device to the devices right next to it.

    What it hangs on first, then what connects through it, its parts and
    its twins. What a twin connects through is not next to it: that is a
    link further, on its way home.
    """
    device = model.devices[device_id]
    links: list[dict[str, str]] = []
    if (up := _up(device)) is not None:
        links.append(_link(up[0], device.id, up[1]))
    links.extend(_link(LINK_THROUGH, behind, device.id) for behind in device.behind)
    links.extend(_link(LINK_PART_OF, part, device.id) for part in device.parts)
    links.extend(_link(LINK_SAME_THING, device.id, twin) for twin in device.same_as)

    # A broken registry can have a device connect through itself.
    return [link for link in links if link["from"] != link["to"]]


def chain_of(start_id: str, links: Iterable[Mapping[str, str]]) -> list[str]:
    """Return the devices a chain of links passes, in order, from where it starts."""
    chain = [start_id]
    for link in links:
        chain.append(link["to"] if link["from"] == chain[-1] else link["from"])
    return chain


def between(model: Model, from_id: str, to_id: str) -> list[dict[str, str]] | None:
    """Return the shortest chain of links from one device to another.

    None when they do not hang together at all. Searched outwards from the
    first, over the links each device in the model keeps: it only walks
    what hangs together with that one, never the whole home. Twins count
    as linked, so a thing reaches what its twin connects through.
    """
    if from_id == to_id:
        return []

    came_by: dict[str, dict[str, str] | None] = {from_id: None}
    waiting = deque([from_id])
    while waiting:
        device_id = waiting.popleft()
        for link in neighbours(model, device_id):
            other = link["to"] if link["from"] == device_id else link["from"]
            if other in came_by:
                continue

            came_by[other] = link
            if other != to_id:
                waiting.append(other)
                continue

            # Found: walk back to where it started.
            links: list[dict[str, str]] = []
            step = to_id
            while (back := came_by[step]) is not None:
                links.append(back)
                step = back["to"] if back["from"] == step else back["from"]
            return links[::-1]

    return None


@callback
def _async_device_detail(
    hass: HomeAssistant,
    model: Model,
    device: ModelDevice,
    low_at: int,
    kept_out: UnreachableKeptOut,
) -> dict[str, Any]:
    """Return a device the way its own page shows it, with all its entities.

    Its main entities the way an area shows them. The ones placed in
    another area apart, with that area. The rest, like settings,
    diagnostics, hidden and disabled ones, only counted: its page in Home
    Assistant shows those.
    """
    here: list[dict[str, Any]] = []
    elsewhere: list[dict[str, Any]] = []
    not_shown = 0
    for entity_id in device.entity_ids:
        entity = model.entities[entity_id]
        if not entity.main or entity.disabled:
            not_shown += 1
        elif entity.area_id == device.area_id:
            here.append(_async_entity_row(hass, entity_id))
        else:
            elsewhere.append(
                {**_async_entity_row(hass, entity_id), "area": entity.area_id}
            )

    return {
        **_async_device_row(hass, model, device, low_at, kept_out),
        "manufacturer": device.manufacturer,
        "model": device.model,
        "area": device.area_id,
        "entities": here,
        "entities_elsewhere": elsewhere,
        "entities_not_shown": not_shown,
    }


def _area_brief(model: Model, area_id: str | None) -> dict[str, Any] | None:
    """Return an area the way a room on the walk shows it, with its things counted.

    The count is enough to say what else is in the room: the overview has
    the rest. Things, not devices: twins are one physical thing and count
    once, the way the overview counts them.
    """
    if area_id is None or (area := model.areas.get(area_id)) is None:
        return None
    return {
        "id": area.id,
        "name": area.name,
        "floor": area.floor_id,
        "icon": area.icon,
        "things": len(
            {
                model.devices[device_id].twin_of or device_id
                for device_id in model.devices_in.get(area.id, ())
            }
        ),
    }


def _floor_brief(model: Model, area_id: str | None) -> dict[str, Any] | None:
    """Return the floor of an area, if it is on one."""
    area = model.areas.get(area_id) if area_id is not None else None
    if area is None or area.floor_id is None:
        return None
    if (floor := model.floors.get(area.floor_id)) is None:
        return None
    return {
        "id": floor.id,
        "name": floor.name,
        "level": floor.level,
        "icon": floor.icon,
    }


def _step(model: Model, link: dict[str, str]) -> dict[str, Any]:
    """Return a step of the way home: the link, and the room it lands in."""
    device = model.devices[link["to"]]
    return {
        **link,
        "area": _area_brief(model, device.area_id),
        "floor": _floor_brief(model, device.area_id),
        "area_inherited": device.area_inherited,
        "area_from_whole": device.area_from_whole,
    }


def _by_area(model: Model, device_ids: Iterable[str]) -> list[dict[str, Any]]:
    """Return devices grouped by their area, by name within each.

    The areas in the order the user put them in, the devices in no room
    last.
    """
    grouped: dict[str | None, list[str]] = defaultdict(list)
    for device_id in sorted(
        device_ids, key=lambda device_id: model.devices[device_id].name.casefold()
    ):
        grouped[model.devices[device_id].area_id].append(device_id)

    order = [area_id for area_id in model.areas if area_id in grouped]
    if None in grouped:
        order.append(None)
    return [
        {
            "area": _area_brief(model, area_id),
            "floor": _floor_brief(model, area_id),
            "devices": grouped[area_id],
        }
        for area_id in order
    ]


@callback
def _async_unavailable_since(
    hass: HomeAssistant, device_id: str
) -> dict[str, Any] | None:
    """Return since when a device is not reachable, the way an answer says it.

    None while it is reachable. Not on the overview's rows: the overview
    stays small, the focus has room.
    """
    if (unreachable := async_unreachable_since(hass, device_id)) is None:
        return None
    return unreachable.as_dict()


@callback
def _async_focus_row(
    hass: HomeAssistant,
    model: Model,
    device: ModelDevice,
    low_at: int,
    kept_out: UnreachableKeptOut,
) -> dict[str, Any]:
    """Return a device the way the focus names it: its row, area, and since when.

    Since when only for one that is reported as not reachable: one that
    Spook's list or label keeps out is not.
    """
    row = _async_device_row(hass, model, device, low_at, kept_out)
    return {
        **row,
        "area": device.area_id,
        "unavailable_since": (
            _async_unavailable_since(hass, device.id)
            if row["state"] == STATE_DEVICE_UNAVAILABLE
            else None
        ),
    }


@callback
def async_focus_rows(
    hass: HomeAssistant, model: Model, device_ids: Iterable[str]
) -> dict[str, dict[str, Any]]:
    """Return devices the way the focus names them in `others`, by ID.

    One the model does not know is left out.
    """
    low_at = async_get_settings(hass).low_battery_level
    kept_out = UnreachableKeptOut(hass)
    return {
        device_id: _async_focus_row(
            hass, model, model.devices[device_id], low_at, kept_out
        )
        for device_id in sorted(device_ids)
        if device_id in model.devices
    }


@callback
def async_focus(
    hass: HomeAssistant,
    model: Model,
    *,
    device_id: str | None = None,
    entity_id: str | None = None,
) -> dict[str, Any] | None:
    """Return one thing in the middle, and everything it hangs together with.

    The thing is a device, or an entity with its device. Returns None for
    one X-ray does not know, like an entity that is not in the entity
    registry. The devices on its way home, what connects through it, its
    parts and its own twins come once each, in `others`. A twin of a step
    on the way home is not in it: the row of the step names it, and the
    walk draws twins as one.
    """
    entity = None
    if entity_id is not None:
        if (entity := model.entities.get(entity_id)) is None:
            return None
        device_id = entity.device_id
    elif device_id not in model.devices:
        return None

    device = model.devices[device_id] if device_id is not None else None
    if entity is not None:
        area_id = entity.area_id
    else:
        area_id = device.area_id if device is not None else None
    low_at = async_get_settings(hass).low_battery_level
    kept_out = UnreachableKeptOut(hass)

    home: list[dict[str, str]] = []
    named: set[str] = set()
    detail = None
    shown: list[str] = [entity.entity_id] if entity is not None else []
    if device is not None:
        home = way_home(model, device.id)
        named = {*chain_of(device.id, home), *device.behind, *device.parts}
        named.update(device.same_as)
        named.discard(device.id)
        detail = _async_device_detail(hass, model, device, low_at, kept_out)
        detail["unavailable_since"] = (
            _async_unavailable_since(hass, device.id)
            if detail["state"] == STATE_DEVICE_UNAVAILABLE
            else None
        )
        shown.extend(
            row["entity_id"]
            for row in (*detail["entities"], *detail["entities_elsewhere"])
        )

    return {
        "entity": (
            {
                **_async_entity_row(hass, entity.entity_id),
                "area": entity.area_id,
                "device": entity.device_id,
                "main": entity.main,
                "disabled": entity.disabled,
            }
            if entity is not None
            else None
        ),
        "device": detail,
        "area": _area_brief(model, area_id),
        "floor": _floor_brief(model, area_id),
        "way_home": [_step(model, link) for link in home],
        "behind": _by_area(model, device.behind) if device is not None else [],
        "parts": (
            sorted(
                device.parts,
                key=lambda part: model.devices[part].name.casefold(),
            )
            if device is not None
            else []
        ),
        "others": {
            other: _async_focus_row(hass, model, model.devices[other], low_at, kept_out)
            for other in sorted(named)
        },
        "pages": {
            "device": device_page(device_id) if device_id is not None else None,
            "entities": {
                shown_id: entity_page(shown_id, device_id) for shown_id in shown
            },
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
def _whole_chain_starts(
    hass: HomeAssistant,
    device_id: str,
    before: ModelDevice | None,
    now: dr.DeviceEntry | None,
) -> list[str]:
    """Return the devices whose whole chain a change to one may have moved.

    The device itself, the twins it has now, and the twins it had before the
    change: a twin can be a part of another device, and start showing the room
    of its own whole when it stops being one.
    """
    starting = [device_id]
    if before is not None:
        starting.extend(before.same_as)
    if isinstance(now, dr.DeviceEntry):
        starting.extend(twin.id for twin in async_twins(hass, now))
    return starting


@callback
def _async_whole_areas(
    hass: HomeAssistant,
    device_id: str,
    before: ModelDevice | None,
    now: dr.DeviceEntry | None,
) -> set[str | None]:
    """Return the areas of the devices a device is a part of, all the way up.

    A part is drawn in the room of the device it is in, so taking a room of
    its own, or losing it, moves the part into or out of that device's room.
    That device may have no room of its own either, and inherit one from its
    own whole or from a twin, so the chain is walked and the twins are read.
    A twin can be a part of another device, and start showing its room when
    this one loses a room of its own, so the walk starts at the twins too.
    """
    registry = dr.async_get(hass)
    areas: set[str | None] = set()
    walked = {device_id}
    for start in _whole_chain_starts(hass, device_id, before, now):
        whole_id = async_whole_of(hass, start)
        while whole_id is not None and whole_id not in walked:
            walked.add(whole_id)
            if (whole := registry.async_get(whole_id)) is not None:
                areas.add(dr.async_get_effective_area_id(hass, whole))
                areas.update(twin.area_id for twin in async_twins(hass, whole))
            whole_id = async_whole_of(hass, whole_id)

    return areas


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

    areas.update(_async_whole_areas(hass, device_id, before, now))

    # A device that came, went, or got another connection may have joined
    # a twin it was not one with yet.
    joining = data["action"] != "update" or makes_twins(data["changes"])
    if joining and isinstance(now, dr.DeviceEntry):
        areas.update(async_twin_areas(hass, now))

    # One that hangs off another device now can be kept out of Spook with
    # it, and so can everything behind it and its parts, wherever they are.
    if data["action"] == "update" and not _CHAIN_FIELDS.isdisjoint(data["changes"]):
        for below_id in _below(model, device_id):
            areas.update(_areas_drawn(model, below_id))

    return areas


def _below(model: Model | None, device_id: str) -> list[str]:
    """Return what connects through a device, and its parts, all the way down."""
    if model is None:
        return []

    found: list[str] = []
    seen = {device_id}
    waiting = [device_id]
    while waiting:
        if (device := model.devices.get(waiting.pop())) is None:
            continue

        for below_id in (*device.behind, *device.parts):
            if below_id not in seen:
                seen.add(below_id)
                found.append(below_id)
                waiting.append(below_id)
    return found


def makes_twins(changes: Mapping[str, Any]) -> bool:
    """Return whether a change to a device may make it the same as another."""
    return not _TWIN_FIELDS.isdisjoint(changes)


@callback
def async_twin_areas(hass: HomeAssistant, device: dr.DeviceEntry) -> set[str | None]:
    """Return the areas of the devices that are the same thing as this one now."""
    return {twin.area_id for twin in async_twins(hass, device)}


@callback
def async_twins(hass: HomeAssistant, device: dr.DeviceEntry) -> list[dr.DeviceEntry]:
    """Return the devices that are the same thing as this one now, and it.

    The way the model joins them (`_same_things`): through the twins of its
    twins too, so a shares a MAC with b and b one with c makes a, b and c
    one. Compared the way twins are, not the registry's exact lookup: a
    Bluetooth address can come in another case.
    """
    with_key: dict[tuple[str, ...], list[dr.DeviceEntry]] = defaultdict(list)
    for other in async_get_device_entries(dr.async_get(hass)):
        for key in _twin_keys(other):
            with_key[key].append(other)

    found = {device.id: device}
    looked_at: set[tuple[str, ...]] = set()
    to_look_at = [device]
    while to_look_at:
        for key in _twin_keys(to_look_at.pop()):
            # Each key once: a ring of twins ends where it started.
            if key in looked_at:
                continue
            looked_at.add(key)
            for twin in with_key[key]:
                if twin.id not in found:
                    found[twin.id] = twin
                    to_look_at.append(twin)
    return list(found.values())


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
        for a device becoming reachable or not and a battery running low. The
        home batteries, which are never low, and what Spook's skip list or
        label keeps out, which is no battery at all and no device to report.
        The repairs, for what wants a look.
        And since when a device is not reachable, once that is known, and
        the real links of a device, once they changed.
        """
        bus = self.hass.bus
        self._low_at = async_get_settings(self.hass).low_battery_level
        return [
            bus.async_listen(EVENT_STATE_CHANGED, self._async_state_changed),
            async_dispatcher_connect(
                self.hass, SIGNAL_SETTINGS_CHANGED, self._async_settings_changed
            ),
            async_dispatcher_connect(
                self.hass, SIGNAL_OUTSIDE_CHANGED, self._async_outside_changed
            ),
            async_dispatcher_connect(
                self.hass,
                SIGNAL_HOME_BATTERIES_CHANGED,
                self._async_batteries_changed,
            ),
            async_dispatcher_connect(
                self.hass, SIGNAL_EXCLUDED_CHANGED, self._async_excluded_changed
            ),
            async_dispatcher_connect(
                self.hass,
                SIGNAL_XRAY_UNREACHABLE_NOTED,
                self._async_unreachable_noted,
            ),
            async_dispatcher_connect(
                self.hass, SIGNAL_XRAY_LINKS_CHANGED, self.async_links_changed
            ),
            async_dispatcher_connect(
                self.hass,
                SIGNAL_XRAY_ZIGBEE2MQTT_ROUTES_CHANGED,
                self._async_zigbee2mqtt_routes_changed,
            ),
            bus.async_listen(
                ir.EVENT_REPAIRS_ISSUE_REGISTRY_UPDATED, self._async_repairs_changed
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
    def async_note_usages_changed(self) -> None:
        """Tick in a moment: what uses what may have changed.

        The model stays as it is. Which areas show it, nobody can tell
        without reading every place again, so the tick names none.
        """
        self._async_tick_about(CHANGED_USAGES, ())

    @callback
    def async_note_energy_changed(self, areas: Iterable[str | None]) -> None:
        """Tick in a moment: what measures power and energy may have changed.

        The model stays as it is: what is measured and counted is read when
        asked, see `xray/energy.py`.
        """
        self._async_tick_about(CHANGED_ENERGY, areas)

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

        # A part that goes or comes back can take the device it is in along.
        areas: set[str | None] = set()
        for device_id in (entity.device_id, *_wholes_of(model, entity.device_id)):
            areas.update(_areas_drawn(model, device_id))
        self._async_tick_about(CHANGED_STATES, areas)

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
    def _async_outside_changed(self, kind: OutsideKind, place_id: str) -> None:
        """Tick once a floor or an area was marked outside, or no longer.

        What is outside is read at every ask, so an area leaves the model as
        it is. A floor does not: a floor without a level that is outside, or
        no longer, can change the order of all floors. A floor ticks as a
        floor, and for its areas, which are outside by it. Those come from
        the registry, not the model: an area moved to another floor a moment
        ago is on it already there.
        """
        if kind == "area":
            self._async_tick_about(CHANGED_AREAS, [place_id])
            return

        areas = ar.async_get(self.hass).areas.get_areas_for_floor(place_id)
        self._async_note(CHANGED_FLOORS, [area.id for area in areas])

    @callback
    def _async_batteries_changed(self) -> None:
        """Read again, and tick for every area: other batteries can be low.

        The model holds which batteries are judged, so it goes out of date.
        """
        areas = () if (model := self._index) is None else model.devices_in
        self._async_note(CHANGED_STATES, areas)

    @callback
    def _async_excluded_changed(self, changed: set[ExcludedKind]) -> None:
        """Read again what was skipped or labelled, or is back.

        A battery is in the model, so that is read again. Whether a device
        that went is kept out is read at every ask: only the tick goes.
        """
        if "entity" in changed:
            self._async_batteries_changed()
        elif changed & {"device", "area"}:
            areas = () if (model := self._index) is None else model.devices_in
            self._async_tick_about(CHANGED_STATES, areas)

    @callback
    def _async_unreachable_noted(self, device_ids: list[str]) -> None:
        """Tick where devices got a moment since when they are not reachable."""
        if (model := self._index) is None:
            return

        areas: set[str | None] = set()
        for device_id in device_ids:
            areas.update(_areas_drawn(model, device_id))
        if areas:
            self._async_tick_about(CHANGED_STATES, areas)

    @callback
    def async_links_changed(self, device_ids: Iterable[str]) -> None:
        """Tick where devices got other links, or ones of another strength.

        The model stays: the links are not in it.
        """
        areas: set[str | None] = set()
        if (model := self._index) is not None:
            for device_id in device_ids:
                areas.update(_areas_drawn(model, device_id))
        self._async_tick_about(CHANGED_LINKS, areas)

    @callback
    def _async_zigbee2mqtt_routes_changed(self) -> None:
        """Tick in a moment: a request for Zigbee2MQTT's routes started or ended.

        The model stays, and no area is named: it is of a whole network.
        """
        self._async_tick_about(CHANGED_ZIGBEE2MQTT_ROUTES, ())

    @callback
    def _async_repairs_changed(self, _: Event[Any]) -> None:
        """Tick in a moment: a repair came, went, or was ignored.

        The model stays as it is, and no area is named: where a repair sits
        is read when asked.
        """
        self._async_tick_about(CHANGED_PROBLEMS, ())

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
