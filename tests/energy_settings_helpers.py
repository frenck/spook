"""Helpers for tests that put things in the energy settings, and read them.

Home Assistant Core 2027.1 keeps the energy settings by resource, and before
that in a list for each. The tests write and read them the way Spook does,
as those lists, through `core_format`, so they run on both.
"""

from __future__ import annotations

import copy
import dataclasses
from typing import TYPE_CHECKING, Any, cast

from homeassistant.components.energy.data import EnergyManager
from homeassistant.components.energy.validate import EnergyPreferencesValidation

from custom_components.spook.energy_dashboard import core_format

if TYPE_CHECKING:
    from collections.abc import Callable, Mapping

    from homeassistant.components.energy.validate import ValidationIssues


async def async_save_energy(manager: EnergyManager, update: Mapping[str, Any]) -> None:
    """Save lists of the energy settings, the way Spook saves them."""
    await core_format.async_save(manager, update)


def energy_lists(manager: EnergyManager) -> dict[str, Any]:
    """Return a copy of the energy settings, as lists."""
    return copy.deepcopy(dict(core_format.preferences_of(manager)))


def held(lists: Mapping[str, Any]) -> dict[str, Any]:
    """Return lists of the energy settings the way the energy manager holds them."""
    if not core_format.BY_RESOURCE:
        return copy.deepcopy(dict(lists))

    # pylint: disable-next=protected-access
    changes = core_format._by_resource(  # noqa: SLF001
        EnergyManager.default_preferences(), copy.deepcopy(dict(lists))
    )
    return {**EnergyManager.default_preferences(), **changes}


def hold_energy(manager: EnergyManager, lists: Mapping[str, Any] | None) -> None:
    """Have the energy manager hold these lists, without saving them.

    None is what it holds when the energy settings were never saved.
    """
    manager.data = None if lists is None else cast("Any", held(lists))


def checked_sources(sources: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Return energy sources checked the way the energy settings check them."""
    return core_format.checked_list("energy_sources", sources)


def checked_device(device: dict[str, Any]) -> dict[str, Any]:
    """Return a device checked the way the energy settings check one."""
    return core_format.checked_list("device_consumption", [device])[0]


def validation_of(
    manager: EnergyManager, issues_of: Callable[[Mapping[str, Any]], ValidationIssues]
) -> EnergyPreferencesValidation:
    """Return a check of what the energy manager holds, one result per item.

    Grouped the way this Home Assistant groups it: by resource, or by list.
    """
    data = cast("Mapping[str, Any]", manager.data or {})
    groups = [field.name for field in dataclasses.fields(EnergyPreferencesValidation)]
    return EnergyPreferencesValidation(
        **{
            group: [issues_of(item) for item in data.get(group) or []]
            for group in groups
        }
    )


def issues_of_sources(
    validation: EnergyPreferencesValidation,
) -> list[ValidationIssues]:
    """Return the results of the check for the sources, to add one to."""
    group = "sources" if core_format.BY_RESOURCE else "energy_sources"
    return cast("list[ValidationIssues]", getattr(validation, group))


def issues_of_devices(
    validation: EnergyPreferencesValidation,
) -> list[ValidationIssues]:
    """Return the results of the check for the devices, to add one to."""
    group = "devices" if core_format.BY_RESOURCE else "device_consumption"
    return cast("list[ValidationIssues]", getattr(validation, group))
