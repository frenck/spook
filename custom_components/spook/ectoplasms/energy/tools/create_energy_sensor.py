"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.const import ATTR_UNIT_OF_MEASUREMENT
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....energy_tools import (
    ENERGY_DOMAIN,
    INTEGRAL_MAX_SUB_INTERVAL,
    INTEGRAL_METHOD,
    INTEGRAL_ROUND,
    INTEGRAL_TIME_UNIT,
    POWER_ENTITY_ID_DESCRIPTION,
    POWER_UNIT_PREFIXES,
    async_make_integral,
    async_preferences,
    counted_already,
    default_name,
    energy_sensors_on_device,
    energy_unit,
    integral_helpers,
    lookup_sensor,
    on_dashboard,
    power_refusal,
)
from ....llm_tools import AbstractSpookTool, error

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant, State
    from homeassistant.helpers.llm import LLMContext


def _next_step(*, on_dashboard_now: bool) -> str:
    """Return what is left to do with the energy sensor."""
    if on_dashboard_now:
        return "It is on the energy dashboard already."
    return (
        "It is not on the energy dashboard yet: spook__add_to_energy puts it "
        "there, as an individual device."
    )


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Make the energy sensor of one power sensor."""

    domain = ENERGY_DOMAIN
    name = "spook__create_energy_sensor"
    title = "Make an energy sensor from a power sensor"
    description = (
        "Make the energy sensor the energy dashboard needs from one power "
        "sensor, like a smart plug that only reports watts. It is an "
        "integral helper ('Integral' in the helper dialog of Home "
        "Assistant), set up the way the energy dashboard wants it: kWh, "
        "counting up. Named after the power sensor, like 'Washing machine "
        "energy', unless a name is given, and on the same device. A power "
        "sensor that has one already gets that one back, nothing is made "
        "twice. It counts from now on, with no history from before. It is "
        "not put on the energy dashboard: use spook__add_to_energy for that "
        "after, or spook__energy_setup to do both at once. Find the power "
        "sensors with spook__energy_gaps."
    )
    # It adds a helper, and asked again it hands back the same one.
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=True, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "entity_id", description=POWER_ENTITY_ID_DESCRIPTION
            ): str,
            probatio.Optional(
                "name",
                description=(
                    "The name of the new energy sensor. Leave it out for the "
                    "name of the power sensor, with 'energy' in place of "
                    "'power'."
                ),
            ): probatio.All(str, probatio.Length(min=1)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Make the integral helper, unless the power sensor has one."""
        if isinstance(state := lookup_sensor(hass, args["entity_id"]), ToolResult):
            return state

        if (refusal := power_refusal(state)) is not None:
            return error(refusal)

        dashboard = on_dashboard(await async_preferences(hass))

        if made := integral_helpers(hass).get(state.entity_id):
            return ToolResult(
                data={
                    "action": "already_made",
                    "changed": False,
                    "entity_id": made[0],
                    "power_entity_id": state.entity_id,
                    "note": (
                        f"{state.entity_id} has an energy sensor made from it "
                        f"already, {made[0]}. Nothing was made. "
                        f"{_next_step(on_dashboard_now=made[0] in dashboard)}"
                    ),
                }
            )

        if (counted := counted_already(state.entity_id, dashboard)) is not None:
            return error(counted)

        # Asked before, or the new sensor would be one of them.
        own_sensors = energy_sensors_on_device(hass, state.entity_id)

        name = (args.get("name") or "").strip() or default_name(state)
        if isinstance(
            entity_id := await async_make_integral(hass, state, name), ToolResult
        ):
            return entity_id

        return self._made(state, entity_id, name, own_sensors)

    @staticmethod
    def _made(
        state: State, entity_id: str, name: str, own_sensors: list[str]
    ) -> ToolResult:
        """Return what was made, how, and what is left to do."""
        power_unit = state.attributes[ATTR_UNIT_OF_MEASUREMENT]
        note = (
            f"Made {entity_id}, which counts the energy of {state.entity_id} "
            f"in {energy_unit(power_unit)} from now on. It gets its first "
            "value when the power sensor next reports, or within five "
            f"minutes. {_next_step(on_dashboard_now=False)}"
        )

        if own_sensors:
            note += (
                " Its device has an energy sensor of its own as well: "
                f"{', '.join(own_sensors)}. If that measures the same, it "
                "belongs on the energy dashboard instead, and the new one "
                "can be deleted under Settings > Devices & services > Helpers."
            )

        return ToolResult(
            data={
                "action": "made",
                "changed": True,
                "entity_id": entity_id,
                "name": name,
                "power_entity_id": state.entity_id,
                "settings": {
                    "method": INTEGRAL_METHOD,
                    "unit_prefix": POWER_UNIT_PREFIXES[power_unit],
                    "unit_time": INTEGRAL_TIME_UNIT,
                    "round": INTEGRAL_ROUND,
                    "max_sub_interval": INTEGRAL_MAX_SUB_INTERVAL,
                },
                "energy_sensors_on_device": own_sensors,
                "note": note,
            }
        )
