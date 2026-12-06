"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.helpers.llm import ToolResult

from ....llm_tools import DEFAULT_LIMIT, MAX_LIMIT, READ_ONLY, AbstractSpookTool
from ....xray import async_get_xray
from ....xray_always_on import async_always_on_kwh_today
from ....xray_energy import (
    KIND_ENERGY,
    async_energy_today,
    async_get_xray_energy,
    estimated_devices,
    today_answer,
)
from ....xray_tools import (
    ENERGY_COUNTING_DESCRIPTION,
    ROOMS_ESTIMATED_DESCRIPTION,
    device_row,
    energy_rooms,
    estimated_row,
    not_on_energy_dashboard,
    rooms_not_counted,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

    from ....xray import Model
    from ....xray_energy import EnergyMap

_NO_SETTINGS = (
    "The energy settings of Home Assistant hold no grid, solar panels, "
    "battery or individual device, so nothing is added up. Setting up the "
    "energy dashboard (Settings > Dashboards > Energy) is what makes the "
    "totals."
)
_NO_RECORDER = (
    "The recorder could not answer right now, busy or too slow, so what was "
    "used today is not known. Try again in a moment."
)
_POWER_ONLY = (
    "The energy settings name no energy sensor: the grid, solar panels or "
    "battery there measure power only, and no individual device is set up. "
    "Today's totals come from energy sensors, so what was used today is not "
    "known, and it will not be until one is added to the energy settings "
    "(Settings > Dashboards > Energy). spook__xray_power_now says what the "
    "home uses right now."
)
_NOTHING_YET = (
    "No statistics are compiled today yet: the first come about five minutes "
    "past midnight. That is not 0 kWh, it is not known yet."
)
_NO_HOME = (
    "What the whole home used is not known: the energy settings have no "
    "grid, solar panels or home meter, or none of them has statistics "
    "today (see `home_missing`). The energy dashboard would say 0 kWh here, "
    "but a home whose meters say nothing did not use nothing."
)
_NEXT = (
    "Use spook__xray_power_now for what the home uses right now, and "
    "spook__energy_gaps for the sensors that are not on the energy dashboard."
)


def _biggest(
    model: Model,
    energy: EnergyMap,
    devices: dict[str, dict[str, Any]],
    limit: int,
) -> list[JsonObjectType]:
    """Return the devices that used the most today, by what their meters say.

    A device whose meters have no statistics today is not known, so not
    named.
    """
    found = sorted(
        (
            (row["kwh"], device_id, row)
            for device_id, row in devices.items()
            if device_id in model.devices and row["kwh"] is not None
        ),
        key=lambda item: -item[0],
    )
    estimated = estimated_devices(energy, KIND_ENERGY)
    rows: list[JsonObjectType] = []
    for _, device_id, row in found[:limit]:
        named = device_row(model, device_id)
        # A row the settings name, like one channel of a meter that holds
        # more, goes by that name, with its device beside.
        if row["name"] and row["name"] != named["name"]:
            named = {**named, "name": row["name"], "device": named["name"]}
        rows.append(
            estimated_row(
                {**named, "kwh": row["kwh"], "at_least": row["at_least"]},
                estimated=device_id in estimated,
            )
        )
    return rows


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Show what the home used today, room by room."""

    domain = DOMAIN
    name = "spook__xray_energy_today"
    title = "Energy today, room by room"
    description = (
        "Show the energy the home used since midnight, in kWh, from the "
        "statistics of Home Assistant, the way X-ray in Spook's panel shows "
        "it. Use it when someone asks how much energy, electricity or kWh "
        "the house used today, or which room or device used the most today; "
        "for another period, solar, gas, water or cost, use "
        "spook__energy_report. This tool gives the whole home (`home`), what the "
        "meters place (`placed`) and "
        "what they do not (`not_placed`), each room, and the devices that "
        "used the most: only what the energy settings count as a device's "
        "consumption. A row the settings name goes by that name, its device "
        "in `device`. `since` is midnight, `until` the end of the last "
        "statistics there are: the recorder compiles every five minutes, so "
        "an `until` further back means the statistics stopped there. In a time zone a half hour off the "
        "hour, today starts at the first statistics hour after midnight, "
        "like the energy dashboard's day: the first half hour is not in it. "
        "`always_on_kwh` is the part of today that never goes off: what is "
        "always on in the home times the hours since midnight, null when "
        "that is not known yet (spook__xray_always_on says why). "
        f"{ENERGY_COUNTING_DESCRIPTION} {ROOMS_ESTIMATED_DESCRIPTION}"
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of devices to name "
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
        """Ask the statistics of today once, and add up what the settings count."""
        limit: int = args["limit"]
        energy = await async_get_xray_energy(hass).async_map()
        today = await async_energy_today(hass, energy)
        model = await async_get_xray(hass).async_index()
        answer = today_answer(energy, today)

        data: JsonObjectType = {
            "set_up": energy.set_up,
            "since": answer["since"],
            "until": answer["until"],
            "always_on_kwh": async_always_on_kwh_today(hass, energy, today.since),
            "not_on_energy_dashboard": not_on_energy_dashboard(energy),
            "hint": _NEXT,
        }
        if not energy.set_up:
            data["no_energy_settings"] = _NO_SETTINGS
            return ToolResult(data=data)
        if not energy.meters and not any(source.energy for source in energy.sources):
            data["not_known"] = _POWER_ONLY
            return ToolResult(data=data)
        if not today.statistics:
            data["not_known"] = _NO_RECORDER
            return ToolResult(data=data)
        if today.until is None:
            data["not_known"] = _NOTHING_YET
            data["home_missing"] = answer["home_missing"]
            return ToolResult(data=data)

        data.update(
            {
                "home": answer["home"],
                "home_missing": answer["home_missing"],
                "placed": answer["placed"],
                "placed_at_least": answer["placed_at_least"],
                "not_placed": answer["not_placed"],
                "over": answer["over"],
                "rooms": energy_rooms(model, energy, answer["areas"], "kwh"),
                "rooms_not_counted": rooms_not_counted(model, energy, answer["areas"]),
                "using_most": _biggest(model, energy, answer["devices"], limit),
            }
        )
        if today.home is None:
            data["home_unknown"] = _NO_HOME
        return ToolResult(data=data)
