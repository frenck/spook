"""Spook - Your homie."""

from __future__ import annotations

from collections import defaultdict
from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.helpers.llm import ToolResult

from ....llm_tools import DEFAULT_LIMIT, MAX_LIMIT, READ_ONLY, AbstractSpookTool
from ....xray import async_get_xray
from ....xray_energy import (
    async_get_xray_energy,
    async_power_now,
    covered_on_its_device,
    power_answer,
)
from ....xray_tools import (
    ENERGY_COUNTING_DESCRIPTION,
    device_row,
    energy_rooms,
    not_on_energy_dashboard,
    rooms_measuring_nothing,
    rooms_not_counted,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

    from ....xray import Model
    from ....xray_energy import EnergyMap, Meter, PowerNow

_NO_SETTINGS = (
    "The energy settings of Home Assistant hold no grid, solar panels, "
    "battery or individual device, so nothing is added up: only what each "
    "device measures on its own. Setting up the energy dashboard (Settings > "
    "Dashboards > Energy) is what makes the totals."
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


def _covered(energy: EnergyMap, power: PowerNow, meters: list[Meter]) -> bool:
    """Return whether a meter above, on the same device, measures this one now.

    A power sensor can be the power of more than one meter, like a meter
    and its tariff meter: it is covered only when every one of them is.
    """
    return bool(meters) and all(
        covered_on_its_device(
            energy,
            meter,
            lambda up: up.part_of_now,
            lambda up: up.power is not None and power.watts.get(up.power) is not None,
            # The device of its power: that is how `using_most` groups.
            lambda up: _device_of(energy, up.power),
        )
        for meter in meters
    )


def _device_of(energy: EnergyMap, entity_id: str | None) -> str | None:
    """Return the device a sensor counts on, None for no device or not known.

    The twin that stands for its device: twins are one thing.
    """
    sensor = energy.sensors.get(entity_id or "")
    if sensor is None or sensor.device_id is None:
        return None
    return energy.stands_for(sensor.device_id)


def _biggest(
    model: Model, energy: EnergyMap, power: PowerNow, limit: int
) -> list[JsonObjectType]:
    """Return the devices that use the most right now, with their own power.

    The way the panel says it (`devicesNow`). Twins are one device. The grid
    meter and the inverter measure where power comes from, so they use
    nothing here. Only sensors the energy settings count add up: they say
    which meters measure apart. A device none of whose sensors they count
    shows the biggest one, which may be its total with its channels beside.
    """
    meters_on: dict[str, list[Meter]] = defaultdict(list)
    for meter in energy.meters.values():
        if meter.power:
            meters_on[meter.power].append(meter)

    sensors_of: dict[str, list[str]] = defaultdict(list)
    for device_id, its_power in energy.its_power.items():
        sensors_of[energy.stands_for(device_id)].extend(its_power)

    found: list[tuple[float, JsonObjectType]] = []
    for device_id, its_power in sensors_of.items():
        if device_id not in model.devices:
            continue
        measuring = [
            entity_id for entity_id in its_power if not energy.sensors[entity_id].source
        ]
        counted = [
            entity_id for entity_id in measuring if energy.sensors[entity_id].counted
        ]
        values = [
            power.watts.get(entity_id)
            for entity_id in counted or measuring
            if not _covered(energy, power, meters_on.get(entity_id, []))
        ]
        known = [value for value in values if value is not None]
        if not known:
            continue

        watts = sum(known) if counted else max(known)
        found.append(
            (
                watts,
                {
                    **device_row(model, device_id),
                    "watts": round(watts, 1),
                    "at_least": len(known) < len(values),
                    "counted": bool(counted),
                },
            )
        )
    found.sort(key=lambda item: -item[0])
    return [row for _, row in found[:limit]]


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Show what the home uses right now, room by room."""

    domain = DOMAIN
    name = "spook__xray_power_now"
    title = "Power right now, room by room"
    description = (
        "Show the power the home uses right now, in W, the way X-ray in "
        "Spook's panel shows it: the whole home (`home`), what the meters "
        "place (`placed`) and what they do not (`not_placed`), each room with "
        "how many devices measure there, the rooms where nothing measures, "
        "and the devices that use the most now. `over` true means the meters "
        "place more than the home uses, measured a moment apart. "
        f"{ENERGY_COUNTING_DESCRIPTION} Use it to answer 'what uses so much "
        "power right now' or 'which room uses the most'."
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
