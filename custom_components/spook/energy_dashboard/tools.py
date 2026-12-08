"""Spook - Your homie. What the tools about the energy dashboard share.

The energy dashboard draws from its preferences: the sources of the house,
and the devices that measure their own use. Home Assistant writes whatever
it is handed into them, and only complains afterwards, on the dashboard's
own settings page. These tools check first, with the energy dashboard's own
rules, and change the preferences one list at a time, keeping everything
that was in them. Kept here rather than in one of the tools, so none of
them imports another.
"""

from __future__ import annotations

import asyncio
from collections import defaultdict
import dataclasses
import functools
from typing import TYPE_CHECKING, Any, Final

import probatio

from homeassistant import config_entries
from homeassistant.components.energy.data import (
    DEVICE_CONSUMPTION_SCHEMA,
    ENERGY_SOURCE_SCHEMA,
    async_get_manager,
)

# The check the energy dashboard runs on each of its meters. Private, and
# used all the same: it is the only place its rules are written down, and a
# copy here would drift from them. Unchanged from 2026.11.0 to 2026.12.
from homeassistant.components.energy.validate import (
    ENERGY_UNIT_ERROR,
    ENERGY_USAGE_DEVICE_CLASSES,
    ENERGY_USAGE_UNITS,
    GAS_UNIT_ERROR,
    GAS_USAGE_DEVICE_CLASSES,
    GAS_USAGE_UNITS,
    WATER_UNIT_ERROR,
    WATER_USAGE_DEVICE_CLASSES,
    WATER_USAGE_UNITS,
    ValidationIssues,
    _async_validate_usage_stat,
)
from homeassistant.components.recorder import is_entity_recorded
from homeassistant.components.recorder.statistics import get_metadata
from homeassistant.components.sensor import (
    DOMAIN as SENSOR_DOMAIN,
    SensorDeviceClass,
    SensorStateClass,
)
from homeassistant.const import (
    ATTR_DEVICE_CLASS,
    ATTR_UNIT_OF_MEASUREMENT,
    STATE_UNAVAILABLE,
    UnitOfPower,
)
from homeassistant.core import split_entity_id, valid_entity_id
from homeassistant.data_entry_flow import FlowResultType, InvalidData
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import area_registry as ar, entity_registry as er
from homeassistant.helpers.entity_platform import async_get_platforms
from homeassistant.helpers.recorder import async_migration_in_progress
from homeassistant.util.hass_dict import HassKey

from ..house.matching import Wanted, area_id_of, plain_name
from ..llm_tools.base import error
from ..recorder_database.questions import RecorderDidNotAnswer, async_ask_in_time
from ..ui_helpers.sources import async_helper_sources

if TYPE_CHECKING:
    from collections.abc import Iterable, Mapping

    from homeassistant.core import HomeAssistant, State
    from homeassistant.helpers.llm import ToolResult

ENERGY_DOMAIN: Final = "energy"

# One integral helper made at a time: two calls for the same power sensor,
# close together, would otherwise both find none and both make one.
_MAKING: HassKey[asyncio.Lock] = HassKey("spook_energy_making")

# The integral helper, "Integral" in the helper dialog. By value: its own
# modules are only there to import once it is set up.
INTEGRATION_DOMAIN: Final = "integration"

# The utility meter helper. It counts another sensor up per cycle, and
# joins that sensor's device. By value, like the integral helper.
UTILITY_METER_DOMAIN: Final = "utility_meter"

# PowerCalc, a custom integration, estimates the power and energy of a
# device that measures neither. Its sensors sit on the device they estimate.
# Someone set it up for that device on purpose, so where PowerCalc has an
# energy sensor for a device, that is the one every energy tool picks.
ESTIMATE_PLATFORM: Final = "powercalc"

# The kinds of PowerCalc sensor that estimate, by the sensor type of their
# config entry: virtual power works power out from a model of the device,
# daily energy from a fixed amount a day. Real power integrates a measured
# power sensor, and a group sums others, which may measure. PowerCalc reads
# an entry without a sensor type as virtual power, and so does Spook.
_ESTIMATE_SENSOR_TYPES: Final = frozenset({"virtual_power", "daily_energy"})
_DEFAULT_SENSOR_TYPE: Final = "virtual_power"

POWER_ENTITY_ID_DESCRIPTION = (
    "The power sensor, by its entity ID, like 'sensor.washing_machine_power'. "
    "A sensor with device class power, in W or kW."
)
ENERGY_ENTITY_ID_DESCRIPTION = (
    "The energy sensor, by its entity ID, like 'sensor.washing_machine_energy'. "
    "A sensor with device class energy, or gas or water for those sources."
)

# What a power sensor gives in a unit the energy dashboard takes, integrated
# over hours: the prefix for the integral helper. Watts become kilowatt
# hours, any other power keeps its own prefix: kilowatts give kilowatt hours.
# BTU per hour is left out, it makes no energy unit the dashboard takes.
POWER_UNIT_PREFIXES: Final[dict[str, str | None]] = {
    UnitOfPower.MILLIWATT: None,
    UnitOfPower.WATT: "k",
    UnitOfPower.KILO_WATT: None,
    UnitOfPower.MEGA_WATT: None,
    UnitOfPower.GIGA_WATT: None,
    UnitOfPower.TERA_WATT: None,
}

# The settings of the integral helper. Left Riemann sum, as a power sensor
# reports a new value when the power changes, and holds it until then: the
# value holds for the time after it, not before. Rounded to the watt hour.
# Every five minutes when the power holds still, so the energy lands in the
# five minutes of the recorder's statistics it was used in, rather than in
# whichever hour the power next changed.
INTEGRAL_METHOD: Final = "left"
INTEGRAL_ROUND: Final = 3
INTEGRAL_TIME_UNIT: Final = "h"
INTEGRAL_MAX_SUB_INTERVAL: Final = {"hours": 0, "minutes": 5, "seconds": 0}

# Why each setting is what it is, for the person who opens the helper later
# and wonders.
_INTEGRAL_WHY: Final = {
    "method": (
        "Left Riemann sum: a power sensor reports a new value when the power "
        "changes, and that value holds until the next one. The other methods "
        "smear a jump over the time before it."
    ),
    "unit_time": "Hours: power times hours is energy in watt hours.",
    "round": "Three decimals: to the watt hour in kWh.",
    "max_sub_interval": (
        "Five minutes: when the power holds still, it still counts every five "
        "minutes. The energy lands in the five minutes of statistics it was "
        "used in, not in whichever hour the power next changed."
    ),
}


