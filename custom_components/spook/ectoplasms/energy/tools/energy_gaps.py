"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.recorder import is_entity_recorded
from homeassistant.components.sensor import DOMAIN as SENSOR_DOMAIN, SensorDeviceClass
from homeassistant.const import ATTR_UNIT_OF_MEASUREMENT
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.llm import ToolResult

from ....energy_tools import (
    ENERGY_DOMAIN,
    PLACES,
    POWER_UNIT_PREFIXES,
    accepted_state_class,
    async_preferences,
    energy_sensors_on_device,
    integral_helpers,
    on_dashboard,
)
from ....house_matching import Wanted, available_states, describe
from ....llm_tools import DEFAULT_LIMIT, MAX_LIMIT, READ_ONLY, AbstractSpookTool

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant, State
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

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


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """List what could be on the energy dashboard, and is not."""

    domain = ENERGY_DOMAIN
    name = "spook__energy_gaps"
    title = "Find what is missing from the energy dashboard"
    description = (
        "Find what could be on the energy dashboard of Home Assistant and is "
        "not, in two lists. Power sensors (W, kW) that no energy sensor is "
        "made from yet: make one with spook__create_energy_sensor, or make "
        "it and add it in one go with spook__energy_setup. And energy "
        "sensors the energy dashboard would take that are not on it: add "
        "one with spook__add_to_energy. Each with its device and area, so "
        "the user knows what it is about. A power sensor whose device "
        "already has an energy sensor of its own says so: then that one "
        "belongs on the dashboard, not a new one. Sensors that are part of "
        "the energy dashboard in any way are left out."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of sensors to return in each list "
                    f"(default: {DEFAULT_LIMIT}, max: {MAX_LIMIT})."
                ),
                default=DEFAULT_LIMIT,
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=1, max=MAX_LIMIT)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """List the power and energy sensors that are not on the dashboard.

        From the state machine, with the preferences of the energy
        dashboard and the integral helpers there are. Nothing is asked of
        the recorder.
        """
        dashboard = set(on_dashboard(await async_preferences(hass)))
        helpers = integral_helpers(hass)
        made_from = {
            helper: source for source, made in helpers.items() for helper in made
        }

        candidates = _candidates(hass, dashboard)
        power = _by_name(
            [state for state in candidates if _is_power_gap(state, helpers)]
        )
        energy = _by_name(
            [state for state in candidates if _is_energy_gap(hass, state)]
        )
        limit = args["limit"]

        return ToolResult(
            data={
                "power_sensors_total": len(power),
                "power_sensors": [
                    self._power_row(hass, state) for state in power[:limit]
                ],
                "energy_sensors_total": len(energy),
                "energy_sensors": [
                    {
                        **describe(hass, state),
                        "made_from": made_from.get(state.entity_id),
                    }
                    for state in energy[:limit]
                ],
            }
        )

    @staticmethod
    def _power_row(hass: HomeAssistant, state: State) -> JsonObjectType:
        """Return a power sensor, with what its device measures of energy itself."""
        return {
            **describe(hass, state),
            "unit": state.attributes.get(ATTR_UNIT_OF_MEASUREMENT),
            "energy_sensors_on_device": energy_sensors_on_device(hass, state.entity_id),
        }
