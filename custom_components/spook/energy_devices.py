"""Spook - Your homie. The individual devices on the energy dashboard.

The energy dashboard's settings page adds them one at a time, by hand, and
takes them off again the same way. The actions and the assistant tools that
do the same go through here: with the checks of that settings page and of
the energy dashboard itself, writing the list of devices back whole, and
leaving the rest of the energy settings be. A change that changes nothing
writes nothing.
"""

from __future__ import annotations

import dataclasses
from typing import TYPE_CHECKING, Any, Final

import probatio
import voluptuous as vol

from homeassistant.components.energy.data import async_get_manager
from homeassistant.components.energy.validate import POWER_USAGE_UNITS
from homeassistant.components.recorder.statistics import valid_statistic_id
from homeassistant.components.sensor import DOMAIN as SENSOR_DOMAIN, SensorDeviceClass
from homeassistant.const import (
    ATTR_DEVICE_CLASS,
    ATTR_UNIT_OF_MEASUREMENT,
    STATE_UNAVAILABLE,
)
from homeassistant.core import split_entity_id, valid_entity_id
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import config_validation as cv

from .const import DOMAIN as SPOOK_DOMAIN
from .energy_preferences import devices_without
from .energy_tools import (
    PLACES,
    Checked,
    async_check,
    checked_list,
    counts_same_energy_as,
    on_dashboard,
    power_sensor_of,
)

if TYPE_CHECKING:
    from collections.abc import Iterable, Mapping

    from homeassistant.components.energy.data import EnergyManager
    from homeassistant.core import HomeAssistant

DEVICES: Final = "device_consumption"

#: What a device has besides its energy, as the settings page sets it: the
#: name the dashboard shows, its power sensor, and the device it is part of.
DEVICE_FIELDS: Final = ("name", "stat_rate", "included_in_stat")

# What only one device can have.
_OWN_FIELDS: Final = ("name", "stat_rate")


def statistic_id_validator(value: Any) -> str:
    """Return a statistic ID: an entity ID, or one without an entity.

    Like `sensor.fridge_energy`, or `tibber:energy_consumption_home` of an
    integration that hands the recorder statistics of its own. The settings
    page offers both.
    """
    value = cv.string(value).strip().lower()
    if valid_entity_id(value) or valid_statistic_id(value):
        return value
    msg = f"{value} is not an entity ID or a statistic ID"
    raise vol.Invalid(msg)


# Named, it has to name something: an empty list from a template that found
# nothing is a mistake, not a change to no devices.
STATISTIC_IDS: Final = vol.All(
    cv.ensure_list, [statistic_id_validator], vol.Length(min=1)
)


@dataclasses.dataclass(frozen=True, slots=True)
class AddedDevices:
    """What adding devices changed on the energy dashboard."""

    #: The devices that went on it.
    added: list[str]
    #: The devices on it already, of which a field changed.
    changed: list[str]


@dataclasses.dataclass(frozen=True, slots=True)
class RemovedDevices:
    """What removing devices changed on the energy dashboard."""

    #: The devices taken off it.
    removed: list[str]
    #: The devices that were part of one of those, and no longer say so.
    no_longer_part_of: list[str]


def _check_sensor(hass: HomeAssistant, statistic_id: str) -> None:
    """Raise when this is no energy sensor, before the dashboard's own check.

    A statistic without an entity, like that of an energy supplier, has no
    state to look at. The dashboard's own check looks at its statistics.
    """
    if not valid_entity_id(statistic_id):
        return

    if split_entity_id(statistic_id)[0] != SENSOR_DOMAIN:
        raise ServiceValidationError(
            translation_domain=SPOOK_DOMAIN,
            translation_key="energy_device_not_a_sensor",
            translation_placeholders={"statistic_id": statistic_id},
        )

    if (state := hass.states.get(statistic_id)) is None:
        raise ServiceValidationError(
            translation_domain=SPOOK_DOMAIN,
            translation_key="energy_device_not_found",
            translation_placeholders={"statistic_id": statistic_id},
        )

    # What it measures and in which unit cannot be read now. The dashboard's
    # own check would stop here too.
    if state.state == STATE_UNAVAILABLE:
        raise ServiceValidationError(
            translation_domain=SPOOK_DOMAIN,
            translation_key="energy_device_unavailable",
            translation_placeholders={"statistic_id": statistic_id},
        )

    if state.attributes.get(ATTR_DEVICE_CLASS) == SensorDeviceClass.POWER:
        raise ServiceValidationError(
            translation_domain=SPOOK_DOMAIN,
            translation_key="energy_device_power_sensor",
            translation_placeholders={"statistic_id": statistic_id},
        )


