"""Spook - Your homie."""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.helpers.llm import ToolAnnotations, ToolResult
from homeassistant.util.hass_dict import HassKey

from ....energy_dashboard.planning import (
    ADDED,
    NOT_WHAT_WAS_SHOWN,
    async_carry_out,
    async_plan,
)
from ....energy_dashboard.tools import ENERGY_DOMAIN, FILLS_IN
from ....llm_tools.base import AbstractSpookTool, ToolGroup, error

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

    from ....energy_dashboard.planning import Plan

# One helper per power sensor, each through its own flow. Enough for a
# house full of smart plugs, short of a conversation that waits for long.
MAX_SENSORS = 25

# One plan carried out at a time: two confirms of the same plan, close
# together, would otherwise both find it still the same, and both do it.
_CARRYING_OUT: HassKey[asyncio.Lock] = HassKey("spook_energy_setup_carrying_out")

_NEXT: Final = (
    "Show the person the plan: each device, the sensor that goes on, "
    "measured, integral, or PowerCalc's (an estimate, or powercalc when it "
    "is none), its name and what it is part of. Call PowerCalc's numbers "
    "what they are, never measured. Only "
    "when they agree, call again with the same entity_ids and settings, and "
    "confirm set to this confirm token."
)


def _preview(plan: Plan) -> JsonObjectType:
    """Return the plan for the person, with a confirm token if it adds anything."""
    adding = len(plan.adding())
    data: dict[str, Any] = {
        "action": "nothing_changed",
        "total": len(plan.rows),
        "will_add": adding,
        "will_make": sum(1 for row in plan.adding() if row.make is not None),
        "plan": [row.as_dict() for row in plan.rows],
    }
    if adding:
        data["confirm"] = plan.token()
        data["next"] = _NEXT
    else:
        data["next"] = (
            "Nothing on this plan goes on the energy dashboard: the plan says why."
        )
    return data


def _summary(plan: Plan) -> JsonObjectType:
    """Return how each device went, how many of each, and what happens next."""
    made = sum(1 for row in plan.rows if row.made)
    added = sum(1 for row in plan.rows if row.status == ADDED)
    data: dict[str, Any] = {
        "action": "carried_out",
        "total": len(plan.rows),
        "energy_sensors_made": made,
        "added": added,
        "results": [row.as_dict() for row in plan.rows],
    }

    if added:
        data["note"] = (
            f"Added {added} as individual devices to the energy dashboard. "
            f"{FILLS_IN} spook__energy_validate shows what the energy "
            "dashboard says of them meanwhile."
        )
    elif made:
        data["note"] = (
            f"Made {made} energy sensors, none went on the energy dashboard: "
            "the results say why."
        )
    return data


def _unknown_settings(args: dict[str, Any]) -> str | None:
    """Return why the settings name a sensor that is not asked for, if they do."""
    asked = {entity_id.strip().lower() for entity_id in args["entity_ids"]}
    stray = sorted(
        str(setting["entity_id"]).strip().lower()
        for setting in args.get("settings") or []
        if str(setting["entity_id"]).strip().lower() not in asked
    )
    if not stray:
        return None
    return (
        f"The settings are for {', '.join(stray)}, which is not in entity_ids. "
        "Settings go with a sensor of the plan."
    )


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Plan the devices for the energy dashboard, and set them up once agreed."""

    domain = ENERGY_DOMAIN
    name = "spook__energy_setup"
    group = ToolGroup.ENERGY
    icon = "spook:smart-plug"
    title = "Set devices up for the energy dashboard"
    description = (
        "Put a list of devices on the energy dashboard of Home Assistant as "
        "individual devices, in two steps. Use it when someone wants to set up "
        "energy monitoring, or track the electricity use of several appliances "
        "or smart plugs at once. For one sensor that already measures "
        "energy (kWh), spook__add_to_energy is enough; one that only "
        "measures power (W) needs this tool or spook__create_energy_sensor "
        "first. Each sensor in entity_ids is one device. PowerCalc goes "
        "first: for a power sensor of a device with an energy sensor of "
        "PowerCalc, that one goes on, the same pick spook__energy_gaps makes. "
        "A meter of such a device asked for by name goes on as asked, with a "
        "warning: it may count what PowerCalc does not. A power sensor of PowerCalc "
        "without its energy sensor gets no integral: the plan says to turn "
        "that one on in PowerCalc. Any other power sensor gets its energy "
        "sensor made (an integral helper, as spook__create_energy_sensor "
        "does) unless it has one, an energy sensor goes on as it is. Without "
        "confirm it changes nothing, and returns the plan: per device the "
        "sensor that goes on, whether it is measured, an integral, an "
        "estimate by PowerCalc or other energy of PowerCalc (powercalc), its "
        "name on the dashboard and what it is part of, with a "
        "confirm token. Show that to the person. Only after they agree, call "
        "again with the same entity_ids and settings, and confirm set to that "
        "token: it does exactly that plan, in one go, and refuses when the "
        "plan changed since. settings gives a device its name or included_in, "
        "the device it is part of. Without a name, a name another device on "
        "the dashboard shows already gets the area along. A power sensor whose "
        "device measures energy itself, without PowerCalc, is skipped: its "
        "own energy sensor belongs on the dashboard. Energy sensors made just "
        "now have no value "
        "or statistics for a few minutes. Find the devices with "
        "spook__energy_gaps first."
    )
    prompt_hint = (
        "Before setting devices up for the energy dashboard, call "
        "spook__energy_setup without confirm and show the person the plan."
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
                    "The sensors, one per device, by their entity IDs: a "
                    "power sensor like 'sensor.washing_machine_power', or an "
                    "energy sensor like 'sensor.fridge_energy'. At most "
                    f"{MAX_SENSORS}."
                ),
            ): probatio.All([str], probatio.Length(min=1, max=MAX_SENSORS)),
            probatio.Optional(
                "settings",
                description=(
                    "What a device gets besides its sensor, per sensor of "
                    "entity_ids: 'name', the name the dashboard shows, and "
                    "'included_in', the individual device it is part of: its "
                    "energy sensor on the dashboard, or a sensor of this "
                    "same plan, like the power sensor of a metered plug."
                ),
            ): probatio.All(
                [
                    probatio.Schema(
                        {
                            probatio.Required("entity_id"): str,
                            probatio.Optional("name"): probatio.All(
                                str, probatio.Length(min=1)
                            ),
                            probatio.Optional("included_in"): probatio.All(
                                str, probatio.Length(min=1)
                            ),
                        }
                    )
                ],
                probatio.Length(max=MAX_SENSORS),
            ),
            probatio.Optional(
                "confirm",
                description=(
                    "The confirm token of the plan the person saw and agreed "
                    "to, to carry it out. Left out, it only plans."
                ),
            ): str,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Plan, or carry out the plan the person agreed to."""
        if (stray := _unknown_settings(args)) is not None:
            return error(stray)

        confirm: str | None = args.get("confirm")
        if confirm is None:
            plan = await async_plan(
                hass, args["entity_ids"], args.get("settings") or []
            )
            return ToolResult(data=_preview(plan))

        lock = hass.data.setdefault(_CARRYING_OUT, asyncio.Lock())
        async with lock:
            # Worked out again: what the person agreed to may have changed.
            plan = await async_plan(
                hass, args["entity_ids"], args.get("settings") or []
            )
            if not plan.adding() or confirm != plan.token():
                return error(NOT_WHAT_WAS_SHOWN)
            await async_carry_out(hass, plan)

        return ToolResult(data=_summary(plan))