def integral_settings(power_unit: str) -> dict[str, Any]:
    """Return the settings of the integral helper for a power sensor, and why.

    What the helper dialog would show, with a word on each choice.
    """
    prefix = POWER_UNIT_PREFIXES[power_unit]
    unit = energy_unit(power_unit)
    return {
        "method": INTEGRAL_METHOD,
        "unit_prefix": prefix,
        "unit_time": INTEGRAL_TIME_UNIT,
        "round": INTEGRAL_ROUND,
        "max_sub_interval": INTEGRAL_MAX_SUB_INTERVAL,
        "why": {
            **_INTEGRAL_WHY,
            "unit_prefix": (
                f"{prefix or 'None'}: the power is in {power_unit}, so the "
                f"energy comes out in {unit}, a unit the energy dashboard takes."
            ),
        },
    }


# What the energy dashboard reports of a meter that says something about
# this moment, not about the meter: no value yet, no statistics yet, a value
# that is off for now. For a new sensor these go away by themselves.
# Everything else it reports is something somebody has to change.
PASSING_ISSUES: Final = frozenset(
    {
        "entity_negative_state",
        "entity_state_non_numeric",
        "entity_unavailable",
        "statistics_not_defined",
    }
)

_STATE_CLASSES_TAKEN: Final = (
    SensorStateClass.TOTAL,
    SensorStateClass.TOTAL_INCREASING,
    SensorStateClass.MEASUREMENT,
)

# The lists of devices in the preferences, by what the tools call them.
_DEVICE_LISTS: Final = {
    "device_consumption": "device",
    "device_consumption_water": "water_device",
    # Home Assistant 2026.12 and later.
    "device_consumption_gas": "gas_device",
}

#: The places that hold individual devices: one appliance each, with a name
#: of its own and the device it is part of.
DEVICE_PLACES: Final = frozenset(_DEVICE_LISTS.values())

# Where something is on the energy dashboard, in words.
_PLACE_WORDS: Final = {
    "device": "an individual device",
    "water_device": "an individual water device",
    "gas_device": "an individual gas device",
    "grid": "part of a grid connection",
    "solar": "a solar source",
    "battery": "part of a home battery",
    "gas": "a gas source",
    "water": "a water source",
    "home": "the meter of the whole home",
}


@dataclasses.dataclass(frozen=True, slots=True)
class Place:
    """Where on the energy dashboard a meter can go, and what it takes there."""

    #: The list of the preferences it goes in.
    key: str
    #: The type of the source, None for an individual device.
    source_type: str | None
    device_classes: tuple[str, ...]
    units: Mapping[str, tuple[str, ...]]
    unit_error: str


# The places these tools can put a meter. Each is one sensor and nothing
# else. A grid connection and a home battery are not: they pair meters, and
# a grid connection carries its prices. Those stay with the energy settings.
# Water and gas devices take what the energy dashboard takes for the water
# and gas of the house, the way its own check checks them.
PLACES: Final = {
    "device": Place(
        "device_consumption",
        None,
        ENERGY_USAGE_DEVICE_CLASSES,
        ENERGY_USAGE_UNITS,
        ENERGY_UNIT_ERROR,
    ),
    "water_device": Place(
        "device_consumption_water",
        None,
        WATER_USAGE_DEVICE_CLASSES,
        WATER_USAGE_UNITS,
        WATER_UNIT_ERROR,
    ),
    "gas_device": Place(
        "device_consumption_gas",
        None,
        GAS_USAGE_DEVICE_CLASSES,
        GAS_USAGE_UNITS,
        GAS_UNIT_ERROR,
    ),
    "solar": Place(
        "energy_sources",
        "solar",
        ENERGY_USAGE_DEVICE_CLASSES,
        ENERGY_USAGE_UNITS,
        ENERGY_UNIT_ERROR,
    ),
    "gas": Place(
        "energy_sources",
        "gas",
        GAS_USAGE_DEVICE_CLASSES,
        GAS_USAGE_UNITS,
        GAS_UNIT_ERROR,
    ),
    "water": Place(
        "energy_sources",
        "water",
        WATER_USAGE_DEVICE_CLASSES,
        WATER_USAGE_UNITS,
        WATER_UNIT_ERROR,
    ),
}

FILLS_IN = (
    "The energy dashboard draws it from the statistics Home Assistant makes "
    "of a sensor every five minutes, by the hour. Statistics kept from before "
    "show up as well; a sensor without them fills in over the next hours."
)


def place_words(place: str) -> str:
    """Return where something is on the energy dashboard, in words."""
    return _PLACE_WORDS.get(place, place)


async def async_preferences(hass: HomeAssistant) -> Mapping[str, Any]:
    """Return the preferences of the energy dashboard, empty when never saved."""
    return (await async_get_manager(hass)).data or {}


def _statistics_in(value: Any) -> set[str]:
    """Return every statistic named anywhere in a part of the preferences.

    The preferences say which is which by their own names: a key beginning
    `stat_` holds a statistic ID, like an entity ID. Power settings sit
    deeper, under `power_config`.
    """
    found: set[str] = set()
    if isinstance(value, list):
        for item in value:
            found |= _statistics_in(item)
    elif isinstance(value, dict):
        for key, setting in value.items():
            if key.startswith("stat_") and isinstance(setting, str):
                found.add(setting)
            else:
                found |= _statistics_in(setting)
    return found


def on_dashboard(preferences: Mapping[str, Any]) -> dict[str, set[str]]:
    """Return what is on the energy dashboard, and where, by statistic ID."""
    found: dict[str, set[str]] = defaultdict(set)

    for source in preferences.get("energy_sources") or []:
        for statistic_id in _statistics_in(source):
            found[statistic_id].add(source.get("type", "source"))

    for key, place in _DEVICE_LISTS.items():
        for device in preferences.get(key) or []:
            for statistic_id in _statistics_in(device):
                found[statistic_id].add(place)

    return found


def is_place_on_dashboard(
    preferences: Mapping[str, Any], entity_id: str, place: str
) -> bool:
    """Return whether the meter is on the energy dashboard as its meter there.

    Not as the power sensor of something, which a meter is never.
    """
    place_spec = PLACES[place]
    for item in preferences.get(place_spec.key) or []:
        if place_spec.source_type is not None and (
            item.get("type") != place_spec.source_type
        ):
            continue
        if entity_id in (item.get("stat_consumption"), item.get("stat_energy_from")):
            return True
    return False


def integral_helpers(hass: HomeAssistant) -> dict[str, list[str]]:
    """Return the integral helpers made from each sensor, by its entity ID.

    A helper made in the helper dialog is read through its config entry,
    the way the repairs about helpers read it. One made in YAML says what it
    is made from in its state. It is found through the platform that runs
    it, as one without a unique ID is not in the entity registry at all.
    """
    entity_registry = er.async_get(hass)
    found: dict[str, list[str]] = defaultdict(list)

    for entry in hass.config_entries.async_entries(INTEGRATION_DOMAIN):
        helpers = [
            registry_entry.entity_id
            for registry_entry in er.async_entries_for_config_entry(
                entity_registry, entry.entry_id
            )
            if registry_entry.domain == SENSOR_DOMAIN
        ]
        for source in async_helper_sources(entry):
            if resolved := er.async_resolve_entity_id(entity_registry, source):
                found[resolved].extend(helpers)

    for platform in async_get_platforms(hass, INTEGRATION_DOMAIN):
        if platform.config_entry is not None or platform.domain != SENSOR_DOMAIN:
            continue
        for entity_id in platform.entities:
            if (state := hass.states.get(entity_id)) is None:
                continue
            if isinstance(source := state.attributes.get("source"), str):
                found[source].append(entity_id)

    return found


