"""Spook - Your homie."""

from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any, Final, override

import probatio
import voluptuous as vol

from homeassistant.components.weather import DOMAIN
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.llm import ToolResult
from homeassistant.util import dt as dt_util

from ....llm_tools.base import READ_ONLY, AbstractSpookTool, ToolGroup, error
from ....runs.arguments import entity_id_argument
from ..forecast import (
    PERIODS,
    UNITS,
    WINDOW_IN_THE_NEXT,
    WINDOW_PERIOD,
    Forecast,
    Slot,
    forecast_slots,
    forecast_type_of,
    slots_in_window,
    units_of,
    window_bounds,
)
from ..forecast_cache import async_fetch_forecast, weather_entity
from ..forecast_forms import is_weather

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext

# Enough for every weather service a house could have.
MAX_ENTITY_IDS: Final = 10

# Without a window, the day ahead.
DEFAULT_WINDOW: Final = timedelta(days=1)

# No forecast reaches further than this.
MAX_WINDOW: Final = timedelta(days=16)

# What a slot says, for an agent to answer with.
SUMMARY: Final = (
    "condition",
    "temperature",
    "templow",
    "precipitation",
    "precipitation_probability",
    "wind_speed",
    "wind_gust_speed",
    "uv_index",
    "humidity",
    "cloud_coverage",
    "is_daytime",
)


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Answer what the forecast of a weather entity says, slot by slot."""

    domain = DOMAIN
    name = "spook__weather_forecast"
    group = ToolGroup.HOME_AT_A_GLANCE
    icon = "mdi:weather-partly-cloudy"
    title = "Weather forecast"
    description = (
        "Reads the forecast of weather entities, slot by slot: for each slot "
        "its start and end, the weather (condition), the temperature and the "
        "low, the precipitation (rain, snow and hail, as an amount) and the "
        "chance of it, the wind speed and gusts, the UV index, the humidity "
        "and the cloud cover, as far as the forecast has them. Hourly when "
        "the weather entity has that, else twice daily, else daily. Use it "
        "when someone asks: will it rain today, do I need an umbrella, what "
        "should I wear, is it going to freeze tonight, frost, is a heat wave "
        "coming, how hot will it get tomorrow, how windy is it going to be, "
        "is it too windy for the awning, do I need sunscreen, can I hang the "
        "laundry outside, is it dry enough to mow the lawn or paint, should "
        "the garden be watered, when does the rain stop. Give the weather "
        "entities, or none for all of them. Give a window as 'in_the_next' "
        "(like '06:00:00', or '48:00:00' for two days) or as a 'period': "
        "today (the rest of it), tonight (from 18:00, or now, until 09:00) "
        "or tomorrow; without one, the next 24 hours. Times are in Home "
        "Assistant's time zone, numbers in the weather entity's own units, "
        "which it gives along. Answer from the slots; a slot covers its "
        "start until the next one starts. When the window reaches past the "
        "forecast, it says so."
    )
    prompt_hint = (
        "Use spook__weather_forecast for what the weather will do: rain, "
        "frost, heat, wind, UV, what to wear."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "entity_ids",
                description=(
                    "The weather entities, like ['weather.home'], at most "
                    f"{MAX_ENTITY_IDS}. Without, every weather entity."
                ),
            ): probatio.All([str], probatio.Length(min=1, max=MAX_ENTITY_IDS)),
            probatio.Optional(
                WINDOW_IN_THE_NEXT,
                description=(
                    "Look ahead this far from now, as HH:MM:SS, like "
                    "'06:00:00'. Hours go past 24: '48:00:00' is two days. "
                    "Give this or period."
                ),
            ): str,
            probatio.Optional(
                WINDOW_PERIOD,
                description=(
                    "today, tonight or tomorrow, in Home Assistant's time "
                    "zone. Give this or in_the_next."
                ),
            ): probatio.In(list(PERIODS)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Read the forecasts."""
        window = _tool_window(args)
        if isinstance(window, str):
            return error(window)

        entity_ids = _tool_entity_ids(hass, args)
        if isinstance(entity_ids, str):
            return error(entity_ids)

        bounds = window_bounds(window, dt_util.utcnow())
        entities: dict[str, Any] = {}
        for entity_id in entity_ids:
            forecast = await _async_forecast(hass, entity_id)
            if isinstance(forecast, str):
                entities[entity_id] = {"error": forecast}
                continue

            part = slots_in_window(forecast, bounds)
            entities[entity_id] = {
                "forecast_type": forecast.forecast_type,
                "units": {
                    unit.removesuffix("_unit"): forecast.units.get(unit)
                    for unit in UNITS
                },
                "covers_the_whole_window": part.covered,
                "slots": [_summary(slot) for slot in part.slots],
            }

        return ToolResult(
            data={
                "window_start": dt_util.as_local(bounds.start).isoformat(),
                "window_end": dt_util.as_local(bounds.end).isoformat(),
                "entities": entities,
            }
        )


