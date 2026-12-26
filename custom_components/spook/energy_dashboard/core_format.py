"""Spook - Your homie. The energy settings, in the one format Spook works with.

Home Assistant Core 2027.1 keeps the energy settings by resource: `sources`
and `devices`, each saying whether it is electricity, gas, water or heat.
Before, there was a list for each: `energy_sources`, `device_consumption`,
`device_consumption_water`, `device_consumption_gas`.

Spook works with those lists. On a Home Assistant that keeps them by resource,
this turns what the energy manager holds into those lists, and a save of
them back into what it holds. Only what the save changes is touched: a source
or a device the lists have no place for stays where it is, as it is, and the
order of everything else is kept.

Done here and not with what Core's websocket commands use for the same, as
that is not Core's to hand out: it can change in any release.

Once Spook requires Core 2027.1 or later, the new format can be used as it is,
and this can go.
"""

from __future__ import annotations

from collections import defaultdict
import copy
from typing import TYPE_CHECKING, Any, Final, cast

import probatio

from homeassistant.components.energy.data import EnergyManager

# Home Assistant Core 2027.1 moved the schemas and the units of the energy
# settings to `resources`, made by resource. Before, they are in `data` and
# `validate`, made by list. The older half can go once Spook requires Core
# 2027.1 or later.
try:
    from homeassistant.components.energy.resources import (
        DEVICE_CONSUMPTION_SCHEMA as _DEVICE_SCHEMA,
        ENERGY_SOURCE_SCHEMA as _SOURCES_SCHEMA,
        ENERGY_UNITS as _ENERGY,
        GAS_ENERGY_UNITS as _GAS_ENERGY,
        GAS_VOLUME_UNITS as _GAS_VOLUME,
        POWER_UNITS as _POWER,
        WATER_VOLUME_UNITS as _WATER,
    )
except ImportError:
    from homeassistant.components.energy.data import (
        DEVICE_CONSUMPTION_SCHEMA as _DEVICE_SCHEMA,
        ENERGY_SOURCE_SCHEMA as _SOURCES_SCHEMA,
    )
    from homeassistant.components.energy.validate import (
        ENERGY_UNIT_ERROR,
        ENERGY_USAGE_DEVICE_CLASSES,
        ENERGY_USAGE_UNITS,
        GAS_UNIT_ERROR,
        GAS_USAGE_DEVICE_CLASSES,
        GAS_USAGE_UNITS,
        POWER_USAGE_UNITS,
        WATER_UNIT_ERROR,
        WATER_USAGE_DEVICE_CLASSES,
        WATER_USAGE_UNITS,
    )
else:

    def _units(*unit_classes: Any) -> dict[str, tuple[str, ...]]:
        """Return the units each device class can have, the way Core had them."""
        return {
            device_class: unit_class.units
            for unit_class in unit_classes
            for device_class in unit_class.device_classes
        }

    ENERGY_USAGE_UNITS = _units(_ENERGY)  # type: ignore[assignment]
    GAS_USAGE_UNITS = _units(_GAS_ENERGY, _GAS_VOLUME)  # type: ignore[assignment]
    WATER_USAGE_UNITS = _units(_WATER)  # type: ignore[assignment]
    POWER_USAGE_UNITS = _units(_POWER)  # type: ignore[assignment]
    ENERGY_USAGE_DEVICE_CLASSES = tuple(ENERGY_USAGE_UNITS)  # type: ignore[assignment]
    GAS_USAGE_DEVICE_CLASSES = tuple(GAS_USAGE_UNITS)  # type: ignore[assignment]
    WATER_USAGE_DEVICE_CLASSES = tuple(WATER_USAGE_UNITS)  # type: ignore[assignment]
    ENERGY_UNIT_ERROR = _ENERGY.unit_error  # type: ignore[misc]
    GAS_UNIT_ERROR = _GAS_ENERGY.unit_error  # type: ignore[misc]
    WATER_UNIT_ERROR = _WATER.unit_error  # type: ignore[misc]

if TYPE_CHECKING:
    from collections.abc import Callable, Mapping

    from homeassistant.components.energy.validate import (
        EnergyPreferencesValidation,
        ValidationIssues,
    )

__all__ = [
    "BY_RESOURCE",
    "DEVICE_LISTS",
    "ENERGY_UNIT_ERROR",
    "ENERGY_USAGE_DEVICE_CLASSES",
    "ENERGY_USAGE_UNITS",
    "GAS_UNIT_ERROR",
    "GAS_USAGE_DEVICE_CLASSES",
    "GAS_USAGE_UNITS",
    "LISTS",
    "POWER_USAGE_UNITS",
    "WATER_UNIT_ERROR",
    "WATER_USAGE_DEVICE_CLASSES",
    "WATER_USAGE_UNITS",
    "async_save",
    "checked_list",
    "in_lists",
    "issues_by_list",
    "issues_of",
    "preferences_of",
    "takes_list",
]

