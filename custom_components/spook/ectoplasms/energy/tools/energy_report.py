"""Spook - Your homie."""

from __future__ import annotations

from functools import partial
from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.helpers.llm import ToolResult
from homeassistant.util import dt as dt_util

from ....energy_dashboard.report import (
    PERIODS,
    Report,
    cost_sensors_of,
    cost_statistics,
    meters_of,
    period_bounds,
    read_statistics,
)
from ....energy_dashboard.tools import ENERGY_DOMAIN, async_preferences
from ....llm_tools.base import MAX_LIMIT, READ_ONLY, AbstractSpookTool, ToolGroup, error
from ....recorder_database.questions import (
    RecorderDidNotAnswer,
    async_ask_in_time,
    recorder_can_answer,
)
from ....runs.arguments import as_time, time_argument

if TYPE_CHECKING:
    from datetime import datetime

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext

# Top consumers to give when nobody says how many.
_DEFAULT_CONSUMERS = 10


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Report what the energy dashboard measured over a period."""

    domain = ENERGY_DOMAIN
    name = "spook__energy_report"
    group = ToolGroup.ENERGY
    icon = "mdi:chart-bar"
    title = "Report on energy use"
    description = (
        "Report what the energy dashboard of Home Assistant measured over a "
        "period, from the long-term statistics of its meters: energy from and "
        "to the grid, solar production and how much of it the house kept, "
        "battery charge and discharge with the lowest and highest state of "
        "charge, gas and water. Use it when someone asks how much electricity, "
        "gas or water the house used, how much the solar panels made, what "
        "energy cost, or which appliance used the most this week, month or "
        "year. For the power used right now, use spook__xray_power_now "
        "instead. What the house used, added up the way the dashboard does. "
        "The individual devices that used the most, with their share, and the "
        "untracked rest: a device inside another one with included_in counts "
        "once. The cost, where the dashboard has prices or cost statistics. "
        "Electricity in kWh, water in m³, money in the currency of the house. "
        "A number nothing measured is null, and notes say why: never a guess. "
        "Use spook__energy_validate when the numbers look wrong."
    )
    prompt_hint = (
        "Use spook__energy_report for how much energy, gas or water the "
        "house used, produced or paid for."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "period",
                description=(
                    "The period, in the time zone of the house. A week starts "
                    "on Monday, last_30_days is today and the 29 days before "
                    "it (default: today). Leave it out when giving start_time."
                ),
            ): probatio.In(PERIODS),
            probatio.Optional(
                "start_time",
                description=(
                    "Start of the period as an ISO 8601 datetime, instead of "
                    "a named period. Local time is used when no UTC offset is "
                    "given."
                ),
            ): probatio.All(str, time_argument),
            probatio.Optional(
                "end_time",
                description=(
                    "End of the period as an ISO 8601 datetime, with "
                    "start_time (default: now)."
                ),
            ): probatio.All(str, time_argument),
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of top consumers to return "
                    f"(default: {_DEFAULT_CONSUMERS}, max: {MAX_LIMIT})."
                ),
                default=_DEFAULT_CONSUMERS,
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=1, max=MAX_LIMIT)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Read the meters of the dashboard over the period, and add them up."""
        if (bounds := _bounds(args)) is None:
            return error(
                "Give a period, or a start_time with an optional end_time, "
                "not both. An end_time needs a start_time."
            )
        start, end, name = bounds
        if end <= start:
            return error("The end of the period has to come after its start.")

        preferences = await async_preferences(hass)
        meters = meters_of(preferences)
        cost_sensors = cost_sensors_of(hass)
        wanted = {**cost_statistics(meters, cost_sensors), **meters.wanted()}
        if not wanted:
            return error(
                "Nothing is on the energy dashboard yet, so there is nothing "
                "to report. spook__energy_gaps finds what could go on it."
            )

        if not recorder_can_answer(hass):
            return error(
                "The recorder is upgrading its database, and the energy "
                "dashboard's statistics cannot be read until it is done. Try "
                "again later."
            )

        try:
            answers = await async_ask_in_time(
                hass, partial(read_statistics, hass, start, end, wanted)
            )
        except RecorderDidNotAnswer:
            return error(
                "The recorder did not answer in time. Try again in a while, "
                "or ask for a shorter period."
            )

        report = Report(hass, meters, answers)
        data: dict[str, Any] = {
            "period": {
                "name": name,
                "start": as_time(start),
                "end": as_time(end),
                "time_zone": hass.config.time_zone,
            },
            **report.as_data(cost_sensors, args["limit"]),
        }

        return ToolResult(data=data)


def _bounds(args: dict[str, Any]) -> tuple[datetime, datetime, str | None] | None:
    """Return the start and end of the period asked for, and its name.

    None when the arguments contradict each other.
    """
    now = dt_util.now()

    if "start_time" in args:
        if "period" in args:
            return None
        return args["start_time"], min(args.get("end_time", now), now), None

    if "end_time" in args:
        return None

    name = args.get("period", "today")
    start, end = period_bounds(name, now)
    return start, end, name
