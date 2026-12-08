"""Spook - Your homie. What the energy settings name that is gone, and taking it out.

Home Assistant does not check what is written into the energy settings. A
battery without the meter for what goes in, or a grid connection with nothing
left on it, goes into storage as it is and breaks the energy dashboard. So
taking an entity out is done per setting, in the way that setting allows.
"""

from __future__ import annotations

import copy
from typing import TYPE_CHECKING, Any

from homeassistant.components.energy.data import async_get_manager
from homeassistant.components.energy.validate import async_validate
from homeassistant.core import callback
from homeassistant.helpers.dispatcher import async_dispatcher_send
from homeassistant.helpers.recorder import async_migration_in_progress
from homeassistant.util.hass_dict import HassKey

from ..recorder_database.questions import RecorderDidNotAnswer
from ..recorder_database.statistics_sources import async_known_to_home_assistant

if TYPE_CHECKING:
    from collections.abc import Mapping

    from homeassistant.core import HomeAssistant

#: Sent whenever the energy settings are saved, once
#: `async_follow_energy_settings` has been called.
SIGNAL_ENERGY_SETTINGS_SAVED = "spook_energy_settings_saved"

DATA_FOLLOWING_ENERGY_SETTINGS: HassKey[bool] = HassKey(
    "spook_following_energy_settings"
)

# The energy validation issue type raised when a referenced entity or
# statistic has no state at all: it was removed. Other issue types
# (unavailable, non-numeric, undefined statistics) are transient or are
# configuration choices rather than stale references.
_MISSING_ISSUE_TYPE = "entity_not_defined"


# Settings that can say "none": a price or a cost goes, the meter stays.
_CLEARABLE = (
    "stat_cost",
    "stat_compensation",
    "entity_energy_price",
    "entity_energy_price_export",
)
# Settings that can be left out altogether.
_OPTIONAL = ("stat_rate", "stat_soc", "entity_capacity", "included_in_stat")
# What a grid connection holds for each way the energy goes, in the unified
# form. Without its meter, the price of that way means nothing either.
_GRID_IMPORT = ("stat_energy_from", "stat_cost", "entity_energy_price")
_GRID_IMPORT_NUMBER = "number_energy_price"
_GRID_EXPORT = ("stat_energy_to", "stat_compensation", "entity_energy_price_export")
_GRID_EXPORT_NUMBER = "number_energy_price_export"
# What a battery measured per direction holds for each way the energy goes,
# seen from the battery: the meter, and the power sensor in `power_config`
# that goes with it. Home Assistant 2026.12 and later; before that a battery
# is only ever measured in total, and none of these are in the settings.
_BATTERY_CHARGING = (
    ("stat_energy_from_grid", "stat_rate_from_grid"),
    ("stat_energy_from_solar", "stat_rate_from_solar"),
)
_BATTERY_DISCHARGING = (
    ("stat_energy_to_home", "stat_rate_to_home"),
    ("stat_energy_to_grid", "stat_rate_to_grid"),
)


def _entity_settings_in(value: Any) -> set[str]:
    """Return the entities named anywhere in a part of the energy settings.

    Not only at the top of a source: a grid connection in the older form keeps
    its prices inside its flows.
    """
    found: set[str] = set()
    if isinstance(value, list):
        for item in value:
            found |= _entity_settings_in(item)
    elif isinstance(value, dict):
        for key, setting in value.items():
            if key.startswith("entity_") and isinstance(setting, str):
                found.add(setting)
            else:
                found |= _entity_settings_in(setting)
    return found


