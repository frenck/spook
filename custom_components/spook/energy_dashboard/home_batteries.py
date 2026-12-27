"""Spook - Your homie. The home batteries: the ones that store energy for the home.

A home battery stores solar or grid energy, and is run down on purpose. At
10 percent it does what it was bought for, and nobody goes out to replace
it. So it is never a low battery, wherever Spook judges one.

Which ones those are comes from two places. The energy dashboard knows: its
battery sources. And the device itself tells, by what it measures next to a
battery level, see `_measures_a_home_battery`. A thermostat measures no
battery power, an inverter does.

Both are kept, not worked out per ask. The energy settings are read once,
and again whenever they are saved or the energy integration loads after
Spook. The devices are looked at once, and after that one at a time, when
one of their sensors comes, goes or changes.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, replace
import re
from typing import TYPE_CHECKING, Any, Final

from homeassistant.components.energy.data import async_get_manager
from homeassistant.components.sensor import (
    DOMAIN as SENSOR_DOMAIN,
    SensorDeviceClass,
)
from homeassistant.const import EVENT_COMPONENT_LOADED
from homeassistant.core import callback
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.dispatcher import (
    async_dispatcher_connect,
    async_dispatcher_send,
)
from homeassistant.util.hass_dict import HassKey

from .core_format import preferences_of
from .preferences import SIGNAL_ENERGY_SETTINGS_SAVED, async_follow_energy_settings

if TYPE_CHECKING:
    from collections.abc import Iterable, Mapping

    from homeassistant.core import CALLBACK_TYPE, Event, HomeAssistant

#: Sent when the home batteries, or their devices, are others than before.
SIGNAL_HOME_BATTERIES_CHANGED = "spook_home_batteries_changed"


@dataclass(frozen=True, slots=True)
class HomeBatteries:
    """The home batteries, by where Spook knows them from."""

    #: What the battery sources of the energy settings name.
    names: frozenset[str] = frozenset()
    #: The devices of those.
    named: frozenset[str] = frozenset()
    #: The devices that are one by what they measure.
    measured: frozenset[str] = frozenset()

    @property
    def devices(self) -> frozenset[str]:
        """Return every device that is a home battery."""
        return self.named | self.measured


# Empty until read.
DATA_HOME_BATTERIES: HassKey[HomeBatteries] = HassKey("spook_home_batteries")

_BATTERY: Final = SensorDeviceClass.BATTERY
_STORED_ENERGY: Final = SensorDeviceClass.ENERGY_STORAGE
_POWER_OR_ENERGY: Final = frozenset({SensorDeviceClass.POWER, SensorDeviceClass.ENERGY})
_ELECTRICITY: Final = _POWER_OR_ENERGY | {SensorDeviceClass.CURRENT}

# The device classes that can make a device a home battery, or no longer.
_TELLING: Final = _ELECTRICITY | {_BATTERY, _STORED_ENERGY}

# What of an entity decides it.
_TELLING_FIELDS: Final = frozenset(
    {
        "device_class",
        "device_id",
        "original_device_class",
        "original_name",
        "translation_key",
        "unique_id",
    }
)

# The power or energy that goes in or out of a battery, by what integrations
# call it: `battery_power`, `HomeBat_P`, `storage_discharge_today`.
_OF_A_BATTERY: Final = re.compile(r"batt|storage|charg|(?:^|[^a-z])bat(?:[^a-z]|$)")

# A level of stored energy, by what integrations call it: `battery_soc`,
# `state_of_charge_pct`. The battery a device runs on is a `battery`, or a
# `battery_level`, never a state of charge. Splitting words turns `SoC` into
# `so_c`.
_STATE_OF_CHARGE: Final = re.compile(
    r"(?:^|[^a-z])so_?c(?:[^a-z]|$)|stat(?:e|ement)[^a-z]?of[^a-z]?(?:charge|energy)"
)

# Where a word starts in a name like `socPercent`.
_NEW_WORD: Final = re.compile(r"(?<=[a-z])(?=[A-Z])")


def _named_in(value: Any) -> set[str]:
    """Return every entity and statistic a part of the energy settings names.

    By the names of the settings: a key beginning `stat_` holds a statistic
    ID, one beginning `entity_` an entity ID. Also inside `power_config`, so
    a meter Home Assistant adds to a battery later is found without a change
    here.
    """
    found: set[str] = set()
    if isinstance(value, list):
        for item in value:
            found |= _named_in(item)
    elif isinstance(value, dict):
        for key, setting in value.items():
            if key.startswith(("stat_", "entity_")) and isinstance(setting, str):
                found.add(setting)
            else:
                found |= _named_in(setting)
    return found


def home_battery_names(preferences: Mapping[str, Any]) -> frozenset[str]:
    """Return what the battery sources of the energy settings name."""
    return frozenset(
        name
        for source in preferences.get("energy_sources") or []
        if source.get("type") == "battery"
        for name in _named_in(source)
    )


@callback
def _async_known(hass: HomeAssistant) -> HomeBatteries:
    """Return the home batteries as last read, none before that."""
    return hass.data.get(DATA_HOME_BATTERIES, HomeBatteries())


def _device_class(entry: er.RegistryEntry) -> str | None:
    """Return the device class of an entity, the user's own first."""
    return entry.device_class or entry.original_device_class