#: Whether this Home Assistant keeps the energy settings by resource.
BY_RESOURCE: Final = "sources" in EnergyManager.default_preferences()

# What each type of source in `energy_sources` is, by resource and type.
_SOURCE_TYPES: Final[dict[str, tuple[str, str]]] = {
    "grid": ("electricity", "meter"),
    "solar": ("electricity", "production"),
    "battery": ("electricity", "storage"),
    "home": ("electricity", "home"),
    "gas": ("gas", "meter"),
    "water": ("water", "meter"),
    "heat": ("heat", "meter"),
}
_TYPES_OF_SOURCES: Final = {kind: legacy for legacy, kind in _SOURCE_TYPES.items()}

#: The lists of devices, and the resource of the devices in each.
DEVICE_LISTS: Final[dict[str, str]] = {
    "device_consumption": "electricity",
    "device_consumption_water": "water",
    "device_consumption_gas": "gas",
    "device_consumption_heat": "heat",
}
_LISTS_OF_RESOURCES: Final = {resource: key for key, resource in DEVICE_LISTS.items()}

#: Every list of the energy settings Spook works with.
LISTS: Final = ("energy_sources", *DEVICE_LISTS)


def _renamed(
    source: Mapping[str, Any], old: str, new: str, changes: Mapping[str, Any]
) -> dict[str, Any]:
    """Return a source with one setting renamed and some changed, in its order.

    The order its settings are written in is not the person's to lose either.
    """
    return {
        (new if key == old else key): changes.get(key, value)
        for key, value in source.items()
        if key != "resource"
    }


def _source_in_list(source: Mapping[str, Any]) -> dict[str, Any] | None:
    """Return a source the way `energy_sources` has it, None if it has no place."""
    legacy_type = _TYPES_OF_SOURCES.get((source.get("resource"), source.get("type")))
    if legacy_type is None:
        return None

    return _renamed(source, "rate_config", "power_config", {"type": legacy_type})


def _source_by_resource(source: Mapping[str, Any]) -> dict[str, Any]:
    """Return a source of `energy_sources` the way the energy manager has it.

    Raises `probatio.Invalid` for a type of source there is no such list for,
    the way the check of the energy settings turns one down.
    """
    if (kind := _SOURCE_TYPES.get(source.get("type"))) is None:
        msg = f"Source type must be one of {', '.join(_SOURCE_TYPES)}"
        raise probatio.Invalid(msg)

    resource, source_type = kind
    return {
        "resource": resource,
        **_renamed(source, "power_config", "rate_config", {"type": source_type}),
    }


def _device_in_list(device: Mapping[str, Any]) -> dict[str, Any]:
    """Return a device the way its list has it: without its resource."""
    return {key: value for key, value in device.items() if key != "resource"}


def in_lists(data: Mapping[str, Any] | None) -> Mapping[str, Any]:
    """Return what the energy manager holds as lists, empty when never saved.

    Kept by resource, the lists are made new, and a source or a device none
    of them has a place for is not in them.
    """
    if not data:
        return {}
    if not BY_RESOURCE:
        return data

    lists: dict[str, Any] = {
        key: value for key, value in data.items() if key not in ("sources", "devices")
    }
    lists["energy_sources"] = [
        legacy
        for source in data.get("sources") or []
        if (legacy := _source_in_list(source)) is not None
    ]
    for key, resource in DEVICE_LISTS.items():
        lists[key] = [
            _device_in_list(device)
            for device in data.get("devices") or []
            if device.get("resource") == resource
        ]
    return lists


def preferences_of(manager: EnergyManager) -> Mapping[str, Any]:
    """Return the energy settings of the manager as lists, empty when never saved."""
    return in_lists(cast("Mapping[str, Any] | None", manager.data))


def takes_list(key: str) -> bool:
    """Return whether this Home Assistant has this list in its energy settings."""
    if BY_RESOURCE:
        return key in LISTS
    return key in EnergyManager.default_preferences()


def _meters(item: Mapping[str, Any]) -> set[str]:
    """Return the meters of energy a source names."""
    return {
        value
        for key, value in item.items()
        if key.startswith("stat_energy_") and isinstance(value, str)
    }


def _power_sensors(item: Mapping[str, Any]) -> set[str]:
    """Return the power sensors a source names, its own and those it is made of."""
    rate_config = item.get("rate_config")
    return {
        value
        for key, value in (
            *item.items(),
            *(rate_config.items() if isinstance(rate_config, dict) else ()),
        )
        if key.startswith("stat_rate") and isinstance(value, str)
    }


