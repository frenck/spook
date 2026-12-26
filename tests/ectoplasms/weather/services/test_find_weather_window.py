"""Tests for the spook.find_weather_window action.

On real weather entities, see `weather_helpers.py`. The action asks each
weather entity for its forecast directly.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.core import Context
from homeassistant.exceptions import ServiceValidationError, Unauthorized
from homeassistant.helpers import area_registry as ar, entity_registry as er
from homeassistant.util import dt as dt_util

from custom_components.spook.const import DOMAIN
from custom_components.spook.ectoplasms.weather.services.find_weather_window import (
    SpookService,
)
import pytest

from ..weather_helpers import (
    CABIN,
    DRY,
    HOME,
    RAIN,
    Weather,
    async_set_up_weather,
    hourly,
    units_change_while_asked,
)

# Importing Spook puts it in `sys.modules`, which is what lets Home Assistant's
# loader resolve the integration.
import custom_components.spook  # noqa: F401  # pylint: disable=unused-import

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

pytestmark = [
    pytest.mark.freeze_time("2026-06-17 08:00:00+00:00"),
    pytest.mark.usefixtures("spook_translations"),
]

NEXT_6_HOURS = {"in_the_next": {"hours": 6}}
WARM = {**DRY, "native_temperature": 18, "native_wind_speed": 10}
COLD = {**DRY, "native_temperature": 6, "native_wind_speed": 10}
WINDY = {**DRY, "native_temperature": 18, "native_wind_speed": 45}


@pytest.fixture
async def weather(hass: HomeAssistant) -> dict[str, Weather]:
    """Set up the weather at home and at the cabin, in Amsterdam, and the action."""
    await hass.config.async_set_time_zone("Europe/Amsterdam")
    start = dt_util.utcnow()
    home = Weather(
        "Home",
        forecasts={"hourly": hourly(start, RAIN, COLD, WARM, WARM, WARM, RAIN)},
    )
    cabin = Weather("Cabin", forecasts={"hourly": hourly(start, *[RAIN] * 6)})
    await async_set_up_weather(hass, home, cabin)
    SpookService(hass).async_register()
    return {HOME: home, CABIN: cabin}


async def _find(
    hass: HomeAssistant, context: Context | None = None, **data: Any
) -> dict[str, Any]:
    """Call the action and hand back its response."""
    data.setdefault("entity_id", HOME)
    data.setdefault("window", NEXT_6_HOURS)
    data.setdefault("dry_for", {"hours": 2})
    return await hass.services.async_call(  # type: ignore[return-value]
        DOMAIN,
        "find_weather_window",
        data,
        blocking=True,
        return_response=True,
        context=context,
    )


@pytest.mark.usefixtures("weather")
async def test_the_first_dry_stretch(hass: HomeAssistant) -> None:
    """Test the stretch starts after the rain, and runs on until the rain is back."""
    response = await _find(hass)

    assert response == {
        "window_start": "2026-06-17T10:00:00+02:00",
        "window_end": "2026-06-17T16:00:00+02:00",
        "entities": {
            HOME: {
                "forecast_type": "hourly",
                "start": "2026-06-17T11:00:00+02:00",
                "end": "2026-06-17T15:00:00+02:00",
            }
        },
    }


@pytest.mark.usefixtures("weather")
async def test_warm_enough(hass: HomeAssistant) -> None:
    """Test the whole stretch has to meet the temperature."""
    response = await _find(
        hass,
        temperature={
            "type": "above",
            "value": {"number": 50, "unit_of_measurement": "°F"},
        },
    )

    assert response["entities"][HOME]["start"] == "2026-06-17T12:00:00+02:00"


async def test_units_that_change_while_asked(
    hass: HomeAssistant, weather: dict[str, Weather]
) -> None:
    """Test the forecast is read in the units it came back in."""
    units_change_while_asked(hass, weather[HOME], "°F")

    # 18 °C comes back as 64.4 °F; read as °C, it would be warm enough.
    response = await _find(
        hass,
        temperature={
            "type": "above",
            "value": {"number": 20, "unit_of_measurement": "°C"},
        },
    )

    assert response["entities"][HOME]["start"] is None


async def test_too_windy(hass: HomeAssistant, weather: dict[str, Weather]) -> None:
    """Test wind above the threshold breaks the stretch."""
    weather[HOME].forecasts["hourly"] = hourly(
        dt_util.utcnow(), WARM, WINDY, WARM, WINDY, WARM, WARM
    )

    response = await _find(
        hass,
        wind={
            "type": "below",
            "value": {"number": 5, "unit_of_measurement": "Beaufort"},
        },
    )

    assert response["entities"][HOME]["start"] == "2026-06-17T14:00:00+02:00"


@pytest.mark.usefixtures("weather")
async def test_none(hass: HomeAssistant) -> None:
    """Test no stretch says so, with the reason."""
    response = await _find(hass, entity_id=CABIN)

    assert response["entities"][CABIN] == {
        "forecast_type": "hourly",
        "start": None,
        "end": None,
        "reason": (
            "No stretch in the window stays dry for long enough, within the "
            "temperature and wind given"
        ),
    }


async def test_not_known_next_to_the_others(
    hass: HomeAssistant, weather: dict[str, Weather]
) -> None:
    """Test one weather entity that cannot tell leaves the other answering."""
    weather[CABIN].fails = True

    response = await _find(hass, entity_id=[HOME, CABIN])

    assert response["entities"][HOME]["start"]
    assert response["entities"][CABIN] == {
        "error": "The forecast is not known: the weather entity has not given one"
    }


@pytest.mark.usefixtures("weather")
async def test_past_the_forecast(hass: HomeAssistant) -> None:
    """Test a dry forecast that ends before the window does is not known."""
    response = await _find(hass, window={"period": "tomorrow"})

    assert response["entities"][HOME]["error"] == (
        "The forecast is not known: the window reaches past what the forecast covers"
    )


async def test_no_forecast_at_all(hass: HomeAssistant) -> None:
    """Test a weather entity without a forecast says so."""
    await async_set_up_weather(hass, Weather("Home", features=0))
    SpookService(hass).async_register()

    response = await _find(hass)

    assert response["entities"][HOME]["error"] == (
        "The forecast is not known: this weather entity has no forecast"
    )


@pytest.mark.usefixtures("weather")
async def test_not_a_weather_entity(hass: HomeAssistant) -> None:
    """Test a sensor named outright is refused."""
    with pytest.raises(ServiceValidationError) as caught:
        await _find(hass, entity_id=["sensor.outside"])

    assert caught.value.translation_key == "forecast_not_a_weather_entity"


@pytest.mark.usefixtures("weather")
async def test_every_weather_entity(hass: HomeAssistant) -> None:
    """Test all asks every weather entity."""
    response = await _find(hass, entity_id="all")

    assert set(response["entities"]) == {HOME, CABIN}


@pytest.mark.usefixtures("weather")
async def test_every_weather_entity_but_the_excluded(hass: HomeAssistant) -> None:
    """Test all leaves out what the target excludes."""
    response = await _find(hass, entity_id="all", exclude={"entity_id": [CABIN]})

    assert set(response["entities"]) == {HOME}


@pytest.mark.usefixtures("weather")
async def test_only_who_may_read_it(
    hass: HomeAssistant, hass_read_only_user: MockUser
) -> None:
    """Test a user who may not read the weather entity is refused."""
    hass_read_only_user.mock_policy({"entities": {"entity_ids": {CABIN: True}}})
    context = Context(user_id=hass_read_only_user.id)

    with pytest.raises(Unauthorized):
        await _find(hass, context)

    hass_read_only_user.mock_policy({"entities": {"entity_ids": {HOME: True}}})
    assert (await _find(hass, context))["entities"][HOME]["start"]


@pytest.mark.usefixtures("weather")
async def test_a_threshold_entity_only_who_may_read_it(
    hass: HomeAssistant, hass_read_only_user: MockUser
) -> None:
    """Test a threshold entity the caller may not read refuses the call."""
    hass.states.async_set("sensor.coldest_allowed", "10", {"unit_of_measurement": "°C"})
    hass_read_only_user.mock_policy({"entities": {"entity_ids": {HOME: True}}})
    context = Context(user_id=hass_read_only_user.id)
    temperature = {"type": "above", "value": {"entity": "sensor.coldest_allowed"}}

    with pytest.raises(Unauthorized):
        await _find(hass, context, temperature=temperature)

    hass_read_only_user.mock_policy(
        {"entities": {"entity_ids": {HOME: True, "sensor.coldest_allowed": True}}}
    )
    assert (await _find(hass, context, temperature=temperature))["entities"][HOME]


@pytest.mark.usefixtures("weather")
async def test_an_area_leaves_out_what_may_not_be_read(
    hass: HomeAssistant, hass_read_only_user: MockUser
) -> None:
    """Test an area brings along only the weather entities the caller may read."""
    garden = ar.async_get(hass).async_create("Garden")
    for entity_id in (HOME, CABIN):
        er.async_get(hass).async_update_entity(entity_id, area_id=garden.id)
    hass_read_only_user.mock_policy({"entities": {"entity_ids": {HOME: True}}})

    response = await _find(
        hass,
        Context(user_id=hass_read_only_user.id),
        entity_id=[],
        area_id=garden.id,
    )

    assert set(response["entities"]) == {HOME}


@pytest.mark.usefixtures("weather")
@pytest.mark.parametrize(
    "unfilled",
    [
        {},
        {"type": "below"},
        {"type": "below", "value": {"unit_of_measurement": "km/h"}},
    ],
)
async def test_a_threshold_without_a_number_is_left_out(
    hass: HomeAssistant, unfilled: dict[str, Any]
) -> None:
    """Test a wind with only a unit picked, the way the Actions tool sends it."""
    response = await _find(hass, wind=unfilled)

    assert response["entities"][HOME]["start"] == "2026-06-17T11:00:00+02:00"