def _tells(entry: er.RegistryEntry) -> bool:
    """Return whether an entity can make its device a home battery.

    A sensor only: a binary sensor with device class power says there is
    power, like a plug in a thermostat, and measures nothing.
    """
    return entry.domain == SENSOR_DOMAIN and _device_class(entry) in _TELLING


def _is_called(entry: er.RegistryEntry, pattern: re.Pattern[str]) -> bool:
    """Return whether an integration calls an entity something.

    By its unique ID and its translation key, which stay the same in every
    language, and whatever somebody renames it to. And by the name the
    integration gave it, for the ones with a bare number for an ID.
    """
    return any(
        pattern.search(_NEW_WORD.sub("_", called).lower()) is not None
        for called in (entry.unique_id, entry.translation_key, entry.original_name)
        if called
    )


def _measures_a_home_battery(entries: Iterable[er.RegistryEntry]) -> bool:
    """Return whether a device is a home battery, by what its sensors measure.

    It has a battery level, and besides that one of these:

    - Stored energy.
    - The power or the energy of a battery, like `battery_power`.
    - A level that is a state of charge, next to anything electric. Like a
      battery whose power is just called power.

    So not an energy meter that runs on a battery: it measures power and
    energy of the home, and its level is that of a `battery`.

    It need not be a battery: an inverter, a car or a forecast of one is not
    a thing that runs on a battery either, so its level is never low. A
    disabled sensor still says what the device is.
    """
    by_class: dict[str | None, list[er.RegistryEntry]] = defaultdict(list)
    for entry in entries:
        if _tells(entry):
            by_class[_device_class(entry)].append(entry)

    if not (levels := by_class.get(_BATTERY)):
        return False

    if _STORED_ENERGY in by_class:
        return True

    if any(
        _is_called(entry, _OF_A_BATTERY)
        for device_class in _POWER_OR_ENERGY
        for entry in by_class.get(device_class, ())
    ):
        return True

    return not _ELECTRICITY.isdisjoint(by_class) and any(
        _is_called(level, _STATE_OF_CHARGE) for level in levels
    )


@callback
def _async_measured(
    hass: HomeAssistant, device_ids: Iterable[str | None]
) -> frozenset[str]:
    """Return which of these devices are a home battery by what they measure."""
    registry = er.async_get(hass)
    return frozenset(
        device_id
        for device_id in device_ids
        if device_id is not None
        and _measures_a_home_battery(
            er.async_entries_for_device(
                registry, device_id, include_disabled_entities=True
            )
        )
    )


@callback
def _async_keep(hass: HomeAssistant, known: HomeBatteries) -> None:
    """Keep the home batteries, and say so when they are others than before."""
    before = _async_known(hass)
    hass.data[DATA_HOME_BATTERIES] = known
    if (known.names, known.devices) != (before.names, before.devices):
        async_dispatcher_send(hass, SIGNAL_HOME_BATTERIES_CHANGED)


@callback
def _async_note(hass: HomeAssistant, names: frozenset[str]) -> None:
    """Keep what the energy settings name, and the devices of that.

    The device of anything a battery source names, so every battery sensor of
    that device counts, not only the meters. A statistic that is no entity,
    like one an integration imports, has no device to give.
    """
    registry = er.async_get(hass)
    named = frozenset(
        entry.device_id
        for name in names
        if (entry := registry.async_get(name)) is not None
        and entry.device_id is not None
    )

    _async_keep(hass, replace(_async_known(hass), names=names, named=named))


