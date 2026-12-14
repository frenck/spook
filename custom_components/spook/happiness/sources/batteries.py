"""Spook - Your homie. Batteries that ran low, and stayed low.

Read again on the five minute tick of the gathering, and whenever something
else moves it. A battery runs down over weeks, so it needs no listener of
its own.
"""

from __future__ import annotations

from dataclasses import dataclass, field
import math
from typing import TYPE_CHECKING, Final

from homeassistant.const import PERCENTAGE, STATE_OFF, STATE_ON, EntityCategory
from homeassistant.core import callback
from homeassistant.helpers import device_registry as dr, entity_registry as er
from homeassistant.util import dt as dt_util

from ...base.settings import async_get_settings
from ...energy_dashboard.home_batteries import async_home_battery_devices
from ...issues.exclusions import async_get_exclusions
from ..readings import Found, FoundKind, found_reading

if TYPE_CHECKING:
    from collections.abc import Mapping

    from homeassistant.core import HomeAssistant

    from ..lasts import Lasts
    from ..readings import Reading

LOW_BATTERIES: Final = "low_batteries"

# The device classes Home Assistant's own battery conditions read
# (`components/battery/condition.py:17-29`).
_BATTERY: Final = "battery"
_BATTERY_CHARGING: Final = "battery_charging"

# A phone is low every day, and so is a robot on its way to its dock. They
# charge themselves, or their owner does without being told.
_RECHARGEABLE_PLATFORMS: Final = frozenset({"mobile_app"})
_RECHARGEABLE_DOMAINS: Final = frozenset({"vacuum", "lawn_mower"})


@dataclass(slots=True)
class BatteryDevice:
    """The battery entities of one device, and whether it charges itself."""

    low_sensors: list[str] = field(default_factory=list)
    level_sensors: list[str] = field(default_factory=list)
    rechargeable: bool = False


def _device_class(entry: er.RegistryEntry) -> str | None:
    """Return the device class of an entity, the user's own first."""
    return entry.device_class or entry.original_device_class


def _is_rechargeable(entry: er.RegistryEntry) -> bool:
    """Return whether an entity tells its device charges, whatever it is."""
    if entry.domain in _RECHARGEABLE_DOMAINS:
        return True

    return entry.domain == "binary_sensor" and _device_class(entry) == _BATTERY_CHARGING


@callback
def async_devices_on_battery(hass: HomeAssistant) -> set[str]:
    """Return every device that runs on a battery, the ones that charge too.

    Not whether it is low: a phone runs on a battery, and is never low here.
    Read like `async_battery_devices`: a disabled battery entity says
    nothing, a disabled charging sensor or robot still says what it is.
    """
    return {
        entry.device_id
        for entry in er.async_get(hass).entities.values()
        if entry.device_id is not None
        and (
            _is_rechargeable(entry)
            or (not entry.disabled and _device_class(entry) == _BATTERY)
        )
    }


def _is_level(entry: er.RegistryEntry) -> bool:
    """Return whether an entity says it is a battery level, in percent.

    Home Assistant only allows percent for a battery sensor
    (`components/sensor/const.py:660`). Another unit is no level.
    """
    return (
        entry.domain == "sensor"
        and not entry.disabled
        and _device_class(entry) == _BATTERY
        and entry.unit_of_measurement in (None, PERCENTAGE)
    )


def _levels_among(sensors: list[er.RegistryEntry]) -> list[str]:
    """Return which battery sensors of one device are a level of its own battery.

    Per integration: one that adds a battery sensor to the device of another,
    like Battery Notes, says it again, and leaves nothing to doubt.

    One is taken at its word. Of several, the rest can be limits, targets or
    forecasts, with the same device class as the level. Home Assistant has an
    integration put the battery a device runs on under its diagnostics, so
    when all of them are there, each is a battery of its own: the packs of a
    lock, a keypad and its base. Otherwise nobody can tell, and none is.
    """
    by_integration: dict[str, list[er.RegistryEntry]] = {}
    for sensor in sensors:
        by_integration.setdefault(sensor.platform, []).append(sensor)

    return [
        sensor.entity_id
        for of_one in by_integration.values()
        if len(of_one) == 1
        or all(sensor.entity_category is EntityCategory.DIAGNOSTIC for sensor in of_one)
        for sensor in of_one
    ]


@callback
def async_doubtful_levels(hass: HomeAssistant, device_id: str) -> set[str]:
    """Return the battery sensors of a device that nobody can tell are a level.

    See `_levels_among`. What Spook's skip list or label keeps out is not
    among them, and leaves no doubt either.
    """
    exclusions = async_get_exclusions(hass)
    sensors = [
        entry
        for entry in er.async_entries_for_device(er.async_get(hass), device_id)
        if _is_level(entry) and not exclusions.is_excluded("entity", entry.entity_id)
    ]
    return {sensor.entity_id for sensor in sensors}.difference(_levels_among(sensors))