def lookup_sensor(
    hass: HomeAssistant, entity_id: str, *, gaps_tool: str = "spook__energy_gaps"
) -> State | ToolResult:
    """Return the state of the sensor, or why there is none to use."""
    entity_id = entity_id.strip().lower()

    if not valid_entity_id(entity_id):
        return error(
            f"{entity_id!r} is not an entity ID. {gaps_tool} lists the sensors "
            "that could be on the energy dashboard."
        )

    if (domain := split_entity_id(entity_id)[0]) != SENSOR_DOMAIN:
        return error(
            f"{entity_id} is a {domain} entity. The energy dashboard only "
            f"takes sensors, the ones that start with 'sensor.'. {gaps_tool} "
            "lists the ones that could be on it."
        )

    if (state := hass.states.get(entity_id)) is None:
        return error(
            f"There is no sensor {entity_id}. {gaps_tool} lists the sensors "
            "that could be on the energy dashboard."
        )

    if state.state == STATE_UNAVAILABLE:
        return error(
            f"{entity_id} is unavailable right now, so what it measures and in "
            "which unit cannot be read. Try again once its integration has it "
            "back, or look at the integration under Settings > Devices & "
            "services."
        )

    return state


def power_refusal(state: State) -> str | None:
    """Return why no energy sensor can be made from this sensor, or None."""
    entity_id = state.entity_id
    device_class = state.attributes.get(ATTR_DEVICE_CLASS)

    if device_class == SensorDeviceClass.ENERGY:
        return (
            f"{entity_id} measures energy already. Put it on the energy "
            "dashboard with spook__add_to_energy, there is no sensor to make."
        )

    if device_class != SensorDeviceClass.POWER:
        return (
            f"{entity_id} is not a power sensor: its device class is "
            f"{device_class or 'not set'}. Only a sensor with device class power "
            "makes energy. spook__energy_gaps lists the power sensors."
        )

    if (unit := state.attributes.get(ATTR_UNIT_OF_MEASUREMENT)) not in (
        POWER_UNIT_PREFIXES
    ):
        return (
            f"{entity_id} measures power in {unit or 'no unit'}, which makes no "
            "energy unit the energy dashboard takes. It takes power in "
            f"{', '.join(POWER_UNIT_PREFIXES)}."
        )

    return None


def counted_already(entity_id: str, dashboard: Mapping[str, set[str]]) -> str | None:
    """Return why the energy of a power sensor on the dashboard is counted already.

    The power sensor of a grid connection, a battery or a device is there
    next to the meter of the same energy. One made from it would count it
    twice.
    """
    if not (places := dashboard.get(entity_id)):
        return None

    where = " and ".join(sorted(place_words(place) for place in places))
    return (
        f"{entity_id} is on the energy dashboard already, as the power sensor "
        f"of {where}, and its energy is counted there. An energy sensor made "
        "from it would count the same energy twice."
    )


def power_counted_elsewhere(
    preferences: Mapping[str, Any], power_entity_id: str, own_meters: Iterable[str]
) -> str | None:
    """Return why the energy made from a power sensor is counted already.

    The power sensor may be on the dashboard next to a meter of the same
    energy, like the power of a grid connection. An energy sensor made from
    it, on the dashboard too, counts that energy twice. Next to one of its
    own energy sensors, it is that energy, and counted once.
    """
    own = set(own_meters)
    places: set[str] = set()

    for source in preferences.get("energy_sources") or []:
        found = _statistics_in(source)
        if power_entity_id in found and not found & own:
            places.add(source.get("type", "source"))

    for key, place in _DEVICE_LISTS.items():
        for device in preferences.get(key) or []:
            found = _statistics_in(device)
            if power_entity_id in found and not found & own:
                places.add(place)

    if not places:
        return None

    where = " and ".join(sorted(place_words(place) for place in places))
    return (
        f"It is made from {power_entity_id}, which is on the energy dashboard "
        f"already as the power sensor of {where}, and that energy is counted "
        "there. On the dashboard too, it would count the same energy twice."
    )


def energy_unit(power_unit: str) -> str:
    """Return the unit the integral helper gives, for a power sensor in this unit."""
    return f"{POWER_UNIT_PREFIXES[power_unit] or ''}{power_unit}{INTEGRAL_TIME_UNIT}"


def default_name(state: State) -> str:
    """Return a name for the energy sensor of a power sensor.

    'Washing machine power' gives 'Washing machine energy', rather than
    'Washing machine power energy'.
    """
    name = plain_name(state)
    return f"{name} energy" if name else "Energy"


def shown_name(hass: HomeAssistant, item: Mapping[str, Any]) -> str:
    """Return the name the energy dashboard shows for an individual device.

    Its own name, or else the name of its sensor, or else the statistic ID,
    the way the dashboard falls back.
    """
    if name := (item.get("name") or "").strip():
        return name
    statistic_id = str(item.get("stat_consumption", ""))
    if (state := hass.states.get(statistic_id)) is not None:
        return state.name
    return statistic_id


def names_taken(
    hass: HomeAssistant, preferences: Mapping[str, Any], place: str
) -> dict[str, str]:
    """Return the names the individual devices of this place show, folded.

    With the sensor of the device that shows it, so a clash can name it.
    """
    return {
        shown_name(hass, item).casefold(): str(item.get("stat_consumption"))
        for item in preferences.get(PLACES[place].key) or []
    }


def unique_name(
    hass: HomeAssistant, name: str, area_entity_id: str, taken: Mapping[str, str]
) -> tuple[str | None, str | None]:
    """Return the name a new individual device gets, and why it is not unique.

    A default name another device on the dashboard shows already, like five
    devices called 'Speaker', gets the area along: 'Speaker (Kitchen)'.
    The name is None when the sensor's own name will do. The second is
    said to the person when even that is taken, or there is no area to add.
    """
    if name.casefold() not in taken:
        return None, None

    area_id = area_id_of(hass, area_entity_id)
    area = ar.async_get(hass).async_get_area(area_id) if area_id else None
    if area is not None:
        with_area = f"{name} ({area.name})"
        if with_area.casefold() not in taken:
            return with_area, None
        clash = taken[with_area.casefold()]
        return None, (
            f"The energy dashboard shows {with_area!r} for {clash} already, so "
            "two devices would look the same. Ask the person for a name, and "
            "give it with name."
        )

    return None, (
        f"The energy dashboard shows {name!r} for {taken[name.casefold()]} "
        "already, and this one has no area to tell them apart. Ask the person "
        "for a name, and give it with name."
    )