async def _async_read(hass: HomeAssistant) -> None:
    """Read the energy settings again for the home batteries.

    Without the energy integration there is no energy dashboard, and no
    home battery in it.
    """
    preferences: Mapping[str, Any] = {}
    if "energy" in hass.config.components:
        preferences = preferences_of(await async_get_manager(hass))

    _async_note(hass, home_battery_names(preferences))


@callback
def _may_change_measured(data: Mapping[str, Any]) -> bool:
    """Return whether a change to an entity can change what its device measures."""
    return data["action"] != "update" or not _TELLING_FIELDS.isdisjoint(data["changes"])


@callback
def _async_follow_measured(hass: HomeAssistant) -> CALLBACK_TYPE:
    """Find the home batteries by what they measure, and follow that.

    Every device with a battery level once, then only the ones a change is
    about. Returns what stops it.
    """

    @callback
    def _async_entity_changed(event: Event[Mapping[str, Any]]) -> None:
        """Look again at the devices one entity came to, left, or changed on."""
        entity_id, action = event.data["entity_id"], event.data["action"]
        entry = er.async_get(hass).async_get(entity_id)
        if action == "create" and (entry is None or not _tells(entry)):
            return

        # What is gone does not say which device it was on. It can only have
        # been on a device that is no home battery without it, so one that is
        # known as one, and those are few.
        known = _async_known(hass)
        look_at: set[str | None] = set(known.measured)
        if entry is not None:
            look_at.add(entry.device_id)

        _async_keep(hass, replace(known, measured=_async_measured(hass, look_at)))

    with_a_level = {
        entry.device_id
        for entry in er.async_get(hass).entities.values()
        if entry.domain == SENSOR_DOMAIN and _device_class(entry) == _BATTERY
    }
    _async_keep(
        hass,
        replace(_async_known(hass), measured=_async_measured(hass, with_a_level)),
    )

    return hass.bus.async_listen(
        er.EVENT_ENTITY_REGISTRY_UPDATED,
        _async_entity_changed,
        event_filter=_may_change_measured,
    )


async def async_setup_home_batteries(hass: HomeAssistant) -> CALLBACK_TYPE:
    """Read the home batteries, and again whenever they can have changed.

    Returns what stops that, and forgets them.
    """

    async def _async_follow() -> None:
        await _async_read(hass)
        await async_follow_energy_settings(hass)

    @callback
    def _async_energy_loaded(event: Event[Mapping[str, Any]]) -> None:
        """Read what the energy integration has, once it loads after Spook."""
        if event.data["component"] == "energy":
            hass.async_create_task(_async_follow(), eager_start=True)

    @callback
    def _async_names_moved(data: Mapping[str, Any]) -> bool:
        """Return whether a change to an entity is one the batteries name."""
        names = _async_known(hass).names
        return data["entity_id"] in names or data.get("old_entity_id") in names

    @callback
    def _async_entity_changed(_event: Event[Mapping[str, Any]]) -> None:
        """Find the devices again: one of the meters moved, came or went."""
        _async_note(hass, _async_known(hass).names)

    async def _async_settings_saved() -> None:
        await _async_read(hass)

    stops = [
        async_dispatcher_connect(
            hass, SIGNAL_ENERGY_SETTINGS_SAVED, _async_settings_saved
        ),
        hass.bus.async_listen(EVENT_COMPONENT_LOADED, _async_energy_loaded),
        hass.bus.async_listen(
            er.EVENT_ENTITY_REGISTRY_UPDATED,
            _async_entity_changed,
            event_filter=_async_names_moved,
        ),
        _async_follow_measured(hass),
    ]

    if "energy" in hass.config.components:
        await _async_follow()

    @callback
    def _async_stop() -> None:
        while stops:
            stops.pop()()
        hass.data.pop(DATA_HOME_BATTERIES, None)

    return _async_stop


@callback
def async_home_batteries(hass: HomeAssistant) -> dict[str, list[str]]:
    """Return the home batteries the way a frontend reads them, sorted.

    `devices`, and `entities` for what the energy settings name: an entity
    without a device is a home battery on its own.
    """
    known = _async_known(hass)
    return {"devices": sorted(known.devices), "entities": sorted(known.names)}


@callback
def async_home_battery_devices(hass: HomeAssistant) -> frozenset[str]:
    """Return the devices that are a home battery.

    Cheap: kept, not read from the energy settings or the registry per ask.
    """
    return _async_known(hass).devices
