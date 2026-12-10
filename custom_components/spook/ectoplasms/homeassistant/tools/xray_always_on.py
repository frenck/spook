"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.helpers.llm import ToolResult

from ....house.things import ThingNotFoundError, async_find_thing
from ....llm_tools.base import READ_ONLY, AbstractSpookTool, ToolGroup, error
from ....xray.always_on import (
    REASON_COARSE,
    REASON_GAPS,
    REASON_GOES_DOWN,
    REASON_HOME_PARTS_MISSING,
    REASON_NO_SETTINGS,
    REASON_NO_STATISTICS,
    REASON_TOO_NEW,
    REASON_UNSTEADY,
    always_on_answer,
    async_always_on,
    async_meant_on,
)
from ....xray.energy import async_get_xray_energy
from ....xray.model import async_get_xray
from ....xray.tools import (
    ALWAYS_ON_FLOORS,
    ENERGY_FLOORS_DESCRIPTION,
    async_find_device,
    device_row,
    energy_floors,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

    from ....xray.model import Model

_DEFAULT_LIMIT: Final = 10
_MAX_LIMIT: Final = 50

# The same as the panel says them, for a model.
_REASONS: Final = {
    REASON_NO_SETTINGS: (
        "The energy settings hold nothing to tell it by. Setting up the energy "
        "dashboard (Settings > Dashboards > Energy) is what makes it."
    ),
    REASON_NO_STATISTICS: (
        "There are no statistics to read: the recorder could not answer right "
        "now, or holds none of this meter."
    ),
    REASON_TOO_NEW: "It is too new: it needs seven full days. `from` says when.",
    REASON_GAPS: "Too many hours are missing this week: fewer than five full days.",
    REASON_UNSTEADY: (
        "It changes from day to day, like a pond pump on a schedule or a heat "
        "pump following the weather: the lowest hours lie too far apart."
    ),
    REASON_COARSE: "Its meter counts in steps too big to tell an hour by.",
    REASON_GOES_DOWN: "Its meter went down this week, on too many days.",
    REASON_HOME_PARTS_MISSING: (
        "The statistics of a source miss some hours (see `home_missing`), so "
        "those hours are not known."
    ),
}

_PLACED: Final = (
    "`placed` is what the meters of the energy settings never let go off, "
    "added up; `not_placed` is what is always on in the home beyond what the "
    "meters' always on adds up to: `home` minus `placed`, never below 0, not "
    "a rest worked out hour by hour. Each room is its own number, so the "
    "rooms do not add up to `placed`. With `part_missing`, a meter has no "
    "number this week (see `cannot_tell`) and is left out of `placed`: say "
    'a part is missing, never "at least" or "up to". Counted, it can '
    "change which days are full, and move both numbers either way."
)

_NEXT: Final = (
    "Use spook__energy_gaps for power that is not in the energy settings: "
    "that is never counted here."
)


def _says(row: dict[str, Any]) -> JsonObjectType:
    """Return an answer the short way: a number, or why there is none."""
    if row["watts"] is not None:
        return {"watts": row["watts"], "kwh_a_day": row["kwh_a_day"]}

    said: JsonObjectType = {
        "reason": row["reason"],
        "says": _REASONS.get(row["reason"], row["reason"]),
    }
    if row["from"] is not None:
        said["from"] = row["from"]
    return said


def _kwh_a_day(watts: float | None) -> float | None:
    """Return what always on comes to in a day, in kWh, the way a room says it."""
    return None if watts is None else round(watts * 24 / 1000, 2)


def _area_name(model: Model, area_id: str | None) -> str | None:
    """Return the name of an area, None for no room yet."""
    area = model.areas.get(area_id) if area_id else None
    return area.name if area is not None else None


def _device_lists(
    model: Model,
    devices: list[dict[str, Any]],
    area_id: str | None,
    device_id: str | None,
    limit: int,
) -> JsonObjectType:
    """Return the devices in three lists, each cut at the limit, with totals.

    Biggest first in each. What is meant to be on goes in its own list,
    with a number or not.
    """
    devices = [
        row
        for row in devices
        if row["device"] in model.devices
        and (area_id is None or row["area"] == area_id)
        and (device_id is None or row["device"] == device_id)
    ]
    lists: dict[str, list[dict[str, Any]]] = {
        "always_on": [],
        "meant_on": [],
        "cannot_tell": [],
    }
    for row in devices:
        if row["meant_on"]:
            lists["meant_on"].append(row)
        elif row["watts"] is not None:
            lists["always_on"].append(row)
        else:
            lists["cannot_tell"].append(row)

    return {
        "devices_total": len(lists["always_on"]),
        "meant_on_total": len(lists["meant_on"]),
        "cannot_tell_total": len(lists["cannot_tell"]),
        **{
            key: [
                {**device_row(model, row["device"]), **_says(row)}
                for row in rows[:limit]
            ]
            for key, rows in lists.items()
        },
    }


def _narrowed_to(
    hass: HomeAssistant, model: Model, args: dict[str, Any]
) -> tuple[str | None, str | None] | str:
    """Return the area and the device asked for, or why there is none."""
    if "area" in args and "device" in args:
        return "Ask for an area or a device, not both."

    if "area" in args:
        try:
            return async_find_thing(hass, args["area"], "area").id, None
        except ThingNotFoundError as err:
            return str(err)

    if "device" in args:
        found = async_find_device(hass, model, args["device"])
        if isinstance(found, str):
            return found
        return None, found.device_id

    return None, None


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Show what is always on in the home, room by room and device by device."""

    domain = DOMAIN
    name = "spook__xray_always_on"
    group = ToolGroup.XRAY
    icon = "spook:power-sleep-off"
    title = "What is always on"
    description = (
        "Show what is always on in the home: the standby use, base load, "
        "phantom load or idle use that never goes off, in W and in kWh a "
        "day, the way X-ray in Spook's panel shows it. Use it when someone "
        "asks what uses power all the time, what their standby use is, or "
        "why their night use is so high. It is the median of the lowest "
        "hour of each of the last seven full days, from the statistics of "
        "Home Assistant: the whole `home`, what the meters place, each room "
        "biggest first, each floor, and the devices. Only what the energy "
        "settings count as a device's consumption. `always_on` lists "
        "the devices biggest first; `meant_on` the ones the person said are "
        "meant to be on, like the fridge, or that Spook was told to skip; "
        "`cannot_tell` the ones without a number this week, with the reason "
        "in words. Never money: prices change by the hour, and part of it is "
        "fed by the sun or a battery. There is no tool to say a device is "
        "meant to be on: that is the person's call, made in X-ray, as an "
        "agent cannot see what is behind a plug. Each room is its own "
        "number, so a floor is the sum of its rooms, the way the panel adds "
        "it up, and `part_missing` there says a room on it has a part "
        f"missing. {ENERGY_FLOORS_DESCRIPTION}"
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "area",
                description="Only this room: its area ID or name.",
            ): str,
            probatio.Optional(
                "device",
                description=(
                    "Only this device: its device ID, its name, or the ID of "
                    "one of its entities."
                ),
            ): str,
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of devices in each list "
                    f"(default: {_DEFAULT_LIMIT}, max: {_MAX_LIMIT})."
                ),
                default=_DEFAULT_LIMIT,
            ): probatio.All(
                probatio.Coerce(int), probatio.Range(min=1, max=_MAX_LIMIT)
            ),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Ask the week once, and line up what never goes off."""
        limit: int = args["limit"]
        model = await async_get_xray(hass).async_index()
        narrowed = _narrowed_to(hass, model, args)
        if isinstance(narrowed, str):
            return error(narrowed)
        area_id, device_id = narrowed

        energy = await async_get_xray_energy(hass).async_map()
        if device_id is not None:
            device_id = energy.stands_for(device_id)
        answer = always_on_answer(
            energy,
            await async_always_on(hass, energy),
            async_meant_on(hass, energy),
        )

        data: JsonObjectType = {
            "set_up": answer["set_up"],
            "days": answer["days"],
            "hint": _NEXT,
        }
        if not answer["set_up"]:
            data["not_known"] = _REASONS[REASON_NO_SETTINGS]
            return ToolResult(data=data)
        if not answer["statistics"]:
            data["not_known"] = _REASONS[REASON_NO_STATISTICS]
            return ToolResult(data=data)

        if area_id is None and device_id is None:
            data.update(
                {
                    "home": _says(answer["home"]),
                    "home_missing": answer["home_missing"],
                    "placed": answer["placed"],
                    "not_placed": answer["not_placed"],
                    "part_missing": answer["part_missing"],
                    "placed_says": _PLACED,
                    "floors": [
                        {**floor, "kwh_a_day": _kwh_a_day(floor["watts"])}
                        for floor in energy_floors(
                            model,
                            answer["rooms"],
                            ALWAYS_ON_FLOORS,
                            answer["home"]["watts"],
                        )
                    ],
                }
            )

        if device_id is None:
            data["rooms"] = [
                {
                    "area": _area_name(model, room["area"]),
                    **_says(room),
                    "part_missing": room["part_missing"],
                }
                for room in answer["rooms"]
                if area_id is None or room["area"] == area_id
            ]

        data.update(_device_lists(model, answer["devices"], area_id, device_id, limit))
        return ToolResult(data=data)
