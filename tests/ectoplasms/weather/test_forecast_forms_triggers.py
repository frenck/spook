"""Tests for the Weather expected triggers.

An automation on a real weather entity, see `weather_helpers.py`. Pinned:
the first answer is where it starts from, a trigger fires once on the edge
from a known no to a known yes, gets ready again only after a known no, not
known never fires nor gets it ready, and time alone moving the window over
a slot boundary is seen without a new forecast.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import async_fire_time_changed

from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util

from custom_components.spook.ectoplasms.weather.forecast_cache import DATA_FORECASTS
import pytest

from .weather_helpers import (
    CABIN,
    DRY,
    HOME,
    RAIN,
    Weather,
    async_set_up_weather,
    hourly,
)

# Importing Spook puts it in `sys.modules`, which is what lets Home Assistant's
# loader resolve the integration when it goes looking for the trigger platform.
import custom_components.spook  # noqa: F401  # pylint: disable=unused-import

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory

    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.freeze_time("2026-06-17 08:00:00+00:00")

NEXT_3_HOURS = {"in_the_next": {"hours": 3}}


@pytest.fixture
async def weather(hass: HomeAssistant) -> dict[str, Weather]:
    """Set up dry weather at home and at the cabin, in Amsterdam."""
    await hass.config.async_set_time_zone("Europe/Amsterdam")
    start = dt_util.utcnow()
    home = Weather("Home", forecasts={"hourly": hourly(start, DRY, DRY, DRY, DRY)})
    cabin = Weather("Cabin", forecasts={"hourly": hourly(start, DRY, DRY, DRY, DRY)})
    await async_set_up_weather(hass, home, cabin)
    return {HOME: home, CABIN: cabin}


async def _automation(
    hass: HomeAssistant,
    member: str = "rain_expected",
    *,
    target: dict[str, Any] | None = None,
    **options: Any,
) -> list[dict[str, Any]]:
    """Set up an automation on the trigger and record every run."""
    ran: list[dict[str, Any]] = []

    async def _mark(call: Any) -> None:
        ran.append(dict(call.data))

    hass.services.async_register("test", "mark", _mark)
    options.setdefault("window", NEXT_3_HOURS)

    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": [
                {
                    "alias": "weather",
                    "triggers": {
                        "trigger": f"spook.{member}",
                        "target": target or {"entity_id": HOME},
                        "options": options,
                    },
                    "actions": [
                        {
                            "action": "test.mark",
                            "data": {
                                "entity_id": "{{ trigger.entity_id }}",
                                "expected_at": "{{ trigger.expected_at.isoformat() }}",
                                "condition": "{{ trigger.condition }}",
                                "precipitation": "{{ trigger.precipitation }}",
                                "unit": "{{ trigger.units.precipitation }}",
                                "forecast_type": "{{ trigger.forecast_type }}",
                                "description": "{{ trigger.description }}",
                            },
                        }
                    ],
                }
            ]
        },
    )
    await hass.async_block_till_done()
    return ran


async def _forecast(
    hass: HomeAssistant, weather: Weather, *slots: dict[str, Any]
) -> None:
    """Push a new hourly forecast from now on."""
    weather.forecasts["hourly"] = hourly(dt_util.utcnow(), *slots)
    await weather.async_push()
    await hass.async_block_till_done()


async def _turn_off(hass: HomeAssistant) -> None:
    """Turn the automation off, which detaches its trigger."""
    await hass.services.async_call(
        "automation", "turn_off", {"entity_id": "automation.weather"}, blocking=True
    )
    await hass.async_block_till_done()


async def test_the_first_answer_does_not_fire(
    hass: HomeAssistant, weather: dict[str, Weather]
) -> None:
    """Test rain already expected when it attaches is where it starts from."""
    await _forecast(hass, weather[HOME], DRY, RAIN)

    ran = await _automation(hass)

    assert ran == []
    await _turn_off(hass)


async def test_fires_once_on_the_edge(
    hass: HomeAssistant, weather: dict[str, Weather]
) -> None:
    """Test rain becoming expected fires once, with the slot that has it."""
    ran = await _automation(hass)

    await _forecast(hass, weather[HOME], DRY, RAIN)
    # Revised, still rain: no new edge.
    await _forecast(hass, weather[HOME], DRY, {**RAIN, "native_precipitation": 3})

    assert ran == [
        {
            "entity_id": HOME,
            "expected_at": "2026-06-17T11:00:00+02:00",
            "condition": "rainy",
            "precipitation": 1.2,
            "unit": "mm",
            "forecast_type": "hourly",
            "description": f"rain expected by the forecast of {HOME}",
        }
    ]
    await _turn_off(hass)


async def test_ready_again_after_a_no(
    hass: HomeAssistant, weather: dict[str, Weather]
) -> None:
    """Test a forecast without rain gets it ready to fire again."""
    ran = await _automation(hass)

    await _forecast(hass, weather[HOME], RAIN)
    await _forecast(hass, weather[HOME], DRY, DRY, DRY, DRY)
    await _forecast(hass, weather[HOME], DRY, DRY, RAIN)

    assert len(ran) == 2  # noqa: PLR2004
    await _turn_off(hass)


async def test_not_known_does_not_get_it_ready(
    hass: HomeAssistant, weather: dict[str, Weather]
) -> None:
    """Test no forecast in between is not a no: it does not fire again."""
    ran = await _automation(hass)
    await _forecast(hass, weather[HOME], RAIN)
    assert len(ran) == 1

    weather[HOME].forecasts["hourly"] = None
    await weather[HOME].async_push()
    await _forecast(hass, weather[HOME], RAIN, RAIN)

    assert len(ran) == 1
    await _turn_off(hass)


async def test_not_known_keeps_a_no(
    hass: HomeAssistant, weather: dict[str, Weather]
) -> None:
    """Test a no before not known still counts: rain after it fires."""
    ran = await _automation(hass)

    weather[HOME].forecasts["hourly"] = None
    await weather[HOME].async_push()
    await _forecast(hass, weather[HOME], RAIN)

    assert len(ran) == 1
    await _turn_off(hass)


async def test_never_fires_on_not_known(
    hass: HomeAssistant, weather: dict[str, Weather]
) -> None:
    """Test a forecast that ends too soon never fires, whatever comes after."""
    ran = await _automation(hass, window={"in_the_next": {"hours": 12}})

    await _forecast(hass, weather[HOME], DRY)
    await _forecast(hass, weather[HOME], DRY, DRY)

    assert ran == []
    await _turn_off(hass)


async def test_time_moves_rain_into_the_window(
    hass: HomeAssistant, weather: dict[str, Weather], freezer: FrozenDateTimeFactory
) -> None:
    """Test rain entering the window by time alone fires, without a new forecast."""
    await _forecast(hass, weather[HOME], DRY, DRY, DRY, RAIN, DRY)
    ran = await _automation(hass, window={"in_the_next": {"hours": 2}})
    assert ran == []

    # Rain starts in three hours: a moment after one hour, it is in the next two.
    freezer.tick(timedelta(hours=1, seconds=1))
    async_fire_time_changed(hass)
    await hass.async_block_till_done()

    assert len(ran) == 1
    assert ran[0]["expected_at"] == "2026-06-17T13:00:00+02:00"
    await _turn_off(hass)


async def test_first(hass: HomeAssistant, weather: dict[str, Weather]) -> None:
    """Test first fires for the first to expect rain, not for the next."""
    target = {"entity_id": [HOME, CABIN]}
    first = await _automation(hass, target=target, behavior="first")

    await _forecast(hass, weather[HOME], DRY, RAIN)
    await _forecast(hass, weather[CABIN], RAIN)

    assert [run["entity_id"] for run in first] == [HOME]
    await _turn_off(hass)


async def test_all(hass: HomeAssistant, weather: dict[str, Weather]) -> None:
    """Test all fires once every weather entity expects rain."""
    ran = await _automation(hass, target={"entity_id": [HOME, CABIN]}, behavior="all")

    await _forecast(hass, weather[HOME], DRY, RAIN)
    assert ran == []

    await _forecast(hass, weather[CABIN], RAIN)
    # The one expecting it soonest speaks for them.
    assert [run["entity_id"] for run in ran] == [CABIN]
    await _turn_off(hass)


async def test_each(hass: HomeAssistant, weather: dict[str, Weather]) -> None:
    """Test each fires for every weather entity on its own."""
    ran = await _automation(hass, target={"entity_id": [HOME, CABIN]})

    await _forecast(hass, weather[HOME], RAIN)
    await _forecast(hass, weather[CABIN], RAIN)

    assert [run["entity_id"] for run in ran] == [HOME, CABIN]
    await _turn_off(hass)


async def test_a_threshold_entity_moves(
    hass: HomeAssistant, weather: dict[str, Weather]
) -> None:
    """Test a threshold read from an entity is looked at again when it changes."""
    await _forecast(hass, weather[HOME], {"native_temperature": 4})
    hass.states.async_set("input_number.frost", "2")
    ran = await _automation(
        hass,
        "temperature_expected",
        window={"in_the_next": {"hours": 1}},
        threshold={"type": "below", "value": {"entity": "input_number.frost"}},
    )
    assert ran == []

    hass.states.async_set("input_number.frost", "5")
    await hass.async_block_till_done()

    assert len(ran) == 1
    await _turn_off(hass)


async def test_lets_go_when_detached(
    hass: HomeAssistant, weather: dict[str, Weather]
) -> None:
    """Test the forecast is let go, and no timer is left, once detached."""
    _ = weather
    await _automation(hass, window={"period": "today"})
    assert HOME in hass.data[DATA_FORECASTS]

    await _turn_off(hass)

    assert DATA_FORECASTS not in hass.data
