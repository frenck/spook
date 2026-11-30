"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....energy_tools import (
    ENERGY_DOMAIN,
    ENERGY_ENTITY_ID_DESCRIPTION,
    FILLS_IN,
    PLACES,
    async_add,
    async_check,
    async_preferences,
    is_place_on_dashboard,
    lookup_sensor,
    new_item,
    on_dashboard,
    place_words,
    power_counted_elsewhere,
    power_sensor_of,
    sensor_refusal,
)
from ....llm_tools import AbstractSpookTool, error

if TYPE_CHECKING:
    from collections.abc import Mapping

    from homeassistant.core import HomeAssistant, State
    from homeassistant.helpers.llm import LLMContext


def _already(
    preferences: Mapping[str, Any], entity_id: str, place: str
) -> ToolResult | None:
    """Return the answer for a sensor on the energy dashboard already, if so.

    In the place asked for, that is the answer, and nothing changes. In
    another place, adding it again would count the same energy twice.
    """
    if is_place_on_dashboard(preferences, entity_id, place):
        return ToolResult(
            data={
                "action": "already_on_dashboard",
                "changed": False,
                "entity_id": entity_id,
                "as": place,
                "note": (
                    f"{entity_id} is on the energy dashboard as "
                    f"{place_words(place)} already. Nothing changed."
                ),
            }
        )

    if places := on_dashboard(preferences).get(entity_id):
        where = " and ".join(sorted(place_words(other) for other in places))
        return error(
            f"{entity_id} is on the energy dashboard already, as {where}. "
            f"Adding it as {place_words(place)} too would count the same "
            "energy twice. Moving it is done in the energy settings, under "
            "Settings > Dashboards > Energy."
        )

    return None


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Put one sensor on the energy dashboard."""

    domain = ENERGY_DOMAIN
    name = "spook__add_to_energy"
    title = "Add a sensor to the energy dashboard"
    description = (
        "Put one sensor on the energy dashboard of Home Assistant, with the "
        "energy dashboard's own checks first. As an individual device by "
        "default: an energy sensor (kWh) of one appliance, with its power "
        "sensor along when it is made from one. Or as a solar source (the "
        "energy the panels made), a gas source or a water source, each a "
        "single meter, with no prices. Not the grid and not a home battery: "
        "those pair meters and carry prices, and are set up by the user "
        "under Settings > Dashboards > Energy. Everything on the dashboard "
        "stays as it is. A sensor that is on it already is told, and not "
        "added twice. A power sensor needs an energy sensor first: "
        "spook__create_energy_sensor, or spook__energy_setup for both. Find "
        "candidates with spook__energy_gaps, and check the result with "
        "spook__energy_validate."
    )
    # It adds to the energy settings and keeps what is there. Asked again,
    # it says the sensor is there already.
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=True, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "entity_id", description=ENERGY_ENTITY_ID_DESCRIPTION
            ): str,
            probatio.Optional(
                "as",
                description=(
                    "Where it goes: 'device' for an individual device "
                    "(default), 'solar' for solar production, 'gas' or "
                    "'water' for the meter of the house."
                ),
                default="device",
            ): probatio.In(list(PLACES)),
            probatio.Optional(
                "name",
                description=(
                    "The name the energy dashboard shows. Leave it out for "
                    "the name of the sensor."
                ),
            ): probatio.All(str, probatio.Length(min=1)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Check the sensor the way the energy dashboard does, then add it."""
        if isinstance(state := lookup_sensor(hass, args["entity_id"]), ToolResult):
            return state

        place: str = args["as"]
        if (refusal := sensor_refusal(state, place)) is not None:
            return error(refusal)

        preferences = await async_preferences(hass)
        if (answer := _already(preferences, state.entity_id, place)) is not None:
            return answer

        if (power := power_sensor_of(hass, state.entity_id)) is not None and (
            counted := power_counted_elsewhere(preferences, power, [state.entity_id])
        ) is not None:
            return error(f"{state.entity_id} is not added. {counted}")

        checked = (await async_check(hass, [state.entity_id], place))[state.entity_id]
        if checked.reasons:
            return error(
                f"The energy dashboard does not take {state.entity_id}: "
                f"{'; and '.join(checked.reasons)}."
            )

        return await self._async_add(hass, state, place, args, checked.warnings)

    @staticmethod
    async def _async_add(
        hass: HomeAssistant,
        state: State,
        place: str,
        args: dict[str, Any],
        warnings: list[str],
    ) -> ToolResult:
        """Add the sensor, and say what the user will see, and when."""
        name = (args.get("name") or "").strip() or None
        power_entity_id = (
            power_sensor_of(hass, state.entity_id) if place == "device" else None
        )

        item = new_item(state.entity_id, place, name, power_entity_id)
        if (refusal := await async_add(hass, place, [item])) is not None:
            return error(refusal)

        return ToolResult(
            data={
                "action": "added",
                "changed": True,
                "entity_id": state.entity_id,
                "as": place,
                "name": name or state.name,
                "power_entity_id": power_entity_id,
                "warnings": warnings,
                "note": (
                    f"{state.entity_id} is on the energy dashboard now, as "
                    f"{place_words(place)}. {FILLS_IN}"
                ),
            }
        )