async def async_follow_energy_settings(hass: HomeAssistant) -> None:
    """Send `SIGNAL_ENERGY_SETTINGS_SAVED` whenever the energy settings are saved.

    Home Assistant tells a listener when they are, and raises no event for
    it. It has no way to take a listener out again either, so one goes in,
    once for as long as Home Assistant runs, and passes it on as a signal.
    Whoever wants to know connects to that, and can disconnect again.
    """
    if hass.data.get(DATA_FOLLOWING_ENERGY_SETTINGS):
        return

    manager = await async_get_manager(hass)

    # Asked again, with nothing awaited between here and the listener going
    # in: another caller may have put it in while the manager was fetched.
    # And only noted once it is in, so a manager that failed to load is
    # tried again the next time.
    if hass.data.get(DATA_FOLLOWING_ENERGY_SETTINGS):
        return

    async def _saved() -> None:
        async_dispatcher_send(hass, SIGNAL_ENERGY_SETTINGS_SAVED)

    manager.async_listen_updates(_saved)
    hass.data[DATA_FOLLOWING_ENERGY_SETTINGS] = True


async def async_has_energy_settings(hass: HomeAssistant) -> bool:
    """Return whether the energy settings hold a source or a device at all.

    Home Assistant has none until somebody saves the energy settings once,
    and has nothing to validate then.
    """
    preferences = (await async_get_manager(hass)).data
    if preferences is None:
        return False

    return any(
        preferences.get(part)
        for part in (
            "energy_sources",
            "device_consumption",
            "device_consumption_water",
            # Gas devices only exist from Home Assistant 2026.12.
            "device_consumption_gas",
        )
    )


async def _async_entity_settings(hass: HomeAssistant) -> set[str]:
    """Return the energy settings that name an entity, not a statistic.

    The settings say which is which by their own names: a key beginning
    `stat_` holds a statistic ID and one beginning `entity_` holds an entity
    that has to be there, because its value is read live while the dashboard
    adds things up.
    """
    return _entity_settings_in((await async_get_manager(hass)).data or {})


async def async_unknown_energy_entities(hass: HomeAssistant) -> set[str]:
    """Return what the energy settings name that Home Assistant does not know.

    Raises `RecorderDidNotAnswer` when the recorder does not answer in time,
    or is migrating its database and was not asked at all.
    """
    if async_migration_in_progress(hass):
        # Home Assistant's validation asks the recorder by itself, and there
        # is no time limit to put on that from here. Asked now, it can wait
        # for the whole migration, and the other repairs with it.
        msg = "The recorder is migrating its database"
        raise RecorderDidNotAnswer(msg)

    validation = await async_validate(hass)
    unknown: set[str] = set()
    for issues_group in (
        validation.energy_sources,
        validation.device_consumption,
        validation.device_consumption_water,
        # Gas devices only exist from Home Assistant 2026.12.
        getattr(validation, "device_consumption_gas", []),
    ):
        for issues in issues_group:
            if (issue := issues.issues.get(_MISSING_ISSUE_TYPE)) is not None:
                unknown.update(
                    affected for affected, _detail in issue.affected_entities
                )

    # Home Assistant reports "entity not defined" for anything it cannot find
    # a state for, and having no state covers more than being unknown: an
    # integration that has not finished setting up, an entity somebody
    # disabled, and an energy source fed by statistics that were published
    # straight into the recorder without an entity ever existing. The energy
    # dashboard draws that last one perfectly happily. Telling somebody their
    # working gas meter is unknown is a repair for a problem they do not have.
    # #1565.
    #
    # Not for a price, though. A price is read off the state as the dashboard
    # works, so statistics recorded under the same name do not make one work
    # and letting it off would hide a setting that is broken.
    unknown -= await async_known_to_home_assistant(
        hass,
        unknown - await _async_entity_settings(hass),
    )
    return unknown


def _without_power(setting: dict[str, Any], unknown: set[str]) -> None:
    """Drop power settings that lean on something unknown, in place.

    Home Assistant works the power sensor out of `power_config`, and writes
    the result into `stat_rate`. One without the other is no power setting.
    """
    if any(value in unknown for value in (setting.get("power_config") or {}).values()):
        setting.pop("power_config", None)
        setting.pop("stat_rate", None)