def _is_same(old: Mapping[str, Any], new: Mapping[str, Any]) -> bool:
    """Return whether a new item is an old one, changed or not.

    A device is the meter of its consumption. A source is its type and any
    meter of energy it kept: a grid connection that lost its meter of what
    goes out, or a battery one of its directions, is still the same one.
    Only when one of them has no meter left are its power sensors asked:
    two batteries can share one, two grid connections cannot.
    """
    if "stat_consumption" in old or "stat_consumption" in new:
        return old.get("stat_consumption") == new.get("stat_consumption")
    if (old.get("resource"), old.get("type")) != (new.get("resource"), new.get("type")):
        return False

    old_meters, new_meters = _meters(old), _meters(new)
    if old_meters and new_meters:
        return bool(old_meters & new_meters)

    old_power, new_power = _power_sensors(old), _power_sensors(new)
    if old_power or new_power:
        return bool(old_power & new_power)
    return not (old_meters or new_meters)


def _likeness(old: Mapping[str, Any], new: Mapping[str, Any]) -> tuple[int, int, int]:
    """Return how alike two items are: one match, unchanged, how much shared."""
    shared = (_meters(old) & _meters(new)) | (_power_sensors(old) & _power_sensors(new))
    return 1, int(old == new), len(shared)


def _matches_of_devices(
    old: list[dict[str, Any]], new: list[dict[str, Any]]
) -> dict[int, int]:
    """Return which old device each new one is, lined up in order.

    A device is its meter, so it is looked up by it instead of compared with
    every old one: a home can have very many.
    """
    places: dict[Any, list[int]] = defaultdict(list)
    for old_index, item in enumerate(old):
        places[item.get("stat_consumption")].append(old_index)

    matches: dict[int, int] = {}
    start = 0
    for new_index, item in enumerate(new):
        candidates = places.get(item.get("stat_consumption")) or []
        while candidates and candidates[0] < start:
            candidates.pop(0)
        if not candidates:
            continue

        match = candidates.pop(0)
        matches[new_index] = match
        start = match + 1
    return matches


def _matches(old: list[dict[str, Any]], new: list[dict[str, Any]]) -> dict[int, int]:
    """Return which old item each new one is, lined up in order.

    Two batteries can share a meter, so the first one a new item could be is
    not always the one it is. Of all ways to line them up, this takes the one
    with the most matches, then the most unchanged, then the most statistics
    shared. On a tie, the earliest.
    """
    if any("stat_consumption" in item for item in (*old, *new)):
        return _matches_of_devices(old, new)

    nothing = (0, 0, 0)
    best = [[nothing] * (len(new) + 1) for _old in range(len(old) + 1)]
    paired: dict[tuple[int, int], tuple[int, ...]] = {}
    for old_index in reversed(range(len(old))):
        for new_index in reversed(range(len(new))):
            if _is_same(old[old_index], new[new_index]):
                likeness = _likeness(old[old_index], new[new_index])
                after = best[old_index + 1][new_index + 1]
                paired[old_index, new_index] = tuple(
                    map(sum, zip(likeness, after, strict=True))
                )

            # The first best wins: a match, then an old one that went.
            best[old_index][new_index] = max(
                paired.get((old_index, new_index), nothing),
                best[old_index + 1][new_index],
                best[old_index][new_index + 1],
            )

    matches: dict[int, int] = {}
    old_index = new_index = 0
    while best[old_index][new_index] != nothing:
        score = best[old_index][new_index]
        if paired.get((old_index, new_index)) == score:
            matches[new_index] = old_index
            old_index += 1
            new_index += 1
        elif best[old_index + 1][new_index] == score:
            old_index += 1
        else:
            new_index += 1
    return matches


def _in_order_of(old: Mapping[str, Any], new: dict[str, Any]) -> dict[str, Any]:
    """Return a changed item with its settings in the order they were written."""
    return {
        **{key: new[key] for key in old if key in new},
        **{key: value for key, value in new.items() if key not in old},
    }


def _placed(
    old: list[tuple[int, dict[str, Any]]],
    replacements: list[dict[str, Any]],
) -> tuple[dict[int, list[dict[str, Any]]], list[dict[str, Any]]]:
    """Return what goes in each place of a replaced item, and what goes last.

    Lined up in order, see `_matches`. Old ones without a match went. A new
    one without a match waits for the next match, and goes in before it.
    """
    instead: dict[int, list[dict[str, Any]]] = {place: [] for place, _item in old}
    waiting: list[dict[str, Any]] = []
    matches = _matches([item for _place, item in old], replacements)
    for new_index, item in enumerate(replacements):
        match = matches.get(new_index)
        if match is None:
            waiting.append(item)
            continue

        instead[old[match][0]] = [*waiting, _in_order_of(old[match][1], item)]
        waiting = []
    return instead, waiting