def _tool_window(args: dict[str, Any]) -> dict[str, Any] | str:
    """Return the window the tool was given, or what is wrong with it."""
    if WINDOW_IN_THE_NEXT in args and WINDOW_PERIOD in args:
        return "Give one window: either 'in_the_next' or 'period', not both."

    if WINDOW_PERIOD in args:
        return {WINDOW_PERIOD: args[WINDOW_PERIOD]}
    if WINDOW_IN_THE_NEXT not in args:
        return {WINDOW_IN_THE_NEXT: DEFAULT_WINDOW}

    try:
        in_the_next = cv.positive_time_period(args[WINDOW_IN_THE_NEXT])
    except vol.Invalid:
        in_the_next = None
    if not in_the_next:
        return (
            "'in_the_next' is not a time to look ahead, like '06:00:00' or '48:00:00'."
        )
    return {WINDOW_IN_THE_NEXT: min(in_the_next, MAX_WINDOW)}


def _tool_entity_ids(hass: HomeAssistant, args: dict[str, Any]) -> list[str] | str:
    """Return the weather entities to read, or why there is none."""
    if not (given := args.get("entity_ids")):
        if entity_ids := sorted(hass.states.async_entity_ids(DOMAIN)):
            return entity_ids
        return "There is no weather entity in this home."

    try:
        entity_ids = [entity_id_argument(item) for item in given]
    except probatio.Invalid as err:
        return str(err)

    if not_weather := [
        entity_id for entity_id in entity_ids if not is_weather(entity_id)
    ]:
        return (
            f"{', '.join(not_weather)} is not a weather entity. Find those "
            "with spook__search."
        )
    return sorted(set(entity_ids))


async def _async_forecast(hass: HomeAssistant, entity_id: str) -> Forecast | str:
    """Ask a weather entity for its forecast, or say why there is none."""
    weather = weather_entity(hass, entity_id)
    state = hass.states.get(entity_id)
    if weather is None or state is None:
        return f"There is no weather entity {entity_id}."

    if (forecast_type := forecast_type_of(weather.supported_features)) is None:
        return f"{entity_id} has no forecast."

    try:
        forecast = await async_fetch_forecast(weather, forecast_type)
    # A weather platform can fail in any way; the agent hears so, and the
    # other weather entities still answer.
    except Exception as err:  # pylint: disable=broad-exception-caught  # noqa: BLE001
        return f"{entity_id} could not give its forecast: {err}"

    if forecast is None:
        return f"{entity_id} has no forecast right now."

    # Read again now: the units could have changed while it was asked, and
    # the forecast is in the units of the moment it came back.
    if (state := hass.states.get(entity_id)) is None:
        return f"There is no weather entity {entity_id}."
    return Forecast(
        entity_id,
        forecast_type,
        forecast_slots(forecast, forecast_type),
        units_of(state.attributes),
    )


def _summary(slot: Slot) -> dict[str, Any]:
    """Return what one slot says, with its start and end."""
    summary: dict[str, Any] = {
        "start": dt_util.as_local(slot.start).isoformat(),
        "end": dt_util.as_local(slot.end).isoformat(),
    }
    summary.update(
        (key, slot.values[key]) for key in SUMMARY if slot.values.get(key) is not None
    )
    return summary