def _without_unknown(setting: dict[str, Any], unknown: set[str]) -> None:
    """Clear the prices and drop the extras that name something unknown."""
    for key in _CLEARABLE:
        if setting.get(key) in unknown:
            setting[key] = None
    for key in _OPTIONAL:
        if setting.get(key) in unknown:
            del setting[key]
    _without_power(setting, unknown)


def _legacy_grid(source: dict[str, Any], unknown: set[str]) -> dict[str, Any] | None:
    """Return a grid connection in the older form, without what is unknown."""
    flows = {
        "flow_from": "stat_energy_from",
        "flow_to": "stat_energy_to",
    }
    for flow_key, meter_key in flows.items():
        kept = []
        for flow in source.get(flow_key) or []:
            if flow.get(meter_key) in unknown:
                continue
            _without_unknown(flow, unknown)
            kept.append(flow)
        source[flow_key] = kept

    if "power" in source:
        kept_power = []
        for power in source["power"] or []:
            if power.get("stat_rate") in unknown:
                continue
            _without_power(power, unknown)
            if "stat_rate" in power or "power_config" in power:
                kept_power.append(power)
        source["power"] = kept_power

    if not (source["flow_from"] or source["flow_to"] or source.get("power")):
        return None
    return source


def _unified_grid(source: dict[str, Any], unknown: set[str]) -> dict[str, Any] | None:
    """Return a grid connection in the unified form, without what is unknown."""
    if source.get("stat_energy_from") in unknown:
        source.update(dict.fromkeys((*_GRID_IMPORT, _GRID_IMPORT_NUMBER)))
    if source.get("stat_energy_to") in unknown:
        source.update(dict.fromkeys((*_GRID_EXPORT, _GRID_EXPORT_NUMBER)))
    _without_unknown(source, unknown)

    if not (
        source.get("stat_energy_from")
        or source.get("stat_energy_to")
        or source.get("stat_rate")
        or source.get("power_config")
    ):
        return None
    return source


def _battery(source: dict[str, Any], unknown: set[str]) -> dict[str, Any] | None:
    """Return a battery without what is unknown, or None to drop it.

    Measured in total, a battery missing either of its two meters is no
    battery the dashboard can draw. Measured per direction, it needs at least
    one way in and one way out, and Home Assistant turns away a power sensor
    for a way that has no meter.
    """
    if any(
        source.get(meter) in unknown for meter in ("stat_energy_from", "stat_energy_to")
    ):
        return None

    directions = (*_BATTERY_CHARGING, *_BATTERY_DISCHARGING)
    measured_per_direction = any(meter in source for meter, _power in directions)

    power_config = source.get("power_config") or {}
    for meter, power in directions:
        if source.get(meter) in unknown:
            del source[meter]
            power_config.pop(power, None)
        if power_config.get(power) in unknown:
            del power_config[power]

    if measured_per_direction and not (
        any(meter in source for meter, _power in _BATTERY_CHARGING)
        and any(meter in source for meter, _power in _BATTERY_DISCHARGING)
    ):
        return None

    # With every way gone from it, the power config is empty, and an empty one
    # is no power setting. The rate worked out of it goes along.
    if "power_config" in source and not power_config:
        del source["power_config"]
        source.pop("stat_rate", None)

    _without_unknown(source, unknown)
    return source


def _source(source: dict[str, Any], unknown: set[str]) -> dict[str, Any] | None:
    """Return an energy source without what is unknown, or None to drop it."""
    if source.get("type") == "grid":
        if "flow_from" in source or "flow_to" in source:
            return _legacy_grid(source, unknown)
        return _unified_grid(source, unknown)

    if source.get("type") == "battery":
        return _battery(source, unknown)

    # Solar, gas and water cannot do without their meters.
    if any(
        source.get(meter) in unknown for meter in ("stat_energy_from", "stat_energy_to")
    ):
        return None

    _without_unknown(source, unknown)
    return source


