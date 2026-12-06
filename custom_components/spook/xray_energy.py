"""Spook - Your homie. X-ray: what measures power and energy, and where it is.

Every power and energy sensor of the home, in its room, and how the energy
settings count it. The totals count only what the energy settings count, the
way the energy dashboard counts it, so X-ray never disagrees with it. What
the energy settings do not name is shown in its room and never added up.
Without energy settings nothing is added up at all.

A meter is one individual device of the energy settings. One can be part of
another (`included_in_stat`), like a kitchen group in the meter cupboard
holding the dishwasher. A room adds up rests: what a meter measured minus
what its parts measured themselves. So the dishwasher counts in the kitchen,
and only the rest stays at the meter cupboard, where the energy dashboard
would stop grouping by room altogether.

A part is the meter's nearest ancestor that measures the same thing, the way
the energy dashboard walks up: right now that is power, and a meter without
a power sensor stays inside its parent's power. Today it is energy, which
every meter has. So a meter that measures energy only sits in its parent's
room now, and in its own room today.

The grid, the sun, a battery and a home meter are where the energy comes
from, never what a room uses, wherever their sensor hangs.

What a sensor measures right now is its state: it changes all day long, so
it is never ticked about. A tick says only that what measures, or how it
counts, changed.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field
from datetime import datetime, timedelta
import math
from typing import TYPE_CHECKING, Any, Final

from homeassistant.components.energy.data import async_get_manager
from homeassistant.components.recorder.statistics import statistics_during_period
from homeassistant.components.sensor import DOMAIN as SENSOR_DOMAIN, SensorDeviceClass
from homeassistant.const import ATTR_DEVICE_CLASS, ATTR_UNIT_OF_MEASUREMENT, UnitOfPower
from homeassistant.core import HomeAssistant, callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import device_registry as dr, entity_registry as er
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.util import dt as dt_util
from homeassistant.util.hass_dict import HassKey
from homeassistant.util.unit_conversion import PowerConverter

from .energy_preferences import (
    SIGNAL_ENERGY_SETTINGS_SAVED,
    async_follow_energy_settings,
)
from .energy_tools import (
    ENERGY_DOMAIN,
    integral_helpers,
    integral_source_of,
    is_powercalc,
)
from .llm_tools import async_on_put_away
from .recorder_questions import (
    RecorderDidNotAnswer,
    async_ask_in_time,
    recorder_can_answer,
)
from .xray import async_get_xray, async_twins, makes_twins

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable, Mapping

    from homeassistant.core import CALLBACK_TYPE, Event, State

    from .xray import Model

DATA_XRAY_ENERGY: HassKey[XrayEnergy] = HassKey("spook_xray_energy")

# What a sensor measures, in X-ray.
KIND_POWER: Final = "power"
KIND_ENERGY: Final = "energy"
_KINDS: Final[dict[str, str]] = {
    SensorDeviceClass.POWER.value: KIND_POWER,
    SensorDeviceClass.ENERGY.value: KIND_ENERGY,
}

# The sources of the energy settings that are about electricity. Gas and
# water are sources too, of something else.
SOURCE_GRID: Final = "grid"
SOURCE_SOLAR: Final = "solar"
SOURCE_BATTERY: Final = "battery"
SOURCE_HOME: Final = "home"
_SOURCES: Final = (SOURCE_GRID, SOURCE_SOLAR, SOURCE_BATTERY, SOURCE_HOME)

# How a battery measured per direction names its flows, from the battery's
# point of view, and what the energy dashboard calls the same flow. Home
# Assistant 2026.12 and later.
_BATTERY_FLOWS: Final = {
    "from_grid": "grid_to_battery",
    "from_solar": "solar_to_battery",
    "to_home": "battery_to_home",
    "to_grid": "battery_to_grid",
}

# What in a registry entry changes what is measured, or where.
_ENTITY_FIELDS: Final = frozenset(
    {
        "area_id",
        # Its state class, which says whether it has statistics.
        "capabilities",
        "device_class",
        "device_id",
        "disabled_by",
        "original_device_class",
    }
)
# What in a device changes where its sensors are: its own area, or the
# device it is part of. Twins are `makes_twins`.
_DEVICE_FIELDS: Final = frozenset({"area_id", "disabled_by", "parent_device_id"})

# Statistics are asked in kWh, whatever unit the meter counts in.
IN_KWH: Final = {"energy": "kWh"}
# An hour of statistics, in seconds.
AN_HOUR: Final = 3600

# Where a row of statistics starts and ends, as timestamps.
type Span = tuple[float, float]


@dataclass(frozen=True, slots=True)
class EnergySensor:  # pylint: disable=too-many-instance-attributes
    """A sensor that measures power or energy."""

    entity_id: str
    kind: str
    device_id: str | None
    #: Its own area, or else its device's.
    area_id: str | None
    #: Counted in the totals: the power or the energy of a meter.
    counted: bool
    #: The power or the energy of a source, like the grid. Never a room's.
    source: bool
    #: Has a state class, so the recorder keeps statistics of it.
    statistics: bool
    #: PowerCalc's: a number it works out, never one a meter measured.
    estimated: bool


@dataclass(frozen=True, slots=True)
class Meter:  # pylint: disable=too-many-instance-attributes
    """An individual device of the energy settings."""

    #: Its energy statistic, which is how the energy settings know it.
    energy: str
    #: Its power sensor, when it has one.
    power: str | None
    name: str | None
    #: The meter it is part of, as the energy settings say.
    included_in: str | None
    #: The meter it counts in right now: the nearest one up that has power.
    part_of_now: str | None
    #: The meter it counts in today: the nearest one up in the settings.
    part_of_today: str | None
    device_id: str | None
    area_id: str | None


@dataclass(frozen=True, slots=True)
class EnergySource:  # pylint: disable=too-many-instance-attributes
    """Where the energy of the home comes from: the grid, the sun, a battery."""

    type: str
    name: str | None
    #: Its power sensor: from the grid is positive, a battery discharging is.
    power: str | None
    #: A battery measured per direction: a power sensor per flow, by the
    #: name the energy dashboard gives that flow.
    power_flows: dict[str, str]
    #: The user's own power sensors behind `power`, when the energy
    #: integration makes `power` out of them: one the other way round, or
    #: one per direction.
    power_from: tuple[str, ...]
    #: Its energy statistics, by the part each plays in what the home used.
    energy: dict[str, str]
    device_id: str | None
    area_id: str | None


@dataclass(frozen=True, slots=True)
class EnergyMap:
    """What measures power and energy in the home, read at one moment."""

    #: The energy settings hold a source or a meter. Nothing adds up without.
    set_up: bool
    sources: tuple[EnergySource, ...]
    #: By energy statistic, in the order of the energy settings.
    meters: dict[str, Meter]
    #: By entity ID.
    sensors: dict[str, EnergySensor]
    #: The power sensors each device shows as its power, by device.
    its_power: dict[str, tuple[str, ...]] = field(default_factory=dict)
    #: The energy sensors of each device, by device.
    its_energy: dict[str, tuple[str, ...]] = field(default_factory=dict)
    #: The twin that stands for each device that is a twin, by device: what
    #: two devices of one thing use is that thing's (see `xray`).
    twin_of: dict[str, str] = field(default_factory=dict)

    def stands_for(self, device_id: str) -> str:
        """Return the device a device stands for: its leading twin, or itself."""
        return self.twin_of.get(device_id, device_id)

    @property
    def named(self) -> frozenset[str]:
        """Return every entity and statistic this map names."""
        names = set(self.sensors) | _named_by_sources(self.sources)
        for meter in self.meters.values():
            names.add(meter.energy)
            if meter.power:
                names.add(meter.power)
        return frozenset(names)


async def async_energy_settings(hass: HomeAssistant) -> Mapping[str, Any]:
    """Return the energy settings, empty when there are none.

    None while the energy integration is not loaded: then there is no energy
    dashboard to agree with, and nothing is added up.
    """
    if ENERGY_DOMAIN not in hass.config.components:
        return {}
    return (await async_get_manager(hass)).data or {}


def _set_up(preferences: Mapping[str, Any]) -> bool:
    """Return whether the energy settings hold an electricity source or meter."""
    if preferences.get("device_consumption"):
        return True
    return any(
        source.get("type") in _SOURCES
        for source in preferences.get("energy_sources") or []
    )


def _kind_of(entry: er.RegistryEntry | None, state: State | None) -> str | None:
    """Return what a sensor measures, power or energy, or None for neither.

    By the device class its state says, the one the energy dashboard reads:
    that holds one given in YAML with customize too. Without a state, by the
    device class the user gave it, or else its own.
    """
    if entry is not None and entry.domain != SENSOR_DOMAIN:
        return None
    if state is not None and ATTR_DEVICE_CLASS in state.attributes:
        return _KINDS.get(state.attributes[ATTR_DEVICE_CLASS] or "")
    if entry is None:
        return None
    return _KINDS.get(entry.device_class or entry.original_device_class or "")


def _kind_before(entry: er.RegistryEntry, changes: Mapping[str, Any]) -> str | None:
    """Return what a sensor measured before a change to its registry entry.

    The changes of an update hold the old values of what changed.
    """
    if entry.domain != SENSOR_DOMAIN:
        return None
    device_class = changes.get("device_class", entry.device_class) or changes.get(
        "original_device_class", entry.original_device_class
    )
    return _KINDS.get(device_class or "")


def _has_statistics(entry: er.RegistryEntry | None, state: State | None) -> bool:
    """Return whether a sensor has a state class, so statistics are kept."""
    if state is not None and state.attributes.get("state_class"):
        return True
    return bool(entry is not None and (entry.capabilities or {}).get("state_class"))


def _place(model: Model, entity_id: str | None) -> tuple[str | None, str | None]:
    """Return the device and the area of an entity, or none of both."""
    if entity_id is None or (entity := model.entities.get(entity_id)) is None:
        return None, None
    return entity.device_id, entity.area_id


def nearest_up(
    included_in: Mapping[str, str | None], start: str, takes_part: set[str]
) -> str | None:
    """Return the nearest meter up from one that takes part, or None.

    The way the energy dashboard walks up: a meter that does not take part,
    like one without power right now, is stepped over to the one above it.
    A meter whose chain comes back round to itself, which only a hand-edited
    file can make, is at the top: it counts on its own.
    """
    seen = {start}
    nearest: str | None = None
    current = included_in.get(start)
    while current in included_in and current not in seen:
        if nearest is None and current in takes_part:
            nearest = current
        seen.add(current)
        current = included_in[current]

    return None if current == start else nearest


def _meters(model: Model, preferences: Mapping[str, Any]) -> dict[str, Meter]:
    """Return the meters of the energy settings, each once, in their order."""
    # A meter named twice counts as the first, everywhere.
    first: dict[str, Mapping[str, Any]] = {}
    for device in preferences.get("device_consumption") or []:
        if device.get("stat_consumption"):
            first.setdefault(device["stat_consumption"], device)
    included_in = {
        energy: device.get("included_in_stat") for energy, device in first.items()
    }
    with_power = {energy for energy, device in first.items() if device.get("stat_rate")}

    meters: dict[str, Meter] = {}
    for energy, device in first.items():
        power = device.get("stat_rate")
        device_id, area_id = _place(model, energy)
        if device_id is None and area_id is None:
            device_id, area_id = _place(model, power)
        meters[energy] = Meter(
            energy=energy,
            power=power,
            name=device.get("name"),
            included_in=device.get("included_in_stat"),
            part_of_now=(
                nearest_up(included_in, energy, with_power) if power else None
            ),
            part_of_today=nearest_up(included_in, energy, set(included_in)),
            device_id=device_id,
            area_id=area_id,
        )
    return meters


def _source_energy(source: Mapping[str, Any]) -> dict[str, str]:
    """Return the energy statistics of a source, by the part each plays.

    The parts are the ones the energy dashboard adds up what the home used
    from: see `home_use`.
    """
    kind = source.get("type")
    wanted: dict[str, str] = {}
    if kind == SOURCE_GRID:
        wanted = {"from_grid": "stat_energy_from", "to_grid": "stat_energy_to"}
    elif kind == SOURCE_SOLAR:
        wanted = {"solar": "stat_energy_from"}
    elif kind == SOURCE_HOME:
        wanted = {"home": "stat_energy_to"}
    elif kind == SOURCE_BATTERY:
        wanted = {
            "from_battery": "stat_energy_from",
            "to_battery": "stat_energy_to",
            **{flow: f"stat_energy_{key}" for key, flow in _BATTERY_FLOWS.items()},
        }
    return {part: source[key] for part, key in wanted.items() if source.get(key)}


def _sources(model: Model, preferences: Mapping[str, Any]) -> list[EnergySource]:
    """Return the electricity sources of the energy settings, in their order."""
    found: list[EnergySource] = []
    for source in preferences.get("energy_sources") or []:
        if (kind := source.get("type")) not in _SOURCES:
            continue
        energy = _source_energy(source)
        # Only a battery measured per direction has its flows measured: the
        # energy dashboard reads its power that way only then.
        config = source.get("power_config") or {}
        power_flows = (
            {
                flow: config[f"stat_rate_{key}"]
                for key, flow in _BATTERY_FLOWS.items()
                if config.get(f"stat_rate_{key}")
            }
            if any(flow in energy for flow in _BATTERY_FLOWS.values())
            else {}
        )
        power = source.get("stat_rate")
        power_from = tuple(
            sensor
            for sensor in config.values()
            if isinstance(sensor, str) and sensor != power
        )
        # A power sensor the energy integration makes is on no device: the
        # user's own sensors say where the source is.
        device_id, area_id = next(
            (
                where
                for sensor in (*power_from, power, *energy.values())
                if (where := _place(model, sensor)) != (None, None)
            ),
            (None, None),
        )
        found.append(
            EnergySource(
                type=kind,
                name=source.get("name"),
                power=power,
                power_flows=power_flows,
                power_from=power_from,
                energy=energy,
                device_id=device_id,
                area_id=area_id,
            )
        )
    return found


@callback
def _async_measuring(hass: HomeAssistant) -> dict[str, tuple[str, bool]]:
    """Return every power and energy sensor: what it measures, and statistics.

    From the entity registry, and from the states for a sensor that is not
    in it, like one from YAML without a unique ID. Disabled ones measure
    nothing.
    """
    registry = er.async_get(hass)
    found: dict[str, tuple[str, bool]] = {}
    for entry in registry.entities.values():
        if entry.domain != SENSOR_DOMAIN or entry.disabled_by is not None:
            continue
        state = hass.states.get(entry.entity_id)
        if (kind := _kind_of(entry, state)) is not None:
            found[entry.entity_id] = (kind, _has_statistics(entry, state))

    for state in hass.states.async_all(SENSOR_DOMAIN):
        if state.entity_id in found or registry.async_get(state.entity_id):
            continue
        if (kind := _kind_of(None, state)) is not None:
            found[state.entity_id] = (kind, _has_statistics(None, state))
    return found


def _is_estimate(
    hass: HomeAssistant, entity_id: str, helpers: Mapping[str, list[str]]
) -> bool:
    """Return whether the sensor is PowerCalc's, or an integral of PowerCalc's power.

    Adding an estimate up over time gives an estimate, never a measurement.
    """
    if is_powercalc(hass, entity_id):
        return True

    source = integral_source_of(hass, entity_id, helpers=helpers)
    return source is not None and is_powercalc(hass, source)


@callback
def async_read_energy(
    hass: HomeAssistant, model: Model, preferences: Mapping[str, Any]
) -> EnergyMap:
    """Read what measures power and energy, and how the settings count it."""
    set_up = _set_up(preferences)
    meters = _meters(model, preferences) if set_up else {}
    sources = _sources(model, preferences) if set_up else []

    counted = {meter.energy for meter in meters.values()} | {
        meter.power for meter in meters.values() if meter.power
    }
    of_sources = _named_by_sources(sources)
    helpers = integral_helpers(hass)

    sensors: dict[str, EnergySensor] = {}
    for entity_id, (kind, statistics) in sorted(_async_measuring(hass).items()):
        device_id, area_id = _place(model, entity_id)
        sensors[entity_id] = EnergySensor(
            entity_id=entity_id,
            kind=kind,
            device_id=device_id,
            area_id=area_id,
            counted=entity_id in counted,
            source=entity_id in of_sources,
            statistics=statistics,
            estimated=_is_estimate(hass, entity_id, helpers),
        )

    return EnergyMap(
        set_up=set_up,
        sources=tuple(sources),
        meters=meters,
        sensors=sensors,
        its_power={
            device_id: _its_power(found, counted)
            for device_id, found in _by_device(sensors, KIND_POWER).items()
        },
        its_energy={
            device_id: tuple(found)
            for device_id, found in _by_device(sensors, KIND_ENERGY).items()
        },
        twin_of={
            device_id: device.twin_of
            for device_id, device in model.devices.items()
            if device.twin_of is not None
        },
    )


def _by_device(sensors: Mapping[str, EnergySensor], kind: str) -> dict[str, list[str]]:
    """Return the sensors that measure one thing, by the device they are on."""
    found: dict[str, list[str]] = defaultdict(list)
    for sensor in sensors.values():
        if sensor.kind == kind and sensor.device_id is not None:
            found[sensor.device_id].append(sensor.entity_id)
    return found


def _named_by_sources(sources: Iterable[EnergySource]) -> set[str]:
    """Return every power and energy sensor the sources name."""
    named: set[str] = set()
    for source in sources:
        named.update(source.energy.values())
        named.update(source.power_flows.values())
        named.update(source.power_from)
        if source.power:
            named.add(source.power)
    return named


def _its_power(power_sensors: list[str], counted: set[str]) -> tuple[str, ...]:
    """Return what a device shows as its power, out of its power sensors.

    The ones the energy settings count. When they count none: all of them,
    which for most devices is the only one.
    """
    in_settings = [entity_id for entity_id in power_sensors if entity_id in counted]
    return tuple(in_settings or power_sensors)


def energy_answer(energy: EnergyMap) -> dict[str, Any]:
    """Return the map the way the websocket command sends it."""
    return {
        "set_up": energy.set_up,
        "sources": [
            {
                "type": source.type,
                "name": source.name,
                "power": source.power,
                "power_flows": source.power_flows,
                "energy": source.energy,
                "device": source.device_id,
                "area": source.area_id,
            }
            for source in energy.sources
        ],
        "meters": [
            {
                "energy": meter.energy,
                "power": meter.power,
                "name": meter.name,
                "included_in": meter.included_in,
                "energy_only": meter.power is None,
                "minus_now": _parts_power(energy, meter.energy),
                "device": meter.device_id,
                "area": meter.area_id,
            }
            for meter in energy.meters.values()
        ],
        "sensors": [
            {
                "entity_id": sensor.entity_id,
                "kind": sensor.kind,
                "device": sensor.device_id,
                "area": sensor.area_id,
                "counted": sensor.counted,
                "source": sensor.source,
                "statistics": sensor.statistics,
                "estimated": sensor.estimated,
            }
            for sensor in energy.sensors.values()
        ],
        "devices": {
            device_id: {
                "its_power": list(energy.its_power.get(device_id, ())),
                "energy": list(energy.its_energy.get(device_id, ())),
            }
            for device_id in sorted(energy.its_power.keys() | energy.its_energy.keys())
        },
    }


def estimated_devices(energy: EnergyMap, kind: str) -> frozenset[str]:
    """Return the devices whose number is PowerCalc's, by the device they stand for.

    By the sensors the number comes from, never by the device alone: a
    device with a real plug and a PowerCalc sensor is measured when the
    plug is what counts. Of the kind asked, the ones the energy settings
    count: one estimate among them makes the number one, as a sum with an
    estimate in it is no measurement. When they count none of that kind,
    only all of them being PowerCalc's does: a real meter beside measures
    it. A device without one of that kind goes by the other kind the same
    way, like a plug with power only on Today. A source's sensor gives or
    takes, it is never a device's number.

    The panel tells it the same way (`estimatedDevices`).
    """
    sensors_of: dict[str, list[EnergySensor]] = defaultdict(list)
    for sensor in energy.sensors.values():
        if sensor.device_id is not None and not sensor.source:
            sensors_of[energy.stands_for(sensor.device_id)].append(sensor)

    other = KIND_ENERGY if kind == KIND_POWER else KIND_POWER
    found: set[str] = set()
    for device_id, sensors in sensors_of.items():
        for wanted in (kind, other):
            of_kind = [sensor for sensor in sensors if sensor.kind == wanted]
            if not of_kind:
                continue

            counted = [sensor for sensor in of_kind if sensor.counted]
            if (
                any(sensor.estimated for sensor in counted)
                if counted
                else all(sensor.estimated for sensor in of_kind)
            ):
                found.add(device_id)
            break
    return frozenset(found)


def _parts_power(energy: EnergyMap, meter_id: str) -> list[str]:
    """Return the power sensors of the meters that count inside this one now."""
    return [
        part.power
        for part in energy.meters.values()
        if part.part_of_now == meter_id and part.power
    ]


# Adding it up.


@dataclass(slots=True)
class HomeFlows:
    """What went in and out of the home, in one unit, for `home_use`.

    None is a meter the energy settings do not have, which is not the same
    as one that measured nothing.
    """

    from_grid: float | None = None
    to_grid: float | None = None
    solar: float | None = None
    from_battery: float = 0.0
    to_battery: float = 0.0
    #: The flows of batteries measured per direction, by the energy
    #: dashboard's name of each. None when no battery is.
    measured: dict[str, float] | None = None
    #: What a home meter measured, which then is the answer.
    home: float | None = None


def home_use(flows: HomeFlows, *, signed: bool = False) -> float:
    """Return what the home used, the way the energy dashboard works it out.

    The same sum as the frontend's `computeConsumptionSingle`: what came
    from the grid, the sun and the batteries, minus what went to the grid
    and into the batteries. A home meter, when there is one, is the answer.
    A battery flow over a meter the settings do not have stays out.

    Never below zero, unless `signed`: the energy view adds up each period
    of a day as it is, below zero too (`energy.ts:2237`). A home meter is
    never below zero.
    """
    if flows.home is not None:
        return max(flows.home, 0.0)

    from_grid = max(flows.from_grid or 0.0, 0.0)
    to_grid = max(flows.to_grid or 0.0, 0.0)
    solar = max(flows.solar or 0.0, 0.0)
    from_battery = max(flows.from_battery, 0.0)
    to_battery = max(flows.to_battery, 0.0)

    if (measured := flows.measured) is not None:
        flow = {
            key: max(measured.get(key, 0.0), 0.0) for key in _BATTERY_FLOWS.values()
        }
        to_battery += (
            flow["grid_to_battery"] if flows.from_grid is not None else 0.0
        ) + (flow["solar_to_battery"] if flows.solar is not None else 0.0)
        from_battery += flow["battery_to_home"] + (
            flow["battery_to_grid"] if flows.to_grid is not None else 0.0
        )

    used = from_grid + solar + from_battery - to_grid - to_battery
    return used if signed else max(used, 0.0)


@dataclass(slots=True)
class Added:
    """A sum of meters, and whether one of them had nothing to give."""

    value: float = 0.0
    at_least: bool = False
    #: The parts of a meter in it measured more than the meter did.
    parts_over: bool = False
    #: One of them gave a number.
    known: bool = False

    def add(self, value: float | None) -> None:
        """Add a value; one that is not there makes the sum a lower bound."""
        if value is None:
            self.at_least = True
        else:
            self.value += value
            self.known = True

    def rounded(self, digits: int) -> float | None:
        """Return the sum for an answer, None when not one meter gave a number.

        At least nothing is not 0: it is not known.
        """
        if not self.known and self.at_least:
            return None
        return round(self.value, digits)


@dataclass(slots=True)
class Placed:
    """What the meters place: in each room, and in all."""

    #: The rest of each meter: what it measured minus its parts.
    rests: dict[str, float | None]
    #: By area, None for the meters in no room.
    rooms: dict[str | None, Added]
    #: What the meters at the top add up to, which is what the energy
    #: dashboard counts.
    total: Added
    #: The meters whose parts measured more than they did. Their rest is
    #: zero, so the rooms add up to more than `total`.
    parts_over: set[str] = field(default_factory=set)


def place(
    meters: Iterable[Meter],
    values: Mapping[str, float | None],
    part_of: Mapping[str, str | None],
) -> Placed:
    """Place what each meter measured in its room, each part once.

    `values` holds what each meter that takes part measured, None for one
    that had nothing to give, like one that is unavailable. `part_of` holds
    the meter each counts inside. A room gets the rest of each of its
    meters, so a part counts in its own room and only the rest at its
    parent. A rest below zero, from parts measured a moment apart, is zero,
    and the meter and its room say `parts_over`: the rooms then add up to
    more than the total.

    A part with nothing to give leaves its own room short, so that room
    says "at least". Its parent's rest is not known then: whatever the part
    used is in it. So the parent's room says "at least" over what it knows,
    never a number that may be too high. The total stays right: it is the
    meters at the top.
    """
    taking_part = [meter for meter in meters if meter.energy in values]
    inside: dict[str, Added] = defaultdict(Added)
    total = Added()
    for meter in taking_part:
        value = values[meter.energy]
        if (parent := part_of.get(meter.energy)) is None:
            total.add(value)
            continue
        inside[parent].add(value)
        if value is not None:
            _also_off_above(inside, values, part_of, parent, value)

    rests: dict[str, float | None] = {}
    rooms: dict[str | None, Added] = defaultdict(Added)
    parts_over: set[str] = set()
    for meter in taking_part:
        value = values[meter.energy]
        parts = inside.get(meter.energy, Added())
        rest = (
            None if value is None or parts.at_least else max(value - parts.value, 0.0)
        )
        rests[meter.energy] = rest
        rooms[meter.area_id].add(rest)
        if value is not None and parts.value > value:
            parts_over.add(meter.energy)
            rooms[meter.area_id].parts_over = True

    return Placed(rests=rests, rooms=dict(rooms), total=total, parts_over=parts_over)


def _also_off_above(
    inside: dict[str, Added],
    values: Mapping[str, float | None],
    part_of: Mapping[str, str | None],
    parent: str,
    value: float,
) -> None:
    """Take a part off the meters above a parent that has no number.

    What the part measured is in its parent, and so in the parent's parent:
    with the parent's number missing, it comes off the nearest one above
    that has a number. Else the part counts twice, in its own room and in
    that meter's rest.
    """
    seen = {parent}
    while values.get(parent, 0.0) is None:
        if (parent := part_of.get(parent)) is None or parent in seen:
            return
        seen.add(parent)
        inside[parent].value += value


def power_in_watts(state: State | None) -> float | None:
    """Return the power a sensor measures now in W, None when it says none.

    Unavailable, unknown or not a number is no power at all, not 0 W, and
    so is nan or inf: those would make every sum they are in nan or inf. The
    unit is on the state, and Home Assistant's own converter brings kW and
    mW to W.
    """
    if state is None:
        return None
    try:
        value = float(state.state)
    except ValueError:
        return None
    if not math.isfinite(value):
        return None
    unit = state.attributes.get(ATTR_UNIT_OF_MEASUREMENT)
    if unit not in PowerConverter.VALID_UNITS:
        return None
    return PowerConverter.convert(value, unit, UnitOfPower.WATT)


@dataclass(slots=True)
class PowerNow:
    """What the home uses right now, placed in its rooms."""

    #: None when the energy settings have no power to tell it by.
    home: float | None
    #: The power sensors of the sources that had no number, counted as 0
    #: the way the energy dashboard counts them.
    home_missing: list[str]
    placed: Placed
    #: The power of each power sensor, in W, None when it says none.
    watts: dict[str, float | None]


# The parts of what the home used that are enough to tell it by, once one of
# them has a real number. A battery alone is not: it only moves what came
# from elsewhere.
TELLING_PARTS: Final = frozenset({"home", "from_grid", "to_grid", "solar"})


def home_flows(parts: Iterable[tuple[str, float | None]]) -> HomeFlows | None:
    """Return the flows of the home from its parts, None without enough of them.

    A part is what a source played in what the home used, with its value:
    `from_grid`, `to_grid`, `solar`, `from_battery`, `to_battery`, `home`,
    a battery flow measured per direction, or `battery_net` for a battery
    whose power is one number, discharging positive. Batteries add up first,
    and only their sum says which way it went.

    A value of None is a meter without a number: it counts as 0, the way
    the energy dashboard counts it. But when not one grid, sun or home meter
    has a real number, the home is not known, where the energy dashboard
    says 0. That is the one place X-ray says less than it: a home whose
    meters say nothing does not use nothing.
    """
    parts = list(parts)
    if not any(part in TELLING_PARTS and value is not None for part, value in parts):
        return None
    return flows_of(parts)


def flows_of(parts: Iterable[tuple[str, float | None]]) -> HomeFlows:
    """Return the flows of the home from its parts, a value of None as 0."""
    totals: dict[str, float] = defaultdict(float)
    for part, value in parts:
        totals[part] += value or 0.0

    net = totals.get("battery_net", 0.0)
    measured = {
        flow: totals[flow] for flow in _BATTERY_FLOWS.values() if flow in totals
    }
    return HomeFlows(
        from_grid=totals.get("from_grid"),
        to_grid=totals.get("to_grid"),
        solar=totals.get("solar"),
        from_battery=totals.get("from_battery", 0.0) + max(net, 0.0),
        to_battery=totals.get("to_battery", 0.0) + max(-net, 0.0),
        measured=measured or None,
        home=totals.get("home"),
    )


def _power_parts(
    source: EnergySource, watts: Mapping[str, float | None], missing: list[str]
) -> list[tuple[str, float | None]]:
    """Return the parts a source plays in the home's power now.

    The way the energy dashboard's power Sankey reads them: positive grid
    power comes in and negative goes out, only what the sun makes counts,
    and a battery measured per direction is read per direction. A power
    sensor without a number is None, which counts as 0 as it does there
    (`hui-power-sankey-card.ts:831`), and goes into `missing`. A home meter
    without one is left out: then the sources add up to what the home uses.
    """

    def _read(entity_id: str) -> float | None:
        if (value := watts.get(entity_id)) is None:
            missing.append(entity_id)
        return value

    if source.type == SOURCE_BATTERY and source.power_flows:
        return [
            (flow, max(_read(entity_id) or 0.0, 0.0))
            for flow, entity_id in source.power_flows.items()
        ]
    if not source.power:
        return []
    value = _read(source.power)
    if value is None and source.type == SOURCE_HOME:
        return []
    return _signed_parts(source.type, value)


def _signed_parts(kind: str, value: float | None) -> list[tuple[str, float | None]]:
    """Return the parts one power number of a source plays, by its sign.

    Without a number, the same parts, with none.
    """
    if value is None:
        return [(part, None) for part, _ in _signed_parts(kind, 0.0)]
    if kind == SOURCE_GRID:
        return [("from_grid", max(value, 0.0)), ("to_grid", max(-value, 0.0))]
    if kind == SOURCE_SOLAR:
        return [("solar", max(value, 0.0))]
    if kind == SOURCE_BATTERY:
        return [("battery_net", value)]
    return [("home", value)]


@callback
def _async_home_power(
    hass: HomeAssistant, sources: Iterable[EnergySource]
) -> tuple[float | None, list[str]]:
    """Return what the home uses now, the energy dashboard's way.

    And the power sensors of the sources that had no number, counted as 0.
    None when no power of the grid, the sun or a home meter tells it, or
    none of those has a number.
    """
    parts: list[tuple[str, float | None]] = []
    missing: list[str] = []
    for source in sources:
        entity_ids = [source.power, *source.power_flows.values()]
        watts = {
            entity_id: power_in_watts(hass.states.get(entity_id))
            for entity_id in entity_ids
            if entity_id
        }
        parts.extend(_power_parts(source, watts, missing))
    if (flows := home_flows(parts)) is None:
        return None, missing
    return home_use(flows), missing


@callback
def async_power_now(hass: HomeAssistant, energy: EnergyMap) -> PowerNow:
    """Return what the home and each room use right now, from the states."""
    watts = {
        sensor.entity_id: power_in_watts(hass.states.get(sensor.entity_id))
        for sensor in energy.sensors.values()
        if sensor.kind == KIND_POWER
    }
    meters = energy.meters.values()
    values = {
        meter.energy: power_in_watts(hass.states.get(meter.power))
        for meter in meters
        if meter.power
    }
    home, home_missing = (
        _async_home_power(hass, energy.sources) if energy.set_up else (None, [])
    )
    return PowerNow(
        home=home,
        home_missing=home_missing,
        placed=place(
            meters, values, {meter.energy: meter.part_of_now for meter in meters}
        ),
        watts=watts,
    )


@dataclass(slots=True)
class EnergyToday:
    """What the home and its meters used since midnight, from statistics."""

    #: Local midnight.
    since: datetime
    #: The end of the last statistics compiled, None when none are yet.
    until: datetime | None
    #: The recorder could be asked. Without, nothing is known.
    statistics: bool
    #: By statistic ID, in kWh, None for one without statistics today.
    kwh: dict[str, float | None]
    home: float | None
    #: The statistics of the sources without a row today, counted as 0.
    home_missing: list[str]
    placed: Placed


def changes_since(
    hass: HomeAssistant, statistic_ids: set[str], since: datetime, now: datetime
) -> tuple[dict[str, dict[Span, float]], datetime | None]:
    """Return how much each statistic went up since `since`, and up to when.

    By statistic, what it went up in each row, by the start and end of the
    row as timestamps. Hours first, then the five minutes after the last
    hour compiled: the hour going on now is compiled only once it is over,
    five minutes are compiled every five minutes. Run in the recorder's
    threads.

    Both from the first hour of statistics at or after `since`. In a time
    zone a half hour off the hour, that leaves the first half hour out, the
    way the energy dashboard's day does. The five minutes leave it out too:
    else they count it until its hour is compiled, and today goes down.
    """
    first_hour = first_hour_from(since)
    # Up to now: an imported row from later is not used yet.
    hours = statistics_during_period(
        hass, first_hour, now, statistic_ids, "hour", IN_KWH, {"change"}
    )
    recent = max(
        first_hour,
        now.replace(minute=0, second=0, microsecond=0) - timedelta(hours=1),
    )
    fives = statistics_during_period(
        hass, recent, now, statistic_ids, "5minute", IN_KWH, {"change"}
    )

    periods: dict[str, dict[Span, float]] = {}
    until: float | None = None
    for statistic_id in statistic_ids:
        rows = _rows_of(
            hours.get(statistic_id, []), fives.get(statistic_id, []), first_hour, now
        )
        if not rows:
            continue
        periods[statistic_id] = {
            (row["start"], row["end"]): row["change"] for row in rows
        }
        last = max(row["end"] for row in rows)
        until = last if until is None else max(until, last)

    return periods, None if until is None else dt_util.utc_from_timestamp(until)


def _rows_of(
    hours: Iterable[Mapping[str, Any]],
    fives: Iterable[Mapping[str, Any]],
    first_hour: datetime,
    now: datetime,
) -> list[Mapping[str, Any]]:
    """Return the rows of one statistic: its hours, then five minutes after.

    A row without a change, of a statistic without a sum, is no row: not
    0 kWh, and not how far the statistics go. Neither is a row not over
    yet: the recorder picks rows by their start, and an import can write
    the hour going on. Its five minutes say it instead.
    """
    over = now.timestamp()
    rows = [row for row in hours if _has_change(row) and row["end"] <= over]
    last_hour = max((row["end"] for row in rows), default=first_hour.timestamp())
    return [
        *rows,
        *(
            row
            for row in fives
            if row["start"] >= last_hour and row["end"] <= over and _has_change(row)
        ),
    ]


def first_hour_from(moment: datetime) -> datetime:
    """Return the first whole hour, in UTC like statistics, at or after a moment."""
    # Compared in UTC: a local time in an hour that repeats is never equal to
    # another time zone's, even at the same moment.
    in_utc = dt_util.as_utc(moment)
    hour = in_utc.replace(minute=0, second=0, microsecond=0)
    return hour if hour == in_utc else hour + timedelta(hours=1)


def _has_change(row: Mapping[str, Any]) -> bool:
    """Return whether a statistics row says how much it went up."""
    return row.get("change") is not None


def today_asks(energy: EnergyMap) -> set[str]:
    """Return the statistics a question about today asks for.

    The meters, the energy of the sources, and the energy sensors with
    statistics that are not in the energy settings, which are shown and not
    added up.
    """
    asks = {meter.energy for meter in energy.meters.values()}
    for source in energy.sources:
        asks.update(source.energy.values())
    asks.update(
        sensor.entity_id
        for sensor in energy.sensors.values()
        if sensor.kind == KIND_ENERGY and sensor.statistics
    )
    return asks


def home_today(
    sources: Iterable[EnergySource], periods: Mapping[str, Mapping[Span, float]]
) -> tuple[float | None, list[str]]:
    """Return what the home used today, the energy dashboard's way.

    Period by period, then added up, like the energy view
    (`energy.ts:2154` to `:2186`): a source without a row in a period
    counts as 0 there, and a home meter is the answer in the periods it has
    a row for, the sources in the others. And the statistics of the sources
    without a row today. None when no grid, sun or home meter tells it, or
    none of those has a row today.

    A period is an hour, the hour going on too: its five minutes so far
    are added up first, to what its hour will say once it is compiled. So
    today never goes down when an hour compiles, not even for a meter that
    went down inside that hour, and one statistic's hour can be compiled
    while another has only its five minutes so far.
    """
    parts = [
        (part, statistic_id)
        for source in sources
        for part, statistic_id in source.energy.items()
    ]
    missing = [
        statistic_id for _part, statistic_id in parts if statistic_id not in periods
    ]
    told = any(
        part in TELLING_PARTS and statistic_id in periods
        for part, statistic_id in parts
    )
    if not told:
        return None, missing

    used = 0.0
    for in_period in _periods_of(
        {statistic_id for _part, statistic_id in parts}, periods
    ):
        used += home_use(
            flows_of(
                (part, in_period.get(statistic_id))
                for part, statistic_id in parts
                if part != "home" or statistic_id in in_period
            ),
            signed=True,
        )
    # A period below zero counts as it is, like the energy view adds them
    # up (`energy.ts:2237`). Only the day as a whole is never below zero.
    return max(used, 0.0), missing


def _periods_of(
    statistic_ids: set[str], periods: Mapping[str, Mapping[Span, float]]
) -> list[dict[str, float]]:
    """Return, hour by hour, what each statistic with a row there went up.

    By the hour the rows fall in: the hour itself, or its five minutes so
    far, added up.
    """
    by_hour: dict[float, dict[str, float]] = defaultdict(lambda: defaultdict(float))
    for statistic_id in statistic_ids:
        for (start, _end), change in periods.get(statistic_id, {}).items():
            by_hour[start - start % AN_HOUR][statistic_id] += change
    return list(by_hour.values())


async def async_energy_today(hass: HomeAssistant, energy: EnergyMap) -> EnergyToday:
    """Return what was used since midnight, asking the recorder once.

    A recorder that cannot answer, busy migrating or too slow, leaves
    `statistics` false and every number unknown.
    """
    now = dt_util.utcnow()
    since = dt_util.start_of_local_day()
    asks = today_asks(energy)
    periods: dict[str, dict[Span, float]] = {}
    until: datetime | None = None
    statistics = recorder_can_answer(hass)
    if statistics and asks:
        try:
            periods, until = await async_ask_in_time(
                hass, changes_since, hass, asks, since, now
            )
        except RecorderDidNotAnswer:
            statistics = False

    kwh = {
        statistic_id: sum(periods[statistic_id].values())
        if statistic_id in periods
        else None
        for statistic_id in asks
    }
    meters = energy.meters.values()
    # Nothing compiled today yet is not a home that used nothing: then no
    # source has a row, and the home is not known.
    home, home_missing = (
        home_today(energy.sources, periods)
        if energy.set_up and statistics
        else (None, [])
    )
    return EnergyToday(
        since=since,
        until=until,
        statistics=statistics,
        kwh=kwh,
        home=home,
        home_missing=home_missing,
        placed=place(
            meters,
            {meter.energy: kwh.get(meter.energy) for meter in meters},
            {meter.energy: meter.part_of_today for meter in meters},
        ),
    )


def covered_on_its_device(
    energy: EnergyMap,
    meter: Meter,
    part_of: Callable[[Meter], str | None],
    known: Callable[[Meter], bool],
    device_of: Callable[[Meter], str | None],
) -> bool:
    """Return whether a meter above, on the same device, already measured it.

    Like a power strip measuring in all and per outlet: what the device used
    is the strip's, not the strip's and its outlets'. Only a meter above
    that has a number covers it. `device_of` says which device a meter
    counts on: that of its energy for today, of its power for now.
    """
    seen = {meter.energy}
    parent = part_of(meter)
    while parent is not None and parent not in seen:
        seen.add(parent)
        if (up := energy.meters.get(parent)) is None:
            return False
        if device_of(up) == device_of(meter) and known(up):
            return True
        parent = part_of(up)
    return False


@dataclass(slots=True)
class DeviceNow:
    """What one device uses right now, by what the energy settings count."""

    value: float
    #: One of its counted sensors has no number: the value is a lower bound.
    at_least: bool
    #: The name the energy settings give it, when one named meter counts it.
    name: str | None


def _covers_now(
    energy: EnergyMap, watts: Mapping[str, float | None], meter: Meter
) -> bool:
    """Return whether a meter above has a number now to cover what it holds.

    A source's sensor gives or takes: it covers nothing.
    """
    return (
        meter.power is not None
        and watts.get(meter.power) is not None
        and not of_a_source(energy, meter.power)
    )


def of_a_source(energy: EnergyMap, statistic_id: str) -> bool:
    """Return whether a sensor or statistic is a source's: it never uses.

    By what the sources name too, not only by the sensors read: a disabled
    entity or an external statistic is a source's all the same.
    """
    sensor = energy.sensors.get(statistic_id)
    return (sensor is not None and sensor.source) or statistic_id in (
        _named_by_sources(energy.sources)
    )


def devices_now(
    energy: EnergyMap, watts: Mapping[str, float | None]
) -> dict[str, DeviceNow]:
    """Return what each device uses right now, by the device it stands for.

    The energy settings are leading: only a power sensor they count as a
    device's consumption uses anything. A sensor of power is not always
    electricity used: it can be a stove's heat, a phase of the grid meter,
    or a solar string. So a sensor they do not count is never a user, and
    without energy settings nothing is. A sensor of a source gives or
    takes, it never uses. Twins are one device, and a meter that a meter
    above on its device covers counts once. The panel does the same
    (`devicesNow`), from the same cases.
    """
    if not energy.set_up:
        return {}

    meters_on: dict[str, list[Meter]] = defaultdict(list)
    for meter in energy.meters.values():
        if meter.power:
            meters_on[meter.power].append(meter)

    def device_of(entity_id: str | None) -> str | None:
        sensor = energy.sensors.get(entity_id or "")
        if sensor is None or sensor.device_id is None:
            return None
        return energy.stands_for(sensor.device_id)

    def covered(meters: list[Meter]) -> bool:
        # A power sensor can be the power of more than one meter, like a
        # meter and its tariff meter: covered only when every one of them is.
        return bool(meters) and all(
            covered_on_its_device(
                energy,
                meter,
                lambda up: up.part_of_now,
                lambda up: _covers_now(energy, watts, up),
                lambda up: device_of(up.power),
            )
            for meter in meters
        )

    sensors_of: dict[str, list[str]] = defaultdict(list)
    for device_id, its_power in energy.its_power.items():
        sensors_of[energy.stands_for(device_id)].extend(its_power)

    found: dict[str, DeviceNow] = {}
    for device_id, its_power in sensors_of.items():
        adding = [
            entity_id
            for entity_id in its_power
            if (sensor := energy.sensors.get(entity_id)) is not None
            and sensor.counted
            and not sensor.source
            and not covered(meters_on.get(entity_id, []))
        ]
        values = [watts.get(entity_id) for entity_id in adding]
        known = [value for value in values if value is not None]
        if not known:
            continue

        # A channel of a meter that holds more, like the heat pump on the
        # grid meter, goes by the name the settings give it.
        # Only what adds: a tariff meter that its meter covers names nothing.
        names = [
            meter.name
            for entity_id in adding
            for meter in meters_on[entity_id]
            if not covered([meter])
        ]
        found[device_id] = DeviceNow(
            value=sum(known),
            at_least=len(known) < len(values),
            name=names[0] if len(names) == 1 else None,
        )
    return found


def _rounded(value: float | None, digits: int) -> float | None:
    """Return a value rounded for an answer, None as it is."""
    return None if value is None else round(value, digits)


def today_answer(energy: EnergyMap, today: EnergyToday) -> dict[str, Any]:
    """Return what was used today the way the websocket command sends it.

    The devices by the device they stand for: twins are one thing, so a
    meter on one twin covers a part on the other. A meter of a source's
    statistic, like the grid set up as a device too, uses nothing and
    covers nothing, the way it does now (`devices_now`).
    """
    placed = today.placed

    def device_of(meter: Meter) -> str | None:
        return None if meter.device_id is None else energy.stands_for(meter.device_id)

    devices: dict[str, Added] = defaultdict(Added)
    names: dict[str, list[str | None]] = defaultdict(list)
    for meter in energy.meters.values():
        if (
            (device_id := device_of(meter)) is None
            or of_a_source(energy, meter.energy)
            or covered_on_its_device(
                energy,
                meter,
                lambda up: up.part_of_today,
                lambda up: (
                    today.kwh.get(up.energy) is not None
                    and not of_a_source(energy, up.energy)
                ),
                device_of,
            )
        ):
            continue
        devices[device_id].add(today.kwh.get(meter.energy))
        names[device_id].append(meter.name)

    return {
        "set_up": energy.set_up,
        "statistics": today.statistics,
        "since": today.since.isoformat(),
        "until": today.until.isoformat() if today.until else None,
        "home": _rounded(today.home, 3),
        "home_missing": sorted(today.home_missing),
        **_totals(
            today.home,
            placed,
            adds_up=energy.set_up and today.statistics,
            digits=3,
        ),
        "meters": {
            meter.energy: {
                "kwh": _rounded(today.kwh.get(meter.energy), 3),
                "rest": _rounded(placed.rests.get(meter.energy), 3),
                "parts_over": meter.energy in placed.parts_over,
            }
            for meter in energy.meters.values()
        },
        "areas": _rooms(placed, 3),
        "devices": {
            device_id: {
                "kwh": added.rounded(3),
                "at_least": added.at_least,
                # One named meter, like a channel of a meter that holds
                # more: the name the settings give it.
                "name": names[device_id][0] if len(names[device_id]) == 1 else None,
            }
            for device_id, added in sorted(devices.items())
        },
        "sensors": {
            sensor.entity_id: _rounded(today.kwh.get(sensor.entity_id), 3)
            for sensor in energy.sensors.values()
            if sensor.kind == KIND_ENERGY and not sensor.counted and not sensor.source
        },
    }


def _totals(
    home: float | None, placed: Placed, *, adds_up: bool, digits: int
) -> dict[str, Any]:
    """Return what the meters place, and what is left that they do not.

    What is not placed is never below zero. When the meters place more than
    the home used, `over` says so: measured a moment apart, or a meter the
    grid does not feed, like one behind a battery of its own. When not one
    meter has a number, what they place is not known: null, never 0.
    """
    if not adds_up:
        return {
            "placed": None,
            "placed_at_least": False,
            "not_placed": None,
            "over": False,
        }
    total = placed.total
    # Not one meter with a number places nothing that is known.
    placed_in_all = total.rounded(digits)
    not_placed = (
        None
        if home is None or placed_in_all is None
        else round(max(home - total.value, 0.0), digits)
    )
    return {
        "placed": placed_in_all,
        "placed_at_least": total.at_least,
        "not_placed": not_placed,
        "over": home is not None and total.value > home,
    }


def _rooms(placed: Placed, digits: int) -> list[dict[str, Any]]:
    """Return what each room's meters place, the rooms by ID, no room first."""
    return [
        {
            "area": area_id,
            "value": added.rounded(digits),
            "at_least": added.at_least,
            "parts_over": added.parts_over,
        }
        for area_id, added in sorted(
            placed.rooms.items(), key=lambda item: (item[0] is not None, item[0])
        )
    ]