def energy_sensors_on_device(hass: HomeAssistant, entity_id: str) -> list[str]:
    """Return the energy sensors on the device of this sensor, other than itself.

    A device that measures its own energy needs no sensor made for it.
    """
    entity_registry = er.async_get(hass)
    if (entry := entity_registry.async_get(entity_id)) is None or not entry.device_id:
        return []

    # An integral helper joins the device of its power sensor. That is
    # energy made from a power sensor, not the device measuring its own.
    return sorted(
        other.entity_id
        for other in er.async_entries_for_device(entity_registry, entry.device_id)
        if other.entity_id != entity_id
        and other.domain == SENSOR_DOMAIN
        and other.platform != INTEGRATION_DOMAIN
        and (state := hass.states.get(other.entity_id)) is not None
        and state.attributes.get(ATTR_DEVICE_CLASS) == SensorDeviceClass.ENERGY
    )


async def async_make_integral(
    hass: HomeAssistant, state: State, name: str
) -> str | ToolResult:
    """Make the integral helper of a power sensor, as the helper dialog does.

    Through the config flow of the integral helper, so it is made, checked
    and stored the way one made by hand is. Returns its entity ID.

    One at a time, and looked for again once it is this one's turn: another
    call may have made it in the meantime.
    """
    lock = hass.data.setdefault(_MAKING, asyncio.Lock())
    async with lock:
        if made := integral_helpers(hass).get(state.entity_id):
            return error(
                f"An energy sensor was made from {state.entity_id} just now, "
                f"by another request: {made[0]}. Nothing more was made."
            )

        if (title := _integral_without_sensor(hass, state.entity_id)) is not None:
            return error(
                f"There is an integral helper for {state.entity_id} already, "
                f"{title}, but it has no sensor. It may have failed to set up. "
                "Look at it under Settings > Devices & services > Helpers, "
                "rather than making another one. Nothing was made."
            )

        return await _async_run_integral_flow(hass, state, name)


def _integral_without_sensor(hass: HomeAssistant, entity_id: str) -> str | None:
    """Return the title of an integral helper of the sensor that has no sensor.

    Made in the helper dialog, it can fail to set up, or lose its sensor.
    It is there all the same, and one more would not be the answer.
    """
    entity_registry = er.async_get(hass)
    for entry in hass.config_entries.async_entries(INTEGRATION_DOMAIN):
        sources = {
            er.async_resolve_entity_id(entity_registry, source)
            for source in async_helper_sources(entry)
        }
        if entity_id in sources and not er.async_entries_for_config_entry(
            entity_registry, entry.entry_id
        ):
            return entry.title
    return None


async def _async_run_integral_flow(
    hass: HomeAssistant, state: State, name: str
) -> str | ToolResult:
    """Run the config flow of the integral helper, and return its entity ID."""
    flow = hass.config_entries.flow
    user_input: dict[str, Any] = {
        "name": name,
        "source": state.entity_id,
        "method": INTEGRAL_METHOD,
        "round": INTEGRAL_ROUND,
        "unit_time": INTEGRAL_TIME_UNIT,
        "max_sub_interval": INTEGRAL_MAX_SUB_INTERVAL,
        "device_class": SensorDeviceClass.ENERGY,
    }
    if prefix := POWER_UNIT_PREFIXES[state.attributes[ATTR_UNIT_OF_MEASUREMENT]]:
        user_input["unit_prefix"] = prefix

    result: Any = None
    try:
        result = await flow.async_init(
            INTEGRATION_DOMAIN, context={"source": config_entries.SOURCE_USER}
        )
        result = await flow.async_configure(result["flow_id"], user_input)
    except (HomeAssistantError, InvalidData) as err:
        return error(f"The energy sensor for {state.entity_id} was not made: {err}")
    finally:
        # A flow that did not finish is not left open in the background.
        if result is not None and result.get("type") == FlowResultType.FORM:
            flow.async_abort(result["flow_id"])

    if result["type"] != FlowResultType.CREATE_ENTRY:
        return error(
            f"The energy sensor for {state.entity_id} was not made: the "
            f"integral helper said {result.get('reason') or result['type']}."
        )

    entries = er.async_entries_for_config_entry(
        er.async_get(hass), result["result"].entry_id
    )
    if not entries:
        return error(
            f"The integral helper {name} was made, but has no sensor. Look at "
            "it under Settings > Devices & services > Helpers."
        )

    return entries[0].entity_id


def sensor_refusal(state: State, place: str) -> str | None:
    """Return why the sensor cannot go in this place at all, or None.

    Only the kind of sensor. The rest is the energy dashboard's own check.
    """
    entity_id = state.entity_id
    device_class = state.attributes.get(ATTR_DEVICE_CLASS)

    if place == "device" and device_class == SensorDeviceClass.POWER:
        return (
            f"{entity_id} measures power, and the energy dashboard counts "
            "energy. Make an energy sensor from it with "
            "spook__create_energy_sensor, or do both at once with "
            "spook__energy_setup."
        )

    if device_class not in PLACES[place].device_classes:
        taken = " or ".join(PLACES[place].device_classes)
        return (
            f"{entity_id} has device class {device_class or 'none'}, and "
            f"{place_words(place)} on the energy dashboard takes a sensor "
            f"with device class {taken}. spook__energy_gaps lists the "
            "sensors that fit."
        )

    return None


# What the energy dashboard's check finds that keeps a meter off it, in
# words. The unit has one issue per kind of meter, all said the same way.
_REASONS: Final = {
    "recorder_untracked": (
        "the recorder is set up to leave it out, and the energy dashboard is "
        "drawn from what the recorder keeps. Take it out of the recorder's "
        "exclude in configuration.yaml first"
    ),
    "entity_unexpected_device_class": (
        "its device class {detail} is not one {place} takes"
    ),
    "entity_unexpected_unit": (
        "its unit {detail} is not one the energy dashboard takes for {place}"
    ),
    "entity_unexpected_state_class": (
        "its state class is {detail}, and the energy dashboard needs total "
        "or total_increasing. The integration that made the sensor decides that"
    ),
    "entity_state_class_measurement_no_last_reset": (
        "its state class is measurement without a last reset, so the energy "
        "dashboard cannot tell when it starts counting again"
    ),
    "entity_not_defined": "it has no state",
    "statistic_not_found": "Home Assistant has no statistics of that name",
    "statistic_not_checked": (
        "the recorder did not answer in time, and its statistics are all there "
        "is to check of it. Try again in a moment"
    ),
    "statistic_without_sum": (
        "its statistics keep no running total, and the energy dashboard draws "
        "that total"
    ),
}


def _reason(issue_type: str, detail: Any, place: str) -> str:
    """Return what the energy dashboard's check found, in words."""
    if issue_type.startswith("entity_unexpected_unit"):
        issue_type = "entity_unexpected_unit"

    template = _REASONS.get(issue_type, "the energy dashboard reports {issue_type}")
    return template.format(
        detail=detail or "not set", place=place_words(place), issue_type=issue_type
    )


