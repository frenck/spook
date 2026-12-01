"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....energy_tools import (
    ENERGY_DOMAIN,
    FILLS_IN,
    async_add,
    async_check,
    async_make_integral,
    async_preferences,
    counted_already,
    default_name,
    energy_sensors_on_device,
    integral_helpers,
    lookup_sensor,
    new_item,
    on_dashboard,
    place_words,
    power_counted_elsewhere,
    power_refusal,
)
from ....llm_tools import AbstractSpookTool

if TYPE_CHECKING:
    from collections.abc import Mapping

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

# One helper per power sensor, each through its own flow. Enough for a
# house full of smart plugs, short of a conversation that waits for long.
MAX_SENSORS = 25

_PLACE = "device"


def _skipped(power_entity_id: str, reason: str, **extra: Any) -> JsonObjectType:
    """Return the row of a power sensor that was not added, and why."""
    return {
        "power_entity_id": power_entity_id,
        "status": "skipped",
        "reason": reason,
        **extra,
    }


def _why_not_make(
    hass: HomeAssistant, entity_id: str, dashboard: dict[str, set[str]]
) -> str | None:
    """Return why no energy sensor is made for this power sensor, or None.

    In a batch, a device that measures its own energy is left alone. The
    user asks for one by itself with spook__create_energy_sensor.
    """
    if (counted := counted_already(entity_id, dashboard)) is not None:
        return counted

    if own_sensors := energy_sensors_on_device(hass, entity_id):
        return (
            "Its device measures energy itself, with "
            f"{', '.join(own_sensors)}. That one belongs on the energy "
            "dashboard: spook__add_to_energy puts it there. If it measures "
            "something else, spook__create_energy_sensor makes one anyway."
        )

    return None


def _made_before(
    hass: HomeAssistant,
    entity_id: str,
    made: list[str],
    preferences: Mapping[str, Any],
) -> JsonObjectType:
    """Return the row of a power sensor that has an energy sensor already.

    Skipped when its power is counted on the dashboard already, next to
    another meter: its energy sensor would count that twice.
    """
    # More than one can be made from it. The one on the dashboard, if any.
    dashboard = on_dashboard(preferences)
    made = sorted(made, key=lambda helper: helper not in dashboard)

    # Made by hand for a device that measures its own energy: in a batch,
    # left off the dashboard as if it were not made, as below.
    if (
        made[0] not in dashboard
        and (reason := _why_not_make(hass, entity_id, dashboard)) is not None
    ):
        return _skipped(
            entity_id, reason, energy_entity_id=made[0], energy_sensor_made=False
        )

    if (counted := power_counted_elsewhere(preferences, entity_id, made)) is not None:
        return _skipped(
            entity_id,
            f"{made[0]} is not added. {counted}",
            energy_entity_id=made[0],
            energy_sensor_made=False,
        )

    return {
        "power_entity_id": entity_id,
        "energy_entity_id": made[0],
        "energy_sensor_made": False,
    }


async def _async_energy_sensor(
    hass: HomeAssistant,
    entity_id: str,
    helpers: dict[str, list[str]],
    preferences: Mapping[str, Any],
) -> JsonObjectType:
    """Return the energy sensor of one power sensor, made when there is none.

    The row it returns has an energy sensor and no status yet, or is
    skipped with the reason why.
    """
    if isinstance(state := lookup_sensor(hass, entity_id), ToolResult):
        return _skipped(entity_id, state.data["error"])

    if (refusal := power_refusal(state)) is not None:
        return _skipped(state.entity_id, refusal)

    if made := helpers.get(state.entity_id):
        return _made_before(hass, state.entity_id, made, preferences)

    dashboard = on_dashboard(preferences)
    if (reason := _why_not_make(hass, state.entity_id, dashboard)) is not None:
        return _skipped(state.entity_id, reason)

    made_entity_id = await async_make_integral(hass, state, default_name(state))
    if isinstance(made_entity_id, ToolResult):
        return _skipped(state.entity_id, made_entity_id.data["error"])

    return {
        "power_entity_id": state.entity_id,
        "energy_entity_id": made_entity_id,
        "energy_sensor_made": True,
    }


def _on_dashboard_already(
    row: JsonObjectType, dashboard: dict[str, set[str]]
) -> JsonObjectType | None:
    """Return the row of an energy sensor on the energy dashboard already, if so."""
    energy_entity_id = str(row["energy_entity_id"])
    if not (places := dashboard.get(energy_entity_id)):
        return None

    if _PLACE in places:
        return {**row, "status": "already_on_dashboard"}

    where = " and ".join(sorted(place_words(place) for place in places))
    return {
        **row,
        "status": "skipped",
        "reason": (
            f"{energy_entity_id} is on the energy dashboard already, as "
            f"{where}. Adding it as an individual device too would count "
            "the same energy twice."
        ),
    }