def power_answer(power: PowerNow, *, set_up: bool) -> dict[str, Any]:
    """Return what the home uses now, in W, the way a tool reads it."""
    return {
        "home": _rounded(power.home, 1),
        "home_missing": sorted(power.home_missing),
        **_totals(power.home, power.placed, adds_up=set_up, digits=1),
        "areas": _rooms(power.placed, 1),
    }


# Following it.


class XrayEnergy:
    """What measures power and energy, followed from the first ask, for ticks.

    Read again at every ask: it is cheap, made from the model of the home,
    the energy settings and the states. Following is only for the tick, so a
    page that shows it hears a moment later that it may have changed.

    Only the registries and the energy settings are followed, never the
    states. So a sensor that is only a state, like one from YAML without a
    unique ID, comes and goes without a tick: it shows at the next ask. That
    is on purpose. Hearing it would mean hearing every state change, and a
    value never ticks.
    """

    def __init__(self, hass: HomeAssistant) -> None:
        """Get ready, without following anything yet."""
        self.hass = hass
        self._unsubscribe: list[CALLBACK_TYPE] = []
        self._following_settings = False
        # What the last answer named, and where, to tell a change that
        # matters from one that does not.
        self._named: set[str] = set()
        self._areas: dict[str, str | None] = {}
        # By device, the devices with sensors whose room comes from it.
        self._leans_on: dict[str, set[str]] = {}

    @callback
    def async_start(self) -> None:
        """Follow the registries, for sensors that come, go or move."""
        bus = self.hass.bus
        self._unsubscribe = [
            async_dispatcher_connect(
                self.hass, SIGNAL_ENERGY_SETTINGS_SAVED, self._async_settings_saved
            ),
            bus.async_listen(
                er.EVENT_ENTITY_REGISTRY_UPDATED, self._async_entity_changed
            ),
            bus.async_listen(
                dr.EVENT_DEVICE_REGISTRY_UPDATED, self._async_device_changed
            ),
        ]

    @callback
    def async_stop(self) -> None:
        """Stop following, for Spook going."""
        for unsubscribe in self._unsubscribe:
            unsubscribe()
        self._unsubscribe = []
        if self.hass.data.get(DATA_XRAY_ENERGY) is self:
            del self.hass.data[DATA_XRAY_ENERGY]

    async def async_map(self) -> EnergyMap:
        """Return what measures power and energy now, and remember what it named."""
        if (
            not self._following_settings
            and ENERGY_DOMAIN in self.hass.config.components
        ):
            try:
                await async_follow_energy_settings(self.hass)
            except HomeAssistantError:
                pass
            else:
                self._following_settings = True

        preferences = await async_energy_settings(self.hass)
        model = await async_get_xray(self.hass).async_index()
        energy = async_read_energy(self.hass, model, preferences)
        self._named = set(energy.named)
        self._areas = {
            sensor.entity_id: sensor.area_id for sensor in energy.sensors.values()
        }
        # The devices of what measures, and of what the energy settings
        # count, like a meter whose sensor is disabled: its room is still
        # its device's.
        self._leans_on = _rooms_lean_on(
            model,
            {
                device_id
                for device_id in (
                    *(sensor.device_id for sensor in energy.sensors.values()),
                    *(meter.device_id for meter in energy.meters.values()),
                    *(source.device_id for source in energy.sources),
                )
                if device_id is not None
            },
        )
        return energy

    @callback
    def _async_tick(self, areas: Iterable[str | None]) -> None:
        """Tick in a moment, on the subscription of X-ray."""
        async_get_xray(self.hass).async_note_energy_changed(areas)

    @callback
    def _async_settings_saved(self) -> None:
        """Tick: what the energy settings count may have changed anywhere."""
        self._async_tick(())

    @callback
    def _async_entity_changed(
        self, event: Event[er.EventEntityRegistryUpdatedData]
    ) -> None:
        """Tick for a power or energy sensor that came, went or moved.

        Or one the last answer named that changed, like a meter renamed, and
        a sensor that became one or stopped being one.
        """
        data = event.data
        entity_id = data["entity_id"]
        old_entity_id = (
            data.get("old_entity_id") if data["action"] == "update" else None
        )
        entry = er.async_get(self.hass).async_get(entity_id)
        matters = entity_id in self._named or old_entity_id in self._named
        # Its state too: a device class given with customize is only there.
        state = self.hass.states.get(entity_id)
        if entry is not None and _kind_of(entry, state) is not None:
            matters = True

        if data["action"] == "update":
            changes = data["changes"]
            if old_entity_id is None and _ENTITY_FIELDS.isdisjoint(changes):
                return
            if entry is not None and _kind_before(entry, changes) is not None:
                matters = True
        if not matters:
            return

        areas = {self._areas.get(entity_id), self._areas.get(old_entity_id or "")}
        if entry is not None:
            # Remembered until the next ask, so it ticks when it goes again
            # before that.
            area_now = _async_area_now(self.hass, entry)
            self._named.add(entity_id)
            self._areas[entity_id] = area_now
            areas.add(area_now)
            self._async_lean_on_now(entry.device_id)
        self._async_tick(areas)

    @callback
    def _async_lean_on_now(self, device_id: str | None) -> None:
        """Remember until the next ask where a sensor's device takes its room.

        From itself, and from the device it is part of. A twin moving finds
        it through its connections.
        """
        if device_id is None:
            return
        self._leans_on.setdefault(device_id, set()).add(device_id)
        device = dr.async_get(self.hass).async_get(device_id)
        if (parent := getattr(device, "parent_device_id", None)) is not None:
            self._leans_on.setdefault(parent, set()).add(device_id)

    @callback
    def _async_device_changed(
        self, event: Event[dr.EventDeviceRegistryUpdatedData]
    ) -> None:
        """Tick for a device with a sensor that measures, moved or switched off.

        Or a device such a sensor is in the room of: its parent, or a device
        that is the same thing.
        """
        data = event.data
        changes = data["changes"] if data["action"] == "update" else {}
        twinning = makes_twins(changes)
        if (
            data["action"] == "update"
            and not twinning
            and _DEVICE_FIELDS.isdisjoint(changes)
        ):
            return
        device = dr.async_get(self.hass).async_get(data["device_id"])

        # A device that got another connection may be the same thing as one
        # with a sensor now, or stopped being it: then that one moved too.
        # So may one the last ask did not know as such, like one that came
        # since.
        # A child device has no connections of its own, so no twins.
        looks = twinning or data["device_id"] not in self._leans_on
        others = (
            async_twins(self.hass, device)
            if looks and isinstance(device, dr.DeviceEntry)
            else []
        )
        leaning = set(self._leans_on.get(data["device_id"], ()))
        for other in others:
            leaning |= self._leans_on.get(other.id, set())
        if not leaning:
            return

        areas: set[str | None] = {
            area_id
            for entity_id, area_id in self._areas.items()
            if (entry := er.async_get(self.hass).async_get(entity_id)) is not None
            and entry.device_id in leaning
        }
        areas.update(other.area_id for other in others)
        if device is not None:
            areas.add(device.area_id)
        # Remembered until the next ask: a twin that came since lets go of
        # the same devices again, and that ticks too.
        self._leans_on.setdefault(data["device_id"], set()).update(leaning)
        self._async_tick(areas)


