"""Spook - Your homie. Batteries that ran low, and stayed low.

Read again on the five minute tick of the gathering, and whenever something
else moves it. A battery runs down over weeks, so it needs no listener of
its own.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import timedelta
import math
from typing import TYPE_CHECKING, Final

from homeassistant.const import PERCENTAGE, STATE_OFF, STATE_ON
from homeassistant.core import callback
from homeassistant.helpers import device_registry as dr, entity_registry as er

from ..readings import share_reading

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

    from ..lasts import Lasts
    from ..readings import Reading

LOW_BATTERIES: Final = "low_batteries"

# A battery low for an evening is somebody who has not got to it yet. The
# day is Spook's.
_LASTS: Final = timedelta(hours=24)

# The one number in Core (`components/homekit/const.py:81`), and the one the
# frontend's maintenance view uses (`maintenance-view-strategy.ts:41`).
LOW_AT_OR_BELOW: Final = 20

# The device classes Home Assistant's own battery conditions read
# (`components/battery/condition.py:17-29`).
_BATTERY: Final = "battery"
_BATTERY_CHARGING: Final = "battery_charging"

# A phone is low every day, and so is a robot on its way to its dock. They
# charge themselves, or their owner does without being told.
_RECHARGEABLE_PLATFORMS: Final = frozenset({"mobile_app"})
_RECHARGEABLE_DOMAINS: Final = frozenset({"vacuum", "lawn_mower"})


@dataclass(slots=True)
class _BatteryDevice:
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
def _async_battery_devices(hass: HomeAssistant) -> dict[str, _BatteryDevice]:
    """Return every enabled device with a battery that does not charge itself.

    From the registries, not the states: a reload has every entity
    unavailable for a moment, and the device is still the same device.
    """
    devices: dict[str, _BatteryDevice] = {}
    for entry in er.async_get(hass).entities.values():
        if entry.device_id is None:
            continue

        # A disabled charging sensor or robot still says what the device is.
        if _is_rechargeable(entry):
            devices.setdefault(entry.device_id, _BatteryDevice()).rechargeable = True
            continue

        if entry.disabled or _device_class(entry) != _BATTERY:
            continue

        device = devices.setdefault(entry.device_id, _BatteryDevice())
        if entry.platform in _RECHARGEABLE_PLATFORMS:
            device.rechargeable = True
        elif entry.domain == "binary_sensor":
            device.low_sensors.append(entry.entity_id)
        # Home Assistant only allows percent for a battery sensor
        # (`components/sensor/const.py:660`). Another unit is no level.
        elif entry.domain == "sensor" and entry.unit_of_measurement in (
            None,
            PERCENTAGE,
        ):
            device.level_sensors.append(entry.entity_id)

    device_registry = dr.async_get(hass)
    return {
        device_id: device
        for device_id, device in devices.items()
        if not device.rechargeable
        and (device.low_sensors or device.level_sensors)
        and (registered := device_registry.async_get(device_id)) is not None
        and not registered.disabled
    }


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
def _async_is_low(hass: HomeAssistant, device: _BatteryDevice) -> bool | None:
    """Return whether the battery of a device is low, or None if it cannot say.

    The device's own word on it decides, when it has one. Otherwise the
    level does.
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
            levels.append(level <= LOW_AT_OR_BELOW)

    return _low_or_cannot_say(levels)


@callback
def async_read_batteries(hass: HomeAssistant, lasts: Lasts) -> dict[str, Reading]:
    """Return the share of battery devices whose battery is not low.

    A device counts once its battery has been low for a day. One that cannot
    say right now, unavailable or unknown, is not judged and keeps its
    timer. One that is not low any more, charges itself, or is gone starts
    over.
    """
    devices = _async_battery_devices(hass)
    lasts.async_forget_all_but(LOW_BATTERIES, devices)

    healthy = 0
    total = 0
    for device_id, device in devices.items():
        if (low := _async_is_low(hass, device)) is None:
            continue

        total += 1
        if not low:
            lasts.async_forget(LOW_BATTERIES, device_id)
            healthy += 1
        elif not lasts.async_has_lasted(LOW_BATTERIES, device_id, _LASTS):
            healthy += 1

    return {LOW_BATTERIES: share_reading(healthy, total)}