# One error for each thing the check can find, written out, so a test sees
# every one of them has its text.
def _not_taken(  # noqa: PLR0911 # pylint: disable=too-many-return-statements
    statistic_id: str, issue_type: str, detail: Any
) -> ServiceValidationError:
    """Return the error for what the energy dashboard's own check found."""
    found = str(detail) if detail is not None else "none"

    if issue_type == "recorder_untracked":
        return ServiceValidationError(
            translation_domain=SPOOK_DOMAIN,
            translation_key="energy_device_not_recorded",
            translation_placeholders={"statistic_id": statistic_id},
        )
    if issue_type == "entity_unexpected_device_class":
        return ServiceValidationError(
            translation_domain=SPOOK_DOMAIN,
            translation_key="energy_device_not_energy",
            translation_placeholders={
                "statistic_id": statistic_id,
                "device_class": found,
            },
        )
    if issue_type.startswith("entity_unexpected_unit"):
        return ServiceValidationError(
            translation_domain=SPOOK_DOMAIN,
            translation_key="energy_device_unit",
            translation_placeholders={"statistic_id": statistic_id, "unit": found},
        )
    if issue_type == "entity_unexpected_state_class":
        return ServiceValidationError(
            translation_domain=SPOOK_DOMAIN,
            translation_key="energy_device_state_class",
            translation_placeholders={
                "statistic_id": statistic_id,
                "state_class": found,
            },
        )
    if issue_type == "entity_state_class_measurement_no_last_reset":
        return ServiceValidationError(
            translation_domain=SPOOK_DOMAIN,
            translation_key="energy_device_no_last_reset",
            translation_placeholders={"statistic_id": statistic_id},
        )
    if issue_type == "statistic_not_checked":
        return ServiceValidationError(
            translation_domain=SPOOK_DOMAIN,
            translation_key="energy_device_recorder_busy",
            translation_placeholders={"statistic_id": statistic_id},
        )
    if issue_type == "statistic_without_sum":
        return ServiceValidationError(
            translation_domain=SPOOK_DOMAIN,
            translation_key="energy_device_no_sum",
            translation_placeholders={"statistic_id": statistic_id},
        )
    if issue_type in ("statistic_not_found", "entity_not_defined"):
        return ServiceValidationError(
            translation_domain=SPOOK_DOMAIN,
            translation_key="energy_device_not_found",
            translation_placeholders={"statistic_id": statistic_id},
        )
    return ServiceValidationError(
        translation_domain=SPOOK_DOMAIN,
        translation_key="energy_device_not_taken",
        translation_placeholders={"statistic_id": statistic_id, "issue": issue_type},
    )


def _check_power(
    hass: HomeAssistant, devices: list[dict[str, Any]], power: str, owners: set[str]
) -> None:
    """Raise when this sensor cannot be the power sensor of these devices.

    A sensor that measures power, and not the power sensor of another
    device: the settings page leaves those out of its list.
    """
    state = hass.states.get(power) if valid_entity_id(power) else None
    if state is None or split_entity_id(power)[0] != SENSOR_DOMAIN:
        raise ServiceValidationError(
            translation_domain=SPOOK_DOMAIN,
            translation_key="energy_device_power_not_found",
            translation_placeholders={"stat_rate": power},
        )

    if state.attributes.get(ATTR_DEVICE_CLASS) != SensorDeviceClass.POWER:
        raise ServiceValidationError(
            translation_domain=SPOOK_DOMAIN,
            translation_key="energy_device_power_not_power",
            translation_placeholders={"stat_rate": power},
        )

    # The settings page only offers a sensor in a unit of power.
    unit = state.attributes.get(ATTR_UNIT_OF_MEASUREMENT)
    if unit not in POWER_USAGE_UNITS[SensorDeviceClass.POWER]:
        raise ServiceValidationError(
            translation_domain=SPOOK_DOMAIN,
            translation_key="energy_device_power_unit",
            translation_placeholders={"stat_rate": power, "unit": unit or "none"},
        )

    for device in devices:
        if device.get("stat_rate") == power and device["stat_consumption"] not in (
            owners
        ):
            raise ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="energy_device_power_taken",
                translation_placeholders={
                    "stat_rate": power,
                    "device": device["stat_consumption"],
                },
            )


def _part_of(devices: list[dict[str, Any]], statistic_id: str) -> set[str]:
    """Return the devices that are part of this one, and those part of them."""
    found: set[str] = set()
    looking_at = {statistic_id}
    while looking_at:
        inside = {
            device["stat_consumption"]
            for device in devices
            if device.get("included_in_stat") in looking_at
        }
        looking_at = inside - found
        found |= inside
    return found