def _rooms_lean_on(model: Model, devices: Iterable[str]) -> dict[str, set[str]]:
    """Return, by device, the devices given whose room comes from it.

    A device is in its own room, or else in that of its parent, or of a
    device that is the same thing (see `xray`). So moving one of those moves
    the sensors of the device too.
    """
    leans_on: dict[str, set[str]] = defaultdict(set)
    for device_id in devices:
        leans_on[device_id].add(device_id)
        if (device := model.devices.get(device_id)) is None:
            continue
        others = set(device.same_as)
        if (parent := model.devices.get(device.part_of or "")) is not None:
            others |= {parent.id, *parent.same_as}
        for other in others:
            leans_on[other].add(device_id)
    return dict(leans_on)


@callback
def _async_area_now(hass: HomeAssistant, entry: er.RegistryEntry) -> str | None:
    """Return the area of an entity now: its own, or else its device's.

    A child device without an area of its own is where its parent is.
    """
    if entry.area_id is not None or entry.device_id is None:
        return entry.area_id
    device = dr.async_get(hass).async_get(entry.device_id)
    return dr.async_get_effective_area_id(hass, device) if device is not None else None


@callback
def async_get_xray_energy(hass: HomeAssistant) -> XrayEnergy:
    """Return what measures power and energy, following it from the first ask.

    Stopped with Spook's tools, like the model of the home.
    """
    if (energy := hass.data.get(DATA_XRAY_ENERGY)) is None:
        energy = hass.data[DATA_XRAY_ENERGY] = XrayEnergy(hass)
        energy.async_start()
        async_on_put_away(hass, energy.async_stop)
    return energy