def _warning(issue_type: str, detail: Any) -> str:
    """Return what the energy dashboard will say about the sensor for now."""
    if issue_type == "statistics_not_defined":
        return (
            "Home Assistant has no statistics of it yet. For a new sensor that "
            "takes up to five minutes, and the energy settings say so until then."
        )
    if issue_type == "entity_unavailable":
        return (
            f"It has no value yet ({detail}). A new energy sensor gets its "
            "first value when its power sensor reports, or within five "
            "minutes. The energy settings say so until then."
        )
    if issue_type == "entity_negative_state":
        return (
            f"Its value is negative ({detail}). The energy dashboard expects a "
            "meter that counts up."
        )
    return f"Its value is not a number right now ({detail})."


# What the energy dashboard reports of a meter without a number to read.
# It stops there, and checks nothing more of it.
_NO_VALUE_ISSUES: Final = frozenset({"entity_unavailable", "entity_state_non_numeric"})


def _unchecked_issues(
    hass: HomeAssistant, entity_id: str, place_spec: Place
) -> dict[str, Any]:
    """Return what the energy dashboard skips for a meter without a value.

    Its check stops at a meter with no number to read, and only finds the
    rest once it has one, from the dashboard's own settings page. What the
    meter already says of itself is checked here, the same way: its device
    class, its unit and its state class. A unit not set yet, like that of
    an energy sensor made seconds ago, is left for the dashboard.
    """
    if (state := hass.states.get(entity_id)) is None:
        return {}

    found: dict[str, Any] = {}
    device_class = state.attributes.get(ATTR_DEVICE_CLASS)
    if device_class not in place_spec.device_classes:
        found["entity_unexpected_device_class"] = device_class
    elif (unit := state.attributes.get(ATTR_UNIT_OF_MEASUREMENT)) is not None and (
        unit not in place_spec.units.get(device_class, ())
    ):
        found[place_spec.unit_error] = unit

    state_class = state.attributes.get("state_class")
    if state_class not in _STATE_CLASSES_TAKEN:
        found["entity_unexpected_state_class"] = state_class
    elif not accepted_state_class(state):
        found["entity_state_class_measurement_no_last_reset"] = None

    return found


@dataclasses.dataclass(slots=True)
class Checked:
    """What the energy dashboard's own check says of one meter."""

    #: Why it cannot go on the dashboard, empty when it can.
    reasons: list[str]
    #: What the dashboard will say about it for a while, and why.
    warnings: list[str]
    #: What keeps it off the dashboard, by the type of issue, with what the
    #: check found. For whoever words the reasons themselves.
    blocking: dict[str, Any] = dataclasses.field(default_factory=dict)


async def async_check(
    hass: HomeAssistant, entity_ids: Iterable[str], place: str
) -> dict[str, Checked]:
    """Run the energy dashboard's own check on meters, before they go on it.

    The same check it runs on its settings page, with the same statistics.
    A recorder that does not answer in time leaves the statistics out, and
    with them only the note that there are none yet.
    """
    wanted = set(entity_ids)
    metadata: dict[str, Any] | None = None
    answered = False
    if not async_migration_in_progress(hass):
        try:
            metadata = await async_ask_in_time(
                hass, functools.partial(get_metadata, hass, statistic_ids=wanted)
            )
        except RecorderDidNotAnswer:
            metadata = None
        else:
            answered = True

    # Without an answer, every meter counts as having statistics: not known
    # is no reason to say there are none.
    if metadata is None:
        metadata = dict.fromkeys(wanted)

    place_spec = PLACES[place]
    checked: dict[str, Checked] = {}
    for entity_id in wanted:
        issues = ValidationIssues()
        _async_validate_usage_stat(
            hass,
            metadata,
            entity_id,
            place_spec.device_classes,
            place_spec.units,
            place_spec.unit_error,
            issues,
        )
        found = {
            issue_type: next(iter(sorted(issue.affected_entities, key=str)))[1]
            for issue_type, issue in issues.issues.items()
        }
        if found.keys() & _NO_VALUE_ISSUES:
            found.update(_unchecked_issues(hass, entity_id, place_spec))
        if not valid_entity_id(entity_id):
            found = _statistic_issues(
                metadata.get(entity_id), place_spec, answered=answered
            )
        checked[entity_id] = Checked(
            reasons=[
                _reason(issue_type, detail, place)
                for issue_type, detail in found.items()
                if issue_type not in PASSING_ISSUES
            ],
            warnings=[
                _warning(issue_type, detail)
                for issue_type, detail in found.items()
                if issue_type in PASSING_ISSUES
            ],
            blocking={
                issue_type: detail
                for issue_type, detail in found.items()
                if issue_type not in PASSING_ISSUES
            },
        )

    return checked


def _statistic_issues(
    metadata: tuple[int, Mapping[str, Any]] | None,
    place_spec: Place,
    *,
    answered: bool,
) -> dict[str, Any]:
    """Return what keeps a statistic without an entity off the dashboard.

    Statistics an integration hands the recorder directly, like those of an
    energy supplier. The energy dashboard only checks there are any. Those
    of a meter it has no entity of never come by themselves later, so none
    at all keeps it off, and so does a unit it does not take, or no running
    total: the dashboard draws the sum. The recorder is all there is to ask,
    so without its answer it stays off too, for now.
    """
    if not answered:
        return {"statistic_not_checked": None}
    if metadata is None:
        return {"statistic_not_found": None}

    unit = metadata[1].get("unit_of_measurement")
    if not any(unit in units for units in place_spec.units.values()):
        return {place_spec.unit_error: unit}
    if not metadata[1].get("has_sum"):
        return {"statistic_without_sum": None}
    return {}


def accepted_state_class(state: State) -> bool:
    """Return whether the energy dashboard takes the state class of a meter."""
    state_class = state.attributes.get("state_class")
    if state_class not in _STATE_CLASSES_TAKEN:
        return False
    return state_class != SensorStateClass.MEASUREMENT or (
        "last_reset" in state.attributes
    )


def power_sensor_of(
    hass: HomeAssistant,
    entity_id: str,
    *,
    helpers: Mapping[str, list[str]] | None = None,
) -> str | None:
    """Return the power sensor an energy sensor is made from, if it is one.

    An individual device on the energy dashboard can show its power too,
    and for an energy sensor made from a power sensor, that is the one.
    With the integral helpers when they were read already: reading them
    walks every helper there is.
    """
    if (source := integral_source_of(hass, entity_id, helpers=helpers)) is not None:
        state = hass.states.get(source)
        if (
            state is not None
            and state.attributes.get(ATTR_DEVICE_CLASS) == SensorDeviceClass.POWER
        ):
            return source
    return None


