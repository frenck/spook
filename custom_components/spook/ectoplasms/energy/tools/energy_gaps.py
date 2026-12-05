"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.const import ATTR_UNIT_OF_MEASUREMENT
from homeassistant.helpers.llm import ToolResult

from ....energy_findings import async_energy_gaps
from ....energy_tools import (
    ENERGY_DOMAIN,
    energy_sensors_on_device,
    is_estimate,
    measured_on_device,
)
from ....house_matching import describe
from ....llm_tools import DEFAULT_LIMIT, MAX_LIMIT, READ_ONLY, AbstractSpookTool

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant, State
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType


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
        "belongs on the dashboard, not a new one. An energy sensor that is "
        "an estimate by PowerCalc says so, with the energy sensors that "
        "measure its device: a measured one beats the estimate, unless the "
        "estimate is of what the meter does not measure, like a smart "
        "plug's own use. Sensors that are part of "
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
        """List the power and energy sensors that are not on the dashboard."""
        gaps = await async_energy_gaps(hass)
        limit = args["limit"]

        return ToolResult(
            data={
                "power_sensors_total": len(gaps.power),
                "power_sensors": [
                    self._power_row(hass, state) for state in gaps.power[:limit]
                ],
                "energy_sensors_total": len(gaps.energy),
                "energy_sensors": [
                    self._energy_row(hass, state, gaps.made_from)
                    for state in gaps.energy[:limit]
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

    @staticmethod
    def _energy_row(
        hass: HomeAssistant, state: State, made_from: dict[str, str]
    ) -> JsonObjectType:
        """Return an energy sensor, and for an estimate, what measures its device."""
        row: JsonObjectType = {
            **describe(hass, state),
            "made_from": made_from.get(state.entity_id),
            "estimate": is_estimate(hass, state.entity_id),
        }
        if row["estimate"]:
            row["measured_on_device"] = measured_on_device(hass, state.entity_id)
        return row