def check_upstream(
    devices: list[dict[str, Any]], upstream: str, statistic_ids: list[str]
) -> None:
    """Raise when these devices cannot be part of this one.

    The settings page offers the devices on the list, other than the
    device itself and those that are part of it: a device that is part of
    itself counts its own energy over and over.
    """
    if upstream in statistic_ids:
        raise ServiceValidationError(
            translation_domain=SPOOK_DOMAIN,
            translation_key="energy_device_upstream_itself",
            translation_placeholders={"included_in_stat": upstream},
        )

    if all(device["stat_consumption"] != upstream for device in devices):
        raise ServiceValidationError(
            translation_domain=SPOOK_DOMAIN,
            translation_key="energy_device_upstream_not_listed",
            translation_placeholders={"included_in_stat": upstream},
        )

    for statistic_id in statistic_ids:
        if upstream in _part_of(devices, statistic_id):
            raise ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="energy_device_upstream_inside",
                translation_placeholders={
                    "included_in_stat": upstream,
                    "statistic_id": statistic_id,
                },
            )


def _check_new(
    hass: HomeAssistant, preferences: Mapping[str, Any], statistic_id: str
) -> None:
    """Raise when a device going on the list would count energy twice."""
    if statistic_id in on_dashboard(preferences):
        raise ServiceValidationError(
            translation_domain=SPOOK_DOMAIN,
            translation_key="energy_device_elsewhere",
            translation_placeholders={"statistic_id": statistic_id},
        )

    if (other := counts_same_energy_as(hass, preferences, statistic_id)) is not None:
        raise ServiceValidationError(
            translation_domain=SPOOK_DOMAIN,
            translation_key="energy_device_counted_twice",
            translation_placeholders={"statistic_id": statistic_id, "other": other},
        )


async def async_add_devices(
    hass: HomeAssistant,
    statistic_ids: Iterable[str],
    fields: Mapping[str, str | None],
    *,
    checked: Mapping[str, Checked] | None = None,
    place: str = "device",
) -> AddedDevices:
    """Put devices on the energy dashboard, or set what they have if on it.

    `fields` holds what is given of `DEVICE_FIELDS`: what is left out stays
    as it is, None takes it away. A new energy sensor made from a power
    sensor brings that power sensor along, like the assistant tool does,
    unless a power sensor is given. Every device is checked before the
    list is written, once: one that is refused keeps all of them off.

    `checked` is what the energy dashboard's own check said of them, when
    the caller asked already: the recorder is asked once.

    `place` is the list they go on: individual devices of electricity by
    default, or those of water or gas. Those have no power sensor.

    Raises `ServiceValidationError` with why it is refused.
    """
    wanted = list(dict.fromkeys(statistic_ids))
    if len(wanted) > 1:
        for field in _OWN_FIELDS:
            if fields.get(field) is not None:
                raise ServiceValidationError(
                    translation_domain=SPOOK_DOMAIN,
                    translation_key="energy_device_one_only",
                    translation_placeholders={"field": field},
                )

    key = PLACES[place].key
    manager = await async_get_manager(hass)
    listed = {
        device["stat_consumption"] for device in (manager.data or {}).get(key) or []
    }

    # A device on the list already is not checked again: it is there, and
    # what it gets now is checked with the rest below.
    await _async_check_sensors(
        hass,
        [statistic_id for statistic_id in wanted if statistic_id not in listed],
        checked,
        place,
    )

    # Read again, with the recorder's answer awaited in between, and nothing
    # awaited from here until it is written: a request close by may have
    # changed the list in the meantime, and that change stays.
    preferences = manager.data or {}
    devices = [dict(device) for device in preferences.get(key) or []]

    # One that was on the list, and skipped the checks for that, may have
    # been taken off in the meantime. It would go on again unchecked.
    still_listed = {device["stat_consumption"] for device in devices}
    if any(
        statistic_id in listed and statistic_id not in still_listed
        for statistic_id in wanted
    ):
        raise ServiceValidationError(
            translation_domain=SPOOK_DOMAIN,
            translation_key="energy_devices_changed_meanwhile",
        )

    _check_fields(hass, devices, wanted, fields)

    done = _add_or_set(hass, {**preferences, key: devices}, wanted, fields, place)
    if not done.added and not done.changed:
        return done

    await _async_write(manager, devices, key)
    return done


def _add_or_set(
    hass: HomeAssistant,
    preferences: Mapping[str, Any],
    wanted: list[str],
    fields: Mapping[str, str | None],
    place: str,
) -> AddedDevices:
    """Put the devices on the list in the preferences, or set what they have.

    The list is changed where it is, nothing is written yet.
    """
    devices: list[dict[str, Any]] = preferences[PLACES[place].key]
    added: list[str] = []
    changed: list[str] = []
    for statistic_id in wanted:
        device = next(
            (item for item in devices if item["stat_consumption"] == statistic_id),
            None,
        )
        if device is None:
            # Looked at again, as it is now: it may have gone unavailable
            # while the recorder answered.
            _check_sensor(hass, statistic_id)
            # With the devices of this call that went before it: two energy
            # sensors of one power sensor in the same call count it twice too.
            _check_new(hass, preferences, statistic_id)
            device = _new_device(hass, devices, statistic_id, fields, place)
            devices.append(device)
            added.append(statistic_id)
        elif _set_fields(device, fields):
            changed.append(statistic_id)
    return AddedDevices(added=added, changed=changed)