@callback
def async_every_battery_device(hass: HomeAssistant) -> dict[str, BatteryDevice]:
    """Return every device with a battery, what charges itself and all.

    From the registries, not the states: a reload has every entity
    unavailable for a moment, and the device is still the same device.

    What Spook's skip list or label keeps out is not read as a battery: the
    entity, or everything on its device, the device that one is part of, its
    area or its floor. The same as for Spook's repairs.
    """
    exclusions = async_get_exclusions(hass)
    devices: dict[str, BatteryDevice] = {}
    levels: dict[str, list[er.RegistryEntry]] = {}
    for entry in er.async_get(hass).entities.values():
        if entry.device_id is None:
            continue

        # A disabled charging sensor or robot still says what the device is,
        # and so does one that is skipped.
        if _is_rechargeable(entry):
            devices.setdefault(entry.device_id, BatteryDevice()).rechargeable = True
            continue

        if entry.disabled or _device_class(entry) != _BATTERY:
            continue

        # A phone is still one with its own battery skipped.
        if entry.platform in _RECHARGEABLE_PLATFORMS:
            devices.setdefault(entry.device_id, BatteryDevice()).rechargeable = True

        if exclusions.is_excluded("entity", entry.entity_id):
            continue

        device = devices.setdefault(entry.device_id, BatteryDevice())
        if entry.domain == "binary_sensor":
            device.low_sensors.append(entry.entity_id)
        elif _is_level(entry):
            levels.setdefault(entry.device_id, []).append(entry)

    for device_id, sensors in levels.items():
        devices[device_id].level_sensors = _levels_among(sensors)

    return devices


@callback
def async_judged_battery_devices(
    hass: HomeAssistant, devices: Mapping[str, BatteryDevice]
) -> dict[str, BatteryDevice]:
    """Return which of these devices have a battery that can be low.

    Not one that charges itself, and not a home battery: that is run down on
    purpose.
    """
    device_registry = dr.async_get(hass)
    home_batteries = async_home_battery_devices(hass)
    return {
        device_id: device
        for device_id, device in devices.items()
        if not device.rechargeable
        and device_id not in home_batteries
        and (device.low_sensors or device.level_sensors)
        and (registered := device_registry.async_get(device_id)) is not None
        and not registered.disabled
    }


@callback
def async_battery_devices(hass: HomeAssistant) -> dict[str, BatteryDevice]:
    """Return every enabled device with a battery that can be low.

    Every judge of a low battery starts here, so they agree on what one is.
    """
    return async_judged_battery_devices(hass, async_every_battery_device(hass))


def _low_or_cannot_say(readings: list[bool | None]) -> bool | None:
    """Return whether any battery is low, or None if the rest cannot say.

    One that says low is low, whatever a sibling that is unavailable would
    have said. Only without one does an unknown leave it open.
    """
    if any(readings):
        return True

    if None in readings:
        return None

    return False


@callback
def async_battery_is_low(
    hass: HomeAssistant, device: BatteryDevice, low_at: int
) -> bool | None:
    """Return whether the battery of a device is low, or None if it cannot say.

    The device's own word on it decides, when it has one. Otherwise the
    level does: low at or below `low_at` percent. X-ray asks this too, so a
    device is low there when it is low here.
    """
    if device.low_sensors:
        low: list[bool | None] = []
        for entity_id in device.low_sensors:
            state = hass.states.get(entity_id)
            if state is None or state.state not in (STATE_ON, STATE_OFF):
                low.append(None)
            else:
                low.append(state.state == STATE_ON)

        return _low_or_cannot_say(low)

    levels: list[bool | None] = []
    for entity_id in device.level_sensors:
        # Unavailable and unknown are no number either.
        try:
            level = (
                float(state.state) if (state := hass.states.get(entity_id)) else None
            )
        except ValueError:
            level = None

        if level is None or not math.isfinite(level):
            levels.append(None)
        else:
            levels.append(level <= low_at)

    return _low_or_cannot_say(levels)


@callback
def async_read_batteries(hass: HomeAssistant, lasts: Lasts) -> dict[str, Reading]:
    """Return the share of battery devices whose battery is not low.

    A device counts once its battery has been low for a day, or the hours
    set. One that cannot say right now, unavailable or unknown, is not
    judged and keeps its timer. One that is not low any more, charges
    itself, or is gone starts over.
    """
    devices = async_battery_devices(hass)
    lasts.async_forget_all_but(LOW_BATTERIES, devices)
    settings = async_get_settings(hass)
    low_at = settings.low_battery_level
    counts_after = settings.happiness_counts_after

    total = 0
    found = []
    for device_id, device in devices.items():
        if (low := async_battery_is_low(hass, device, low_at)) is None:
            continue

        total += 1
        if not low:
            lasts.async_forget(LOW_BATTERIES, device_id)
            continue

        # Asking whether it lasted also notes the first sighting, so that comes
        # before asking when it was.
        found.append(
            Found(
                FoundKind.DEVICE,
                device_id,
                counts=lasts.async_has_lasted(LOW_BATTERIES, device_id, counts_after),
                first_seen=lasts.async_first_seen(LOW_BATTERIES, device_id),
            )
        )

    return {LOW_BATTERIES: found_reading(total, found, counts_after, dt_util.utcnow())}