def _devices(devices: list[dict[str, Any]], unknown: set[str]) -> list[dict[str, Any]]:
    """Return the devices without what is unknown.

    A device whose consumption is unknown goes. One that said it is part of
    such a device would then point at nothing, so it stops saying so.
    """
    dropped = {
        device.get("stat_consumption")
        for device in devices
        if device.get("stat_consumption") in unknown
    }
    kept = []
    for device in devices:
        if device.get("stat_consumption") in dropped:
            continue
        _without_unknown(device, unknown | dropped)
        kept.append(device)
    return kept


def devices_without(
    devices: list[dict[str, Any]], removed: set[str]
) -> list[dict[str, Any]]:
    """Return a list of devices without these, the way the energy settings do it.

    Taking a device off its settings page leaves the devices that were part
    of it on, and they stop saying so. Nothing else of them changes: a power
    sensor that happens to be the energy sensor of a device that goes, is
    still there. Not like taking out what is unknown, which is gone from
    every setting. The list passed in is left alone.
    """
    kept = []
    for device in copy.deepcopy(devices):
        if device.get("stat_consumption") in removed:
            continue
        if device.get("included_in_stat") in removed:
            del device["included_in_stat"]
        kept.append(device)
    return kept


def energy_preferences_without(
    preferences: Mapping[str, Any],
    unknown: set[str],
) -> dict[str, Any]:
    """Return the parts of the energy settings, without what is unknown.

    Only the parts the settings have are returned, ready to hand to the
    energy manager as an update. The settings passed in are left alone.
    """
    cleaned: dict[str, Any] = {}

    if "energy_sources" in preferences:
        sources = (
            _source(copy.deepcopy(source), unknown)
            for source in preferences["energy_sources"]
        )
        cleaned["energy_sources"] = [source for source in sources if source]

    for key in (
        "device_consumption",
        "device_consumption_water",
        "device_consumption_gas",
    ):
        if key in preferences:
            cleaned[key] = _devices(copy.deepcopy(preferences[key]), unknown)

    return cleaned


def _solar_forecasts_of(source: Mapping[str, Any]) -> list[str]:
    """Return the solar forecasts a source names, or none if it is no solar source."""
    if source.get("type") != "solar":
        return []
    return list(source.get("config_entry_solar_forecast") or [])


def solar_forecasts(preferences: Mapping[str, Any]) -> set[str]:
    """Return the config entries the solar sources take their forecast from."""
    return {
        entry_id
        for source in preferences.get("energy_sources") or []
        for entry_id in _solar_forecasts_of(source)
    }


@callback
def async_unknown_solar_forecasts(
    hass: HomeAssistant,
    preferences: Mapping[str, Any],
) -> set[str]:
    """Return the solar forecasts the energy settings name that have no entry.

    Every config entry is there from before any integration sets up, whether
    it loaded, failed, is disabled or ignored. Its ID is made by Home
    Assistant and never handed out again. So one that is not there was
    removed, and is not coming back.
    """
    return {
        entry_id
        for entry_id in solar_forecasts(preferences)
        if hass.config_entries.async_get_entry(entry_id) is None
    }


def energy_preferences_without_solar_forecasts(
    preferences: Mapping[str, Any],
    entry_ids: set[str],
) -> dict[str, Any]:
    """Return the energy sources, without these solar forecasts.

    Ready to hand to the energy manager as an update. A solar source left
    with no forecast says `None`, the way the energy settings write it.
    The settings passed in are left alone.
    """
    sources = copy.deepcopy(list(preferences.get("energy_sources") or []))
    for source in sources:
        if not _solar_forecasts_of(source):
            continue

        kept = [
            entry_id
            for entry_id in source["config_entry_solar_forecast"]
            if entry_id not in entry_ids
        ]
        source["config_entry_solar_forecast"] = kept or None

    return {"energy_sources": sources}