def _in_place_of(
    current: list[dict[str, Any]],
    replaced: Callable[[Mapping[str, Any]], bool],
    replacements: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Return the current items, with those `replaced` says yes to replaced.

    The replaced ones and their replacements are lined up first: one that is
    in both stays where it is, changed or not, and one that went leaves
    nothing behind. One that is new goes before the next one that stayed, or
    at the very end when none did, the way a new one is added. The rest stay
    as they are, where they are.
    """
    old = [(index, item) for index, item in enumerate(current) if replaced(item)]
    instead, last = _placed(old, replacements)
    return [
        *(
            kept
            for index, item in enumerate(current)
            for kept in instead.get(index, [item])
        ),
        *last,
    ]


def _by_resource(
    current: Mapping[str, Any], update: Mapping[str, Any]
) -> dict[str, Any]:
    """Return the update of lists, as the update of what the manager holds."""
    changes: dict[str, Any] = {}

    if "energy_sources" in update:
        changes["sources"] = _in_place_of(
            list(current.get("sources") or []),
            lambda source: _source_in_list(source) is not None,
            [_source_by_resource(source) for source in update["energy_sources"]],
        )

    devices = list(current.get("devices") or [])
    changed_devices = False
    for key, resource in DEVICE_LISTS.items():
        if key not in update:
            continue
        devices = _in_place_of(
            devices,
            lambda device, resource=resource: device.get("resource") == resource,
            [{"resource": resource, **device} for device in update[key]],
        )
        changed_devices = True
    if changed_devices:
        changes["devices"] = devices

    return changes


async def async_save(manager: EnergyManager, update: Mapping[str, Any]) -> None:
    """Save lists of the energy settings, and leave the others as they are.

    The energy manager replaces a part of its settings with whatever it is
    handed. Kept by resource, a list is only a part of one of those, so what
    is handed is that part whole: with the list in it, and the rest of it as
    it was.
    """
    if not BY_RESOURCE:
        await manager.async_update(cast("Any", copy.deepcopy(dict(update))))
        return

    current = cast("Mapping[str, Any]", manager.data or {})
    changes = _by_resource(current, copy.deepcopy(dict(update)))
    if changes:
        await manager.async_update(cast("Any", changes))


def checked_list(key: str, items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Return a list of the energy settings, checked the way their own save does.

    Home Assistant stores whatever its manager is handed. Its websocket
    command, which the energy settings save through, checks first. Raises
    `probatio.Invalid` for what that check refuses.
    """
    if not BY_RESOURCE:
        if key == "energy_sources":
            return _SOURCES_SCHEMA(items)
        return probatio.Schema([_DEVICE_SCHEMA])(items)

    if key == "energy_sources":
        checked = _SOURCES_SCHEMA([_source_by_resource(item) for item in items])
        return [
            legacy
            for source in checked
            if (legacy := _source_in_list(source)) is not None
        ]

    resource = DEVICE_LISTS[key]
    checked = probatio.Schema([_DEVICE_SCHEMA])(
        [{**item, "resource": resource} for item in items]
    )
    return [_device_in_list(device) for device in checked]


def issues_of(validation: EnergyPreferencesValidation) -> list[ValidationIssues]:
    """Return what the energy dashboard's check says of every source and device."""
    keys = ("sources", "devices") if BY_RESOURCE else LISTS
    return [issues for key in keys for issues in getattr(validation, key, None) or []]


def issues_by_list(
    data: Mapping[str, Any] | None, validation: EnergyPreferencesValidation
) -> dict[str, list[ValidationIssues]]:
    """Return what the check says, by list, in the order `in_lists` has them.

    `data` is what the energy manager held when it was checked: the check
    says what it says in the order of that.
    """
    if not BY_RESOURCE:
        return {key: list(getattr(validation, key, None) or []) for key in LISTS}

    found: dict[str, list[ValidationIssues]] = {key: [] for key in LISTS}
    if not data:
        return found

    for source, issues in zip(
        data.get("sources") or [], validation.sources, strict=False
    ):
        if _source_in_list(source) is not None:
            found["energy_sources"].append(issues)
    for device, issues in zip(
        data.get("devices") or [], validation.devices, strict=False
    ):
        if (key := _LISTS_OF_RESOURCES.get(device.get("resource"))) is not None:
            found[key].append(issues)
    return found