async def _async_check_sensors(
    hass: HomeAssistant,
    statistic_ids: list[str],
    checked: Mapping[str, Checked] | None,
    place: str,
) -> None:
    """Raise when one of these cannot go on the energy dashboard as a device.

    What it is first, then the energy dashboard's own check, the one its
    settings page shows, with the recorder's statistics.
    """
    if not statistic_ids:
        return

    for statistic_id in statistic_ids:
        _check_sensor(hass, statistic_id)

    if checked is None or not set(statistic_ids) <= set(checked):
        checked = await async_check(hass, statistic_ids, place)
    for statistic_id in statistic_ids:
        if blocking := checked[statistic_id].blocking:
            issue_type, detail = next(iter(blocking.items()))
            raise _not_taken(statistic_id, issue_type, detail)


def _check_fields(
    hass: HomeAssistant,
    devices: list[dict[str, Any]],
    statistic_ids: list[str],
    fields: Mapping[str, str | None],
) -> None:
    """Raise when the devices cannot have what is given for them."""
    if (power := fields.get("stat_rate")) is not None:
        _check_power(hass, devices, power, set(statistic_ids))

    if (upstream := fields.get("included_in_stat")) is not None:
        check_upstream(devices, upstream, statistic_ids)


def _new_device(
    hass: HomeAssistant,
    devices: list[dict[str, Any]],
    statistic_id: str,
    fields: Mapping[str, str | None],
    place: str,
) -> dict[str, Any]:
    """Return a device for the list, shaped the way the settings page writes it.

    An energy sensor made from a power sensor shows that power sensor,
    unless one is given, or none. Only one the settings page would offer:
    nobody asked for it, so one in a unit that is not power, or in none,
    is left off rather than refusing the device.
    """
    device: dict[str, Any] = {"stat_consumption": statistic_id}

    if (
        place == "device"
        and "stat_rate" not in fields
        and (power := power_sensor_of(hass, statistic_id)) is not None
    ):
        try:
            _check_power(hass, devices, power, {statistic_id})
        except ServiceValidationError:
            pass
        else:
            device["stat_rate"] = power

    _set_fields(device, fields)
    return device


def _set_fields(device: dict[str, Any], fields: Mapping[str, str | None]) -> bool:
    """Set what is given on a device, and return whether that changed it."""
    before = dict(device)
    for field in DEVICE_FIELDS:
        if field not in fields:
            continue
        if (value := fields[field]) is None:
            device.pop(field, None)
        else:
            device[field] = value
    return device != before


async def _async_write(
    manager: EnergyManager, devices: list[dict[str, Any]], key: str
) -> None:
    """Write the list of devices, checked the way the settings page's save is."""
    try:
        checked = checked_list(key, devices)
    except probatio.Invalid as err:
        raise ServiceValidationError(
            translation_domain=SPOOK_DOMAIN,
            translation_key="energy_devices_not_taken",
            translation_placeholders={"error": str(err)},
        ) from err

    await manager.async_update({key: checked})  # type: ignore[misc]


async def async_remove_devices(
    hass: HomeAssistant,
    statistic_ids: Iterable[str],
    places: Iterable[str] = ("device",),
) -> RemovedDevices:
    """Take devices off the energy dashboard, the way its settings page does.

    The devices that were part of one of them stay on, and stop saying so.
    A device that is not on it is no change. Its statistics stay, with all
    their history, as they do when it is taken off by hand.

    `places` are the lists of devices to look in: electricity by default,
    or those of water and gas too. Each list only ever points within itself.
    """
    manager = await async_get_manager(hass)
    wanted = list(dict.fromkeys(statistic_ids))

    update: dict[str, list[dict[str, Any]]] = {}
    removed: list[str] = []
    no_longer_part_of: list[str] = []
    for place in places:
        key = PLACES[place].key
        devices = list((manager.data or {}).get(key) or [])
        listed = {device["stat_consumption"] for device in devices}
        if not (
            gone := [statistic_id for statistic_id in wanted if statistic_id in listed]
        ):
            continue

        removed.extend(gone)
        no_longer_part_of.extend(
            device["stat_consumption"]
            for device in devices
            if device.get("included_in_stat") in gone
            and device["stat_consumption"] not in gone
        )
        update[key] = devices_without(devices, set(gone))

    if update:
        await manager.async_update(update)  # type: ignore[arg-type]
    return RemovedDevices(removed=removed, no_longer_part_of=no_longer_part_of)
