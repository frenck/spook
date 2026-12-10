"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.helpers.llm import ToolResult

from ....llm_tools.base import (
    DEFAULT_LIMIT,
    MAX_LIMIT,
    READ_ONLY,
    AbstractSpookTool,
    ToolGroup,
)
from ....xray.energy import (
    async_get_xray_energy,
    async_power_now,
    devices_now,
    power_answer,
)
from ....xray.model import async_get_xray
from ....xray.tools import (
    ENERGY_COUNTING_DESCRIPTION,
    ENERGY_FLOORS_DESCRIPTION,
    WATTS_FLOORS,
    device_row,
    energy_floors,
    energy_rooms,
    not_on_energy_dashboard,
    rooms_measuring_nothing,
    rooms_not_counted,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

    from ....xray.energy import EnergyMap, PowerNow
    from ....xray.model import Model

_NO_SETTINGS = (
    "The energy settings of Home Assistant hold no grid, solar panels, "
    "battery or individual device, so nothing is added up and no device is "
    "said to use anything: a power sensor is not always electricity used, "
    "like a stove's heat or a phase of the grid meter. Setting up the energy "
    "dashboard (Settings > Dashboards > Energy) is what makes the totals."
)
_NO_HOME = (
    "What the whole home uses is not known: the energy settings have no "
    "power sensor for the grid, solar panels or a home meter, or none of "
    "them has a number right now (see `home_missing`). The energy dashboard "
    "would say 0 W here, but a home whose meters say nothing does not use "
    "nothing."
)
_NEXT = (
    "Use spook__xray_energy_today for what was used today, and "
    "spook__energy_gaps for the sensors that are not on the energy dashboard."
)


def _biggest(
    model: Model, energy: EnergyMap, power: PowerNow, limit: int
) -> list[JsonObjectType]:
    """Return the devices that use the most right now, biggest first.

    What the energy settings count, the way the panel says it
    (`devices_now`). A row the settings name, like one channel of a meter
    that holds more, goes by that name, with its device beside.
    """
    found = sorted(
        (
            (used.value, device_id, used)
            for device_id, used in devices_now(energy, power.watts).items()
            if device_id in model.devices
        ),
        key=lambda item: -item[0],
    )
    rows: list[JsonObjectType] = []
    for _, device_id, used in found[:limit]:
        row = device_row(model, device_id)
        if used.name and used.name != row["name"]:
            row = {**row, "name": used.name, "device": row["name"]}
        rows.append({**row, "watts": round(used.value, 1), "at_least": used.at_least})
    return rows


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Show what the home uses right now, room by room."""

    domain = DOMAIN
    name = "spook__xray_power_now"
    group = ToolGroup.XRAY
    icon = "mdi:meter-electric-outline"
    title = "Power right now, room by room"
    description = (
        "Show the power the home uses right now, in W, the way X-ray in "
        "Spook's panel shows it. Use it when someone asks what uses so much "
        "power or electricity right now, how many watts the house draws, or "
        "which room, floor or device uses the most now; for the energy used today, "
        "use spook__xray_energy_today, for another period "
        "spook__energy_report. "
        "It gives the whole home (`home`), what the meters "
        "place (`placed`) and what they do not (`not_placed`), each room with "
        "how many devices measure there, the rooms where nothing measures, "
        "each floor, and the devices that use the most now: only what the energy settings "
        "count as a device's consumption, empty without energy settings. A "
        "row the settings name goes by that name, its device in `device`. "
        "`over` true means the meters "
        "place more than the home uses, measured a moment apart. "
        f"{ENERGY_COUNTING_DESCRIPTION} {ENERGY_FLOORS_DESCRIPTION}"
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
        """Read what measures power, and add up what the settings count."""
        limit: int = args["limit"]
        energy = await async_get_xray_energy(hass).async_map()
        model = await async_get_xray(hass).async_index()
        power = async_power_now(hass, energy)
        answer = power_answer(power, set_up=energy.set_up)

        data: JsonObjectType = {"set_up": energy.set_up}
        if energy.set_up:
            data.update(
                {
                    "home": answer["home"],
                    "home_missing": answer["home_missing"],
                    "placed": answer["placed"],
                    "placed_at_least": answer["placed_at_least"],
                    "not_placed": answer["not_placed"],
                    "over": answer["over"],
                    "rooms": energy_rooms(model, energy, answer["areas"], "watts"),
                    "floors": energy_floors(
                        model, answer["areas"], WATTS_FLOORS, answer["home"]
                    ),
                }
            )
            if power.home is None:
                data["home_unknown"] = _NO_HOME
        else:
            data["no_energy_settings"] = _NO_SETTINGS

        data.update(
            {
                "rooms_measuring_nothing": rooms_measuring_nothing(model, energy),
                # Without energy settings, nothing is counted anywhere.
                "rooms_not_counted": rooms_not_counted(
                    model, energy, answer["areas"] if energy.set_up else ()
                ),
                "using_most": _biggest(model, energy, power, limit),
                "not_on_energy_dashboard": not_on_energy_dashboard(energy),
                "hint": _NEXT,
            }
        )
        return ToolResult(data=data)
