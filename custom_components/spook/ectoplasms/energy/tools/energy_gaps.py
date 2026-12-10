"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.const import ATTR_UNIT_OF_MEASUREMENT
from homeassistant.helpers.llm import ToolResult

from ....energy_dashboard.device_gaps import (
    SKIP,
    USED_OVER_DAYS,
    async_device_gaps,
    async_used_recently,
)
from ....energy_dashboard.tools import ENERGY_DOMAIN
from ....house.matching import describe
from ....llm_tools.base import (
    DEFAULT_LIMIT,
    MAX_LIMIT,
    READ_ONLY,
    AbstractSpookTool,
    ToolGroup,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

    from ....energy_dashboard.device_gaps import DeviceGap

#: What a device used, by the key it is handed over with.
USED: Final = f"used_last_{USED_OVER_DAYS}_days_kwh"


def _row(
    hass: HomeAssistant, gap: DeviceGap, used: dict[str, float | None] | None
) -> JsonObjectType:
    """Return one device, with what to do with it and why."""
    row: dict[str, Any] = {
        **describe(hass, gap.state),
        "recommendation": gap.recommendation,
        "unit": gap.state.attributes.get(ATTR_UNIT_OF_MEASUREMENT),
        "power_entity_id": gap.power_entity_id,
        "included_in": gap.included_in,
        "estimate": gap.estimate,
        "production": gap.production,
        USED: None if used is None else used.get(gap.entity_id),
        "reason": gap.reason,
    }
    if gap.alternatives:
        row["alternatives"] = gap.alternatives
    if gap.ask:
        row["ask"] = gap.ask
    return row


def _ranked(rows: list[JsonObjectType]) -> list[JsonObjectType]:
    """Return the rows by what they used, the most first, unknown last.

    Sorted by name before, which stays the order among the unknown.
    """
    return sorted(
        rows,
        key=lambda row: (
            row[USED] is None,
            -float(row[USED] or 0),  # type: ignore[arg-type]
        ),
    )


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """List what could be on the energy dashboard, and is not, per device."""

    domain = ENERGY_DOMAIN
    name = "spook__energy_gaps"
    group = ToolGroup.ENERGY
    icon = "mdi:magnify-scan"
    title = "Find what is missing from the energy dashboard"
    description = (
        "Find what could be on the energy dashboard of Home Assistant and is "
        "not, one recommendation per device, the biggest user first (by what "
        f"it used over the last {USED_OVER_DAYS} days, from the long-term "
        "statistics, where there are any). Use it when someone asks what is "
        "missing from the energy dashboard, which devices are not tracked "
        "yet, or how to start or complete monitoring of electricity, power "
        "or kWh. Each says what to do: "
        "'add_existing' (an energy sensor of the device: "
        "spook__add_to_energy, or spook__energy_setup), 'create_integral' "
        "(only a power sensor: spook__energy_setup makes its energy sensor "
        "and adds it), 'turn_on_powercalc_energy' (PowerCalc estimates its "
        "power, but its energy sensor is off: the person turns it on in "
        "PowerCalc) or 'skip', each with the reason. A device with an energy "
        "sensor of PowerCalc gets that one, also next to a meter of its own; "
        "the reason then asks the person whether that meter counts the same. "
        "'estimate' is true when it is an estimate: call it one. "
        "Without PowerCalc, a device that measures its own energy gets that "
        "sensor. Never an integral of a power sensor of PowerCalc, or next to "
        "an energy sensor of the device. "
        "'included_in' suggests the individual device on the dashboard it is "
        "part of, only where the device registry shows it is connected "
        "through that one's device. 'production' marks a device that is part "
        "of a solar source, battery or grid on the dashboard: no consumer. "
        "'ask' is a question for the person, like a name that sounds like "
        "solar. Each with its device and area. Sensors that are part of the "
        "energy dashboard in any way are left out, and so are power sensors "
        "of a device that is on it already."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of devices to return in each list "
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
        """List the devices that are not on the dashboard, biggest first."""
        gaps = await async_device_gaps(hass)
        used = await async_used_recently(hass, [gap.entity_id for gap in gaps])
        limit = args["limit"]

        rows = [_row(hass, gap, used) for gap in gaps]
        devices = _ranked([row for row in rows if row["recommendation"] != SKIP])
        skipped = [row for row in rows if row["recommendation"] == SKIP]

        data: dict[str, Any] = {
            "devices_total": len(devices),
            "devices": devices[:limit],
            "skipped_total": len(skipped),
            "skipped": skipped[:limit],
        }
        if used is None and gaps:
            data["note"] = (
                "The recorder did not answer in time, so what each device used "
                "is not known: the devices are by name, not by what they use."
            )
        return ToolResult(data=data)