def counted_twice(
    hass: HomeAssistant,
    preferences: Mapping[str, Any],
    entity_id: str,
    *,
    helpers: Mapping[str, list[str]] | None = None,
) -> str | None:
    """Return why an energy sensor on the dashboard would count energy twice.

    Its power sensor may be counted next to another meter, or another
    energy sensor made from the same power sensor may be on it already.
    """
    if helpers is None:
        helpers = integral_helpers(hass)
    if (
        other := counts_same_energy_as(hass, preferences, entity_id, helpers=helpers)
    ) is None:
        return None

    if other == power_sensor_of(hass, entity_id, helpers=helpers):
        return power_counted_elsewhere(preferences, other, [entity_id])

    return (
        f"{other} is on the energy dashboard already, and is made from "
        "the same power sensor. Both would count the same energy."
    )


def counts_same_energy_as(
    hass: HomeAssistant,
    preferences: Mapping[str, Any],
    entity_id: str,
    *,
    helpers: Mapping[str, list[str]] | None = None,
) -> str | None:
    """Return what on the dashboard counts the energy of this sensor already.

    The power sensor it is made from, counted next to another meter, or
    another energy sensor made from the same power sensor.
    """
    if helpers is None:
        helpers = integral_helpers(hass)
    if (power := power_sensor_of(hass, entity_id, helpers=helpers)) is not None and (
        power_counted_elsewhere(preferences, power, [entity_id]) is not None
    ):
        return power

    return sibling_on_dashboard(hass, preferences, entity_id, helpers=helpers)


def is_estimate(hass: HomeAssistant, entity_id: str) -> bool:
    """Return whether the sensor is a PowerCalc estimate, by its config entry.

    One set up in YAML has no config entry, and what it is cannot be told.
    That is no estimate here: better to say nothing than something wrong.
    """
    entry = er.async_get(hass).async_get(entity_id)
    if entry is None or entry.platform != ESTIMATE_PLATFORM:
        return False
    if entry.config_entry_id is None or (
        (config_entry := hass.config_entries.async_get_entry(entry.config_entry_id))
        is None
    ):
        return False

    sensor_type = config_entry.data.get("sensor_type", _DEFAULT_SENSOR_TYPE)
    return sensor_type in _ESTIMATE_SENSOR_TYPES


def is_powercalc(hass: HomeAssistant, entity_id: str) -> bool:
    """Return whether the sensor is one of PowerCalc's, power or energy.

    Whatever kind, set up in the UI or in YAML: PowerCalc works its numbers
    out, and none of them is a measurement of the device.
    """
    entry = er.async_get(hass).async_get(entity_id)
    return entry is not None and entry.platform == ESTIMATE_PLATFORM


def powercalc_energy_of(
    hass: HomeAssistant,
    entity_id: str,
    *,
    helpers: Mapping[str, list[str]] | None = None,
) -> list[str]:
    """Return the energy sensors of PowerCalc for the device of this sensor."""
    return _powercalc_of(hass, entity_id, SensorDeviceClass.ENERGY, helpers)


def powercalc_power_of(
    hass: HomeAssistant,
    entity_id: str,
    *,
    helpers: Mapping[str, list[str]] | None = None,
) -> list[str]:
    """Return the power sensors of PowerCalc for the device of this sensor."""
    return _powercalc_of(hass, entity_id, SensorDeviceClass.POWER, helpers)


def integral_source_of(
    hass: HomeAssistant,
    entity_id: str,
    *,
    helpers: Mapping[str, list[str]] | None = None,
) -> str | None:
    """Return the sensor an integral helper is made from, if it is one.

    By the registries, not by its state: a source that is unavailable for
    a moment is still what it is made from.
    """
    if helpers is None:
        helpers = integral_helpers(hass)
    return next((source for source, made in helpers.items() if entity_id in made), None)


# The group of a sensor of PowerCalc with neither a device nor a config
# entry, like one set up in YAML: by its own entity ID.
_ALONE: Final = "alone:"


def device_bucket(
    hass: HomeAssistant,
    entity_id: str,
    *,
    helpers: Mapping[str, list[str]] | None = None,
) -> str | None:
    """Return what this sensor is grouped by: its device, or PowerCalc's entry.

    A helper goes with the sensor it counts from: an integral helper with
    its power sensor, and a helper counting from PowerCalc, like a utility
    meter of its energy, with that sensor of PowerCalc. A sensor
    of PowerCalc without a device, like a group, goes with its config entry:
    PowerCalc makes the power and the energy sensor of one from one entry.
    One of PowerCalc set up in YAML, with neither, is a group of its own.
    None for any other sensor without a device.
    """
    entity_registry = er.async_get(hass)
    entry = entity_registry.async_get(entity_id)
    if entry is not None and entry.device_id:
        return entry.device_id

    # Only now the helpers: most sensors have a device of their own.
    if helpers is None:
        helpers = integral_helpers(hass)
    anchor = (
        powercalc_source_of(hass, entity_id, helpers=helpers)
        or integral_source_of(hass, entity_id, helpers=helpers)
        or entity_id
    )
    entry = entity_registry.async_get(anchor)
    if entry is not None and entry.device_id:
        return entry.device_id
    if entry is None or entry.platform != ESTIMATE_PLATFORM:
        return None
    if entry.config_entry_id:
        return f"{ESTIMATE_PLATFORM}:{entry.config_entry_id}"
    return f"{ESTIMATE_PLATFORM}:{_ALONE}{anchor}"


def _powercalc_of(
    hass: HomeAssistant,
    entity_id: str,
    device_class: SensorDeviceClass,
    helpers: Mapping[str, list[str]] | None,
) -> list[str]:
    """Return the sensors of PowerCalc of a device class for this sensor's device.

    Grouped the way device_bucket groups them, this sensor itself too.
    By name, the way a person looks for one.
    """
    entity_registry = er.async_get(hass)
    if (bucket := device_bucket(hass, entity_id, helpers=helpers)) is None:
        return []

    if bucket.startswith(f"{ESTIMATE_PLATFORM}:{_ALONE}"):
        alone = entity_registry.async_get(
            bucket.removeprefix(f"{ESTIMATE_PLATFORM}:{_ALONE}")
        )
        others = [alone] if alone is not None else []
    elif bucket.startswith(f"{ESTIMATE_PLATFORM}:"):
        others = er.async_entries_for_config_entry(
            entity_registry, bucket.split(":", 1)[1]
        )
    else:
        others = er.async_entries_for_device(entity_registry, bucket)

    states = [
        state
        for other in others
        if other.domain == SENSOR_DOMAIN
        and other.platform == ESTIMATE_PLATFORM
        and (state := hass.states.get(other.entity_id)) is not None
        and state.attributes.get(ATTR_DEVICE_CLASS) == device_class
    ]
    return [
        state.entity_id
        for state in sorted(
            states, key=lambda state: (state.name.casefold(), state.entity_id)
        )
    ]


