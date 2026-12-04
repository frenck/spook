"""Spook - Your homie. What is wrong with the energy dashboard, and what is missing.

The energy dashboard's own check of its settings, and the sensors that could
be on it and are not. Read by the tools about each, and by the queue of next
steps. Kept here rather than in one of the tools, so none of them imports
another.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
from functools import partial
from typing import TYPE_CHECKING, Any

from homeassistant.components.energy.data import async_get_manager
from homeassistant.components.energy.validate import async_validate
from homeassistant.components.recorder import is_entity_recorded
from homeassistant.components.sensor import DOMAIN as SENSOR_DOMAIN, SensorDeviceClass
from homeassistant.helpers import entity_registry as er
from homeassistant.util.hass_dict import HassKey

from .energy_tools import (
    ENERGY_DOMAIN,
    PLACES,
    POWER_UNIT_PREFIXES,
    accepted_state_class,
    async_preferences,
    integral_helpers,
    on_dashboard,
)
from .house_matching import Wanted, available_states
from .recorder_questions import RECORDER_ANSWERS_WITHIN

if TYPE_CHECKING:
    from collections.abc import Mapping

    from homeassistant.components.energy.validate import (
        EnergyPreferencesValidation,
        ValidationIssues,
    )
    from homeassistant.core import HomeAssistant, State

# The lists of the preferences the energy dashboard checks, and what each
# holds. Gas devices only from Home Assistant 2026.12.
PARTS = {
    "energy_sources": "source",
    "device_consumption": "device",
    "device_consumption_water": "water device",
    "device_consumption_gas": "gas device",
}

# How often the check is run again when the settings changed while it ran.
_CHECK_TRIES = 3

# The check running now, shared by every call. One that was given up on
# keeps the recorder busy until it is done. A next call waits for that one
# rather than asking again, so calls against a slow recorder do not pile up.
_CHECKING: HassKey[
    asyncio.Task[tuple[Mapping[str, Any], EnergyPreferencesValidation]]
] = HassKey("spook_energy_validate_running")


async def _async_check(
    hass: HomeAssistant,
) -> tuple[Mapping[str, Any], EnergyPreferencesValidation]:
    """Return the settings, and the energy dashboard's check of them.

    So a call that waits for a check started earlier gets the settings that
    check is about, also when they changed since. The check reads them
    itself, a moment later. Saving the settings puts new ones in place, so
    whether they are the same is certain, and checked again when they are
    not.
    """
    manager = await async_get_manager(hass)
    for _ in range(_CHECK_TRIES):
        preferences = manager.data
        validation = await async_validate(hass)
        if manager.data is preferences:
            return preferences or {}, validation

    raise _SettingsKeptChanging


class _SettingsKeptChanging(Exception):  # noqa: N818
    """Raised when the settings changed during every check of them."""


def _done(hass: HomeAssistant, checking: asyncio.Task[Any]) -> None:
    """Forget the check once it is done, and take its outcome so none is lost."""
    if hass.data.get(_CHECKING) is checking:
        del hass.data[_CHECKING]
    if not checking.cancelled():
        checking.exception()


async def async_validate_in_time(
    hass: HomeAssistant,
) -> tuple[Mapping[str, Any], EnergyPreferencesValidation] | None:
    """Return the energy dashboard's check, None when the recorder is too slow.

    The check asks the recorder, which can be slow to answer. It is waited
    for a limited time, and left to finish on its own after that. Until it
    has, a next call waits for the same one.
    """
    if (checking := hass.data.get(_CHECKING)) is None:
        checking = hass.async_create_task(
            _async_check(hass), name="spook_energy_validate"
        )
        hass.data[_CHECKING] = checking
        checking.add_done_callback(partial(_done, hass))

    done, _ = await asyncio.wait({checking}, timeout=RECORDER_ANSWERS_WITHIN)
    if not done:
        return None
    try:
        return checking.result()
    except _SettingsKeptChanging:
        return None


def with_issues(
    preferences: Mapping[str, Any], validation: EnergyPreferencesValidation
) -> tuple[int, list[tuple[str, Mapping[str, Any], ValidationIssues]]]:
    """Return how many items were checked, and those with an issue.

    The check reports per item, in the order of the settings it read, so
    each issue is paired with the item it is about by its place in the list.
    """
    checked = 0
    found: list[tuple[str, Mapping[str, Any], ValidationIssues]] = []
    for part in PARTS:
        items = preferences.get(part) or []
        checked += len(items)
        for item, issues in zip(items, getattr(validation, part, []), strict=False):
            if issues.issues:
                found.append((part, item, issues))
    return checked, found


# A power sensor an energy sensor can be made from: one in a unit the
# integral helper turns into one the energy dashboard takes.
_POWER_SENSOR = Wanted(
    SENSOR_DOMAIN,
    frozenset({SensorDeviceClass.POWER}),
    frozenset(POWER_UNIT_PREFIXES),
)

# An energy sensor in a unit an individual device on the dashboard takes.
_ENERGY_SENSOR = Wanted(
    SENSOR_DOMAIN,
    frozenset({SensorDeviceClass.ENERGY}),
    frozenset(PLACES["device"].units[SensorDeviceClass.ENERGY]),
)


def _by_name(states: list[State]) -> list[State]:
    """Return the sensors by name, the way a person looks for one."""
    return sorted(states, key=lambda state: (state.name.casefold(), state.entity_id))


def _is_power_gap(state: State, helpers: dict[str, list[str]]) -> bool:
    """Return whether an energy sensor could be made from this power sensor."""
    return _POWER_SENSOR.matches(state) and not helpers.get(state.entity_id)


def _is_energy_gap(hass: HomeAssistant, state: State) -> bool:
    """Return whether the energy dashboard would take this energy sensor."""
    return (
        _ENERGY_SENSOR.matches(state)
        and accepted_state_class(state)
        and is_entity_recorded(hass, state.entity_id)
    )


def _candidates(hass: HomeAssistant, dashboard: set[str]) -> list[State]:
    """Return the sensors that are not on the energy dashboard in any way.

    Not the power sensors the energy dashboard made itself either, for a
    grid connection or a battery measured the other way around.
    """
    entity_registry = er.async_get(hass)
    found = []
    for state in available_states(hass, SENSOR_DOMAIN):
        if state.entity_id in dashboard:
            continue
        entry = entity_registry.async_get(state.entity_id)
        if entry is not None and entry.platform == ENERGY_DOMAIN:
            continue
        found.append(state)
    return found


@dataclass(slots=True)
class EnergyGaps:
    """What could be on the energy dashboard, and is not."""

    #: Power sensors no energy sensor is made from yet, by name.
    power: list[State]

    #: Energy sensors the energy dashboard would take, by name.
    energy: list[State]

    #: The source each integral helper is made from, by the helper.
    made_from: dict[str, str]


async def async_energy_gaps(hass: HomeAssistant) -> EnergyGaps:
    """Return the power and energy sensors that are not on the dashboard.

    From the state machine, with the preferences of the energy dashboard
    and the integral helpers there are. Nothing is asked of the recorder.
    """
    dashboard = set(on_dashboard(await async_preferences(hass)))
    helpers = integral_helpers(hass)
    candidates = _candidates(hass, dashboard)

    return EnergyGaps(
        power=_by_name(
            [state for state in candidates if _is_power_gap(state, helpers)]
        ),
        energy=_by_name([state for state in candidates if _is_energy_gap(hass, state)]),
        made_from={
            helper: source for source, made in helpers.items() for helper in made
        },
    )