def _unique(entity_ids: list[str]) -> list[str]:
    """Return the entity IDs once each, in the order they were asked for."""
    return list(dict.fromkeys(entity_id.strip().lower() for entity_id in entity_ids))


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Make the energy sensors of power sensors, and put them on the dashboard."""

    domain = ENERGY_DOMAIN
    name = "spook__energy_setup"
    title = "Set power sensors up for the energy dashboard"
    description = (
        "For a list of power sensors, in one go: make the energy sensor of "
        "each that has none yet (as spook__create_energy_sensor does), and "
        "put each on the energy dashboard of Home Assistant as an individual "
        "device (as spook__add_to_energy does). Says per power sensor what "
        "was done and what was not, and why. A sensor that is done already "
        "is left as it is. A power sensor whose device measures energy "
        "itself is skipped: its own energy sensor belongs on the dashboard. "
        "Energy sensors made just now have no value or statistics for a few "
        "minutes. They go on the dashboard all the same, and the energy "
        "settings warn about them until then. Find the power sensors with "
        "spook__energy_gaps first."
    )
    # It adds helpers and devices and keeps what is there. Asked again, it
    # says each is done already.
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=True, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "entity_ids",
                description=(
                    "The power sensors, by their entity IDs, like "
                    f"['sensor.washing_machine_power']. At most {MAX_SENSORS}."
                ),
            ): probatio.All([str], probatio.Length(min=1, max=MAX_SENSORS)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Make what is missing, then add what can go on the dashboard at once."""
        helpers = integral_helpers(hass)
        preferences = await async_preferences(hass)
        dashboard = on_dashboard(preferences)

        rows: list[JsonObjectType] = []
        for entity_id in _unique(args["entity_ids"]):
            row = await _async_energy_sensor(hass, entity_id, helpers, preferences)
            if "status" not in row:
                row = _on_dashboard_already(row, dashboard) or row
            rows.append(row)

        rows = await self._async_add(hass, rows)

        return ToolResult(data=self._summary(rows))

    @staticmethod
    async def _async_add(
        hass: HomeAssistant, rows: list[JsonObjectType]
    ) -> list[JsonObjectType]:
        """Check the energy sensors the way the energy dashboard does, and add them.

        All in one change of the energy settings. Any warnings of the
        energy dashboard, like for a sensor made seconds ago, go along.
        """
        waiting = [str(row["energy_entity_id"]) for row in rows if "status" not in row]
        if not waiting:
            return rows

        checked = await async_check(hass, waiting, _PLACE)
        for index, row in enumerate(rows):
            if "status" in row:
                continue
            result = checked[str(row["energy_entity_id"])]
            if result.reasons:
                rows[index] = _skipped(
                    str(row["power_entity_id"]),
                    "The energy dashboard does not take "
                    f"{row['energy_entity_id']}: {'; and '.join(result.reasons)}.",
                    energy_entity_id=row["energy_entity_id"],
                    energy_sensor_made=row["energy_sensor_made"],
                )
            else:
                rows[index] = {**row, "warnings": result.warnings}

        adding = [row for row in rows if "status" not in row]
        if not adding:
            return rows

        refusal = await async_add(
            hass,
            _PLACE,
            [
                new_item(
                    str(row["energy_entity_id"]),
                    _PLACE,
                    None,
                    str(row["power_entity_id"]),
                )
                for row in adding
            ],
        )

        status = (
            {"status": "added"}
            if refusal is None
            else {"status": "failed", "reason": refusal}
        )
        return [{**row, **status} if "status" not in row else row for row in rows]

    @staticmethod
    def _summary(rows: list[JsonObjectType]) -> JsonObjectType:
        """Return the rows, with how many of each, and what happens next."""
        made = sum(1 for row in rows if row.get("energy_sensor_made"))
        added = sum(1 for row in rows if row["status"] == "added")
        summary: dict[str, Any] = {
            "total": len(rows),
            "energy_sensors_made": made,
            "added": added,
            "results": rows,
        }

        if added:
            summary["note"] = (
                f"Added {added} as individual devices to the energy dashboard. "
                f"{FILLS_IN} spook__energy_validate shows what the energy "
                "dashboard says of them meanwhile."
            )
        elif made:
            summary["note"] = (
                f"Made {made} energy sensors, none went on the energy "
                "dashboard: the results say why."
            )
        return summary