# An energy sensor in a unit an individual device on the dashboard takes.
_DEVICE_ENERGY_SENSOR: Final = Wanted(
    SENSOR_DOMAIN,
    frozenset({SensorDeviceClass.ENERGY}),
    frozenset(PLACES["device"].units[SensorDeviceClass.ENERGY]),
)


def dashboard_takes(hass: HomeAssistant, state: State) -> bool:
    """Return whether the energy dashboard would take this energy sensor.

    As an individual device: there right now, in a unit and with a state
    class it takes, and recorded, so it has statistics.
    """
    return (
        state.state != STATE_UNAVAILABLE
        and _DEVICE_ENERGY_SENSOR.matches(state)
        and accepted_state_class(state)
        and is_entity_recorded(hass, state.entity_id)
    )


@dataclasses.dataclass(slots=True, frozen=True)
class PowerCalcPick:
    """What PowerCalc has for a device, and so what goes on for it.

    One of the three, the first that applies: the energy sensor that goes
    on, the energy sensors the dashboard would not take, or the power
    sensor whose energy sensor is to be turned on.
    """

    energy: str | None = None
    not_taken: tuple[str, ...] = ()
    power: str | None = None


def powercalc_pick(
    hass: HomeAssistant,
    entity_id: str,
    *,
    helpers: Mapping[str, list[str]] | None = None,
) -> PowerCalcPick | None:
    """Return what PowerCalc has for the device of this sensor, None if nothing.

    The one selection every energy tool makes, so they never pick apart:
    the first energy sensor of PowerCalc by name that the dashboard takes.
    """
    if helpers is None:
        helpers = integral_helpers(hass)
    energy = powercalc_energy_of(hass, entity_id, helpers=helpers)
    taken = [
        other
        for other in energy
        if (state := hass.states.get(other)) is not None
        and dashboard_takes(hass, state)
    ]
    if taken:
        return PowerCalcPick(energy=taken[0])
    if energy:
        return PowerCalcPick(not_taken=tuple(energy))
    if power := powercalc_power_of(hass, entity_id, helpers=helpers):
        return PowerCalcPick(power=power[0])
    return None


def powercalc_not_taken(not_taken: Iterable[str]) -> str:
    """Return why a device whose PowerCalc energy is not taken gets nothing else."""
    return (
        f"PowerCalc has an energy sensor for this device, {', '.join(not_taken)}, "
        "which the energy dashboard would not take as it is now. "
        "spook__add_to_energy says why. That one belongs on the dashboard, not "
        "another sensor of the device."
    )


def powercalc_goes_first(
    hass: HomeAssistant,
    entity_id: str,
    *,
    helpers: Mapping[str, list[str]] | None = None,
) -> str | None:
    """Return what PowerCalc has for the device of another energy sensor, if any.

    Said, not refused, and not swapped: a meter of the device can count
    what PowerCalc does not, like a smart plug's meter next to PowerCalc's
    estimate of the plug's own use. The person knows which it is. An
    integral of PowerCalc's power counts the same energy, always.
    """
    if is_powercalc(hass, entity_id):
        return None
    if helpers is None:
        helpers = integral_helpers(hass)
    if (pick := powercalc_pick(hass, entity_id, helpers=helpers)) is None:
        return None

    if pick.energy is not None:
        theirs = f"PowerCalc has an energy sensor for this device, {pick.energy}"
    elif pick.not_taken:
        theirs = (
            "PowerCalc has an energy sensor for this device, "
            f"{pick.not_taken[0]}, which the energy dashboard would not take"
        )
    else:
        theirs = (
            f"PowerCalc has a power sensor for this device, {pick.power}, with "
            "its energy sensor turned off"
        )

    if made_from_powercalc(hass, entity_id, helpers=helpers):
        return (
            f"{theirs}, and Spook picks PowerCalc over {entity_id}. {entity_id} "
            "is an integral of PowerCalc's power, so it counts the same energy "
            "as PowerCalc's own: on the dashboard next to it, that energy counts "
            "twice. Keep PowerCalc's."
        )
    return (
        f"{theirs}, and Spook picks PowerCalc over {entity_id}. When both count "
        "what the device uses, the same energy counts twice: keep PowerCalc's. "
        "When PowerCalc estimates what this one does not count, like a smart "
        "plug's own use, both belong on the dashboard. Ask the person which "
        "it is."
    )


def helper_source_of(
    hass: HomeAssistant,
    entity_id: str,
    *,
    helpers: Mapping[str, list[str]] | None = None,
) -> str | None:
    """Return the sensor an integral helper or a utility meter counts from.

    By the registries, not by states: a source that is down for a moment is
    still what it counts from. A utility meter set up in YAML keeps its
    source to itself, and is not known here.
    """
    if (source := integral_source_of(hass, entity_id, helpers=helpers)) is not None:
        return source

    entity_registry = er.async_get(hass)
    entry = entity_registry.async_get(entity_id)
    if (
        entry is None
        or entry.platform != UTILITY_METER_DOMAIN
        or entry.config_entry_id is None
        or (config_entry := hass.config_entries.async_get_entry(entry.config_entry_id))
        is None
    ):
        return None
    return next(
        (
            resolved
            for source in sorted(async_helper_sources(config_entry))
            if (resolved := er.async_resolve_entity_id(entity_registry, source))
        ),
        None,
    )


def powercalc_source_of(
    hass: HomeAssistant,
    entity_id: str,
    *,
    helpers: Mapping[str, list[str]] | None = None,
) -> str | None:
    """Return the sensor of PowerCalc a helper counts from, through helpers.

    The one rule for "made from PowerCalc": an integral of PowerCalc's
    power, a utility meter of PowerCalc's energy, or a helper of either.
    Each counts what PowerCalc counts, so each is PowerCalc's, never a meter.
    """
    if helpers is None:
        helpers = integral_helpers(hass)

    seen = {entity_id}
    current = entity_id
    while (source := helper_source_of(hass, current, helpers=helpers)) is not None:
        if is_powercalc(hass, source):
            return source
        if source in seen:
            return None
        seen.add(source)
        current = source
    return None


def made_from_powercalc(
    hass: HomeAssistant,
    entity_id: str,
    *,
    helpers: Mapping[str, list[str]] | None = None,
) -> bool:
    """Return whether an energy sensor is a helper counting from PowerCalc."""
    return powercalc_source_of(hass, entity_id, helpers=helpers) is not None


def powercalc_energy_off(power_entity_id: str) -> str:
    """Return what to do for a power sensor of PowerCalc without its energy sensor.

    PowerCalc makes the energy sensor itself, from the same numbers. An
    integral helper of its power would be a second, homemade count of it.
    Not called an estimate: PowerCalc's power can be a measured one passed
    through, or a group.
    """
    return (
        f"{power_entity_id} is a power sensor of PowerCalc, and PowerCalc has no "
        "energy sensor for it. Turn its energy sensor on in PowerCalc: "
        "Settings > Devices & services > PowerCalc, Configure the entry of this "
        "device, and switch on create energy sensor (create_energy_sensor in "
        "YAML). That one goes on the energy dashboard, not an integral helper "
        "of its power."
    )


def _is_measured(hass: HomeAssistant, entity_id: str) -> bool:
    """Return whether the sensor is energy that comes from a meter.

    Not PowerCalc, whatever kind, not an integral helper and not a utility
    meter: each works energy out of another sensor, which may be an
    estimate, and joins that sensor's device. Gas and water are no energy,
    so they never count the same as an estimate of power.
    """
    entry = er.async_get(hass).async_get(entity_id)
    if entry is None or entry.platform in {
        ESTIMATE_PLATFORM,
        INTEGRATION_DOMAIN,
        UTILITY_METER_DOMAIN,
    }:
        return False

    state = hass.states.get(entity_id)
    return (
        state is not None
        and state.attributes.get(ATTR_DEVICE_CLASS) == SensorDeviceClass.ENERGY
    )


def measured_on_device(hass: HomeAssistant, entity_id: str) -> list[str]:
    """Return the energy sensors on the device of this sensor that measure it.

    Not the ones of PowerCalc, and not the integral helpers.
    """
    return [
        other
        for other in energy_sensors_on_device(hass, entity_id)
        if _is_measured(hass, other)
    ]


def estimate_next_to_meter(
    hass: HomeAssistant, preferences: Mapping[str, Any], entity_id: str
) -> str | None:
    """Return why an estimate and a meter of one device may count energy twice.

    For an estimate, a meter of its device on the dashboard. For a meter,
    an estimate of its device on the dashboard. A warning, not a refusal:
    PowerCalc also estimates what a smart plug uses itself, which the meter
    of the plug does not count, on the same device.
    """
    if is_estimate(hass, entity_id):
        others = measured_on_device(hass, entity_id)
    elif _is_measured(hass, entity_id):
        others = [
            other
            for other in energy_sensors_on_device(hass, entity_id)
            if is_estimate(hass, other)
        ]
    else:
        return None

    dashboard = on_dashboard(preferences)
    counted = (candidate for candidate in others if candidate in dashboard)
    if (other := next(counted, None)) is None:
        return None

    estimate, measured = (
        (entity_id, other) if is_estimate(hass, entity_id) else (other, entity_id)
    )
    return (
        f"{estimate} is an estimate by PowerCalc, and {measured} is another "
        f"meter of the same device. {other} is on the energy dashboard already. "
        "When both count what the device uses, that energy is counted twice: "
        f"keep PowerCalc's, {estimate}, and take {measured} off. The exception "
        "is an estimate of what the meter does not count, like a smart plug's "
        "own use. Ask the person which it is."
    )


def sibling_on_dashboard(
    hass: HomeAssistant,
    preferences: Mapping[str, Any],
    entity_id: str,
    *,
    helpers: Mapping[str, list[str]] | None = None,
) -> str | None:
    """Return another energy sensor of the same power sensor on the dashboard.

    A power sensor can have more than one integral helper. Each counts the
    same energy, so only one belongs on the energy dashboard.
    """
    dashboard = on_dashboard(preferences)
    if helpers is None:
        helpers = integral_helpers(hass)
    for made in helpers.values():
        if entity_id not in made:
            continue
        for other in made:
            if other != entity_id and other in dashboard:
                return other
    return None


def new_item(
    entity_id: str, place: str, name: str | None, power_entity_id: str | None = None
) -> dict[str, Any]:
    """Return what goes in the preferences for a meter in this place.

    Shaped the way the energy settings write it, prices and all left empty.
    """
    item: dict[str, Any]
    if place in DEVICE_PLACES:
        item = {"stat_consumption": entity_id}
        if power_entity_id:
            item["stat_rate"] = power_entity_id
    elif place == "solar":
        item = {
            "type": "solar",
            "stat_energy_from": entity_id,
            "config_entry_solar_forecast": None,
        }
    else:
        item = {
            "type": place,
            "stat_energy_from": entity_id,
            "stat_cost": None,
            "entity_energy_price": None,
            "number_energy_price": None,
        }

    if name:
        item["name"] = name
    return item


async def async_add(
    hass: HomeAssistant, place: str, items: list[dict[str, Any]]
) -> str | None:
    """Add meters to one list of the energy preferences, keeping what is there.

    Home Assistant replaces a list of the preferences with whatever it is
    handed, so the list goes back whole, with the new ones at the end. And
    it stores whatever it is handed, so the list is checked first, the way
    the energy settings' own save checks it. Nothing is awaited between
    reading the list and handing it back, so nothing is lost in between.

    Returns why it was refused, or None once it is saved.
    """
    manager = await async_get_manager(hass)
    key = PLACES[place].key
    current = list((manager.data or {}).get(key) or [])

    # Checked before, with an answer of the recorder awaited in between. A
    # request close by may have put the same meter on in the meantime.
    dashboard = on_dashboard(manager.data or {})
    if meanwhile := sorted(
        statistic
        for item in items
        for statistic in (
            item.get("stat_consumption") or item.get("stat_energy_from"),
            item.get("stat_rate"),
        )
        if statistic in dashboard
    ):
        return (
            f"{', '.join(meanwhile)} went on the energy dashboard just now, by "
            "another request, so nothing was saved. Ask again to see where "
            "things stand."
        )

    # The same for energy counted twice: another energy sensor of the same
    # power sensor, put on in the meantime, as any kind of meter.
    for item in items:
        meter = item.get("stat_consumption") or item.get("stat_energy_from")
        if meter and (twice := counted_twice(hass, manager.data or {}, meter)):
            return (
                f"{meter} was not added, and nothing was saved. {twice} That "
                "changed just now, by another request."
            )

    # And a device it is part of, taken off in the meantime: Home Assistant
    # stores the link all the same, and the part then counts on its own.
    listed = {item.get("stat_consumption") for item in [*current, *items]}
    if gone := sorted(
        {
            item["included_in_stat"]
            for item in items
            if item.get("included_in_stat") and item["included_in_stat"] not in listed
        }
    ):
        return (
            f"{', '.join(gone)} is not on the energy dashboard as an "
            "individual device, so nothing was saved: it may have been taken "
            "off just now. Ask again to see where things stand."
        )

    try:
        checked = checked_list(key, [*current, *items])
    except probatio.Invalid as err:
        return (
            "Home Assistant did not take the change, and nothing was saved: "
            f"{err}. spook__energy_validate shows what the energy dashboard "
            "says of its settings now."
        )

    await manager.async_update({key: checked})  # type: ignore[misc]
    return None


def checked_list(key: str, items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Return a list of the energy preferences, checked the way its own save does.

    Home Assistant stores whatever its manager is handed. Its websocket
    command, which the energy settings save through, checks first. Raises
    `probatio.Invalid` for what that check refuses.
    """
    if key == "energy_sources":
        return ENERGY_SOURCE_SCHEMA(items)
    return probatio.Schema([DEVICE_CONSUMPTION_SCHEMA])(items)
