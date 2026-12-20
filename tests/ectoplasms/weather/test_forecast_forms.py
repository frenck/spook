"""Tests for the forms of Weather expected, and its conditions.

The conditions are set up the way an automation does it, on a real weather
entity, and asked. Pinned besides the answers: the window as the editor
writes it and by hand, only weather entities in the target, any and all in
three values, and that a condition that cannot know raises instead of
saying no.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

import voluptuous as vol

from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import (
    area_registry as ar,
    condition as condition_helper,
    entity_registry as er,
)
from homeassistant.util import dt as dt_util

from custom_components.spook.condition import async_get_conditions
from custom_components.spook.const import DOMAIN
from custom_components.spook.ectoplasms.weather.forecast_cache import DATA_FORECASTS
from custom_components.spook.ectoplasms.weather.forecast_forms import (
    ForecastConditionError,
    window,
)
from custom_components.spook.trigger import async_get_triggers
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
# loader resolve the integration when it goes looking for the condition platform.
import custom_components.spook  # noqa: F401  # pylint: disable=unused-import

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.condition import ConditionChecker

pytestmark = [
    pytest.mark.freeze_time("2026-06-17 08:00:00+00:00"),
    pytest.mark.usefixtures("spook_translations"),
]

MEMBERS = (
    "rain_expected",
    "snow_expected",
    "thunder_expected",
    "temperature_expected",
    "wind_expected",
    "uv_expected",
    "dry_expected",
    "weather_expected",
)
NEXT_3_HOURS = {"in_the_next": {"hours": 3}}


@pytest.fixture
async def weather(hass: HomeAssistant) -> dict[str, Weather]:
    """Set up rain in two hours at home, and dry weather at the cabin."""
    await hass.config.async_set_time_zone("Europe/Amsterdam")
    start = dt_util.utcnow()
    home = Weather("Home", forecasts={"hourly": hourly(start, DRY, DRY, RAIN, DRY)})
    cabin = Weather("Cabin", forecasts={"hourly": hourly(start, DRY, DRY, DRY, DRY)})
    await async_set_up_weather(hass, home, cabin)
    return {HOME: home, CABIN: cabin}


async def _condition(
    hass: HomeAssistant,
    member: str = "rain_expected",
    *,
    target: dict[str, Any] | None = None,
    **options: Any,
) -> ConditionChecker:
    """Validate and set up the condition, the way an automation does."""
    options.setdefault("window", NEXT_3_HOURS)
    config = await condition_helper.async_validate_condition_config(
        hass,
        {
            "condition": f"{DOMAIN}.{member}",
            "target": target or {"entity_id": HOME},
            "options": options,
        },
    )
    return await condition_helper.async_from_config(hass, config)


async def test_every_member_is_discovered(hass: HomeAssistant) -> None:
    """Test all eight turn up as a condition and as a trigger."""
    conditions = await async_get_conditions(hass)
    triggers = await async_get_triggers(hass)

    for member in MEMBERS:
        assert member in conditions
        assert member in triggers


class TestWindow:
    """The window, as the editor writes it and by hand."""

    def test_the_editor_shape(self) -> None:
        """Test only the choice that is on counts."""
        assert window(
            {
                "active_choice": "period",
                "in_the_next": {"hours": 3},
                "period": "tonight",
            }
        ) == {"period": "tonight"}

    def test_by_hand(self) -> None:
        """Test the plain shapes people write."""
        assert window("tomorrow") == {"period": "tomorrow"}
        assert window({"hours": 3})["in_the_next"].total_seconds() == 3 * 3600

    @pytest.mark.parametrize(
        ("value", "key"),
        [
            (None, "forecast_window_missing"),
            ({"active_choice": "later"}, "forecast_window_missing"),
            ({"in_the_next": {"hours": 0}}, "forecast_window_in_the_next_empty"),
            ({"in_the_next": {"hours": -1}}, "forecast_window_in_the_next_empty"),
            ({"in_the_next": "soon"}, "forecast_window_in_the_next_empty"),
            ({"period": "yesterday"}, "forecast_window_period_empty"),
            (
                {"period": "today", "in_the_next": {"hours": 1}},
                "forecast_window_missing",
            ),
        ],
    )
    def test_refused(self, value: Any, key: str) -> None:
        """Test what is no window, in the words of the form."""
        with pytest.raises(HomeAssistantError) as err:
            window(value)

        assert err.value.translation_key == key


class TestTarget:
    """Only weather entities have a forecast."""

    async def test_a_named_non_weather_entity(self, hass: HomeAssistant) -> None:
        """Test naming a sensor outright is refused."""
        with pytest.raises(vol.Invalid, match=r"sensor\.outside is not one"):
            await _condition(hass, target={"entity_id": ["sensor.outside", HOME]})

    async def test_an_area_brings_only_weather(
        self, hass: HomeAssistant, weather: dict[str, Weather]
    ) -> None:
        """Test a sensor in the same area is left out, not made not known."""
        garden = ar.async_get(hass).async_create("Garden")
        entities = er.async_get(hass)
        sensor = entities.async_get_or_create("sensor", "test", "garden")
        hass.states.async_set(sensor.entity_id, "12")
        for entity_id in (HOME, sensor.entity_id):
            entities.async_update_entity(entity_id, area_id=garden.id)
        _ = weather

        checker = await _condition(hass, target={"area_id": garden.id})

        assert checker.async_check() is True


class TestConditions:
    """The members, on a real weather entity."""

    async def test_rain(self, hass: HomeAssistant, weather: dict[str, Weather]) -> None:
        """Test rain in two hours is in the next three, not in the next two."""
        _ = weather
        assert (await _condition(hass)).async_check() is True
        two_hours = await _condition(hass, window={"in_the_next": {"hours": 2}})
        assert two_hours.async_check() is False

    async def test_the_first_forecast_is_waited_for(
        self, hass: HomeAssistant, weather: dict[str, Weather]
    ) -> None:
        """Test the setup waits for the forecast, so the first check knows."""
        checker = await _condition(hass)

        assert checker.async_check() is True
        assert weather[HOME].asked == {"hourly": 1}

    async def test_a_new_forecast(
        self, hass: HomeAssistant, weather: dict[str, Weather]
    ) -> None:
        """Test the check follows what the weather entity pushes."""
        checker = await _condition(hass)
        weather[HOME].forecasts["hourly"] = hourly(dt_util.utcnow(), DRY, DRY, DRY)
        await weather[HOME].async_push()

        assert checker.async_check() is False

    async def test_dry(self, hass: HomeAssistant, weather: dict[str, Weather]) -> None:
        """Test two dry hours before the rain."""
        _ = weather
        checker = await _condition(hass, "dry_expected", dry_for={"hours": 2})

        assert checker.async_check() is True

    async def test_temperature_from_an_entity(
        self, hass: HomeAssistant, weather: dict[str, Weather]
    ) -> None:
        """Test a threshold read from an entity, in its own unit, when checked."""
        weather[HOME].forecasts["hourly"] = hourly(
            dt_util.utcnow(),
            {"native_temperature": 3},
            {"native_temperature": -1},
            {"native_temperature": 2},
        )
        hass.states.async_set("sensor.frost", "32", {"unit_of_measurement": "°F"})
        checker = await _condition(
            hass,
            "temperature_expected",
            threshold={"type": "below", "value": {"entity": "sensor.frost"}},
        )
        assert checker.async_check() is True

        hass.states.async_set("sensor.frost", "28", {"unit_of_measurement": "°F"})
        assert checker.async_check() is False

    async def test_a_threshold_without_a_number(
        self, hass: HomeAssistant, weather: dict[str, Weather]
    ) -> None:
        """Test a threshold entity without a number raises, translated."""
        _ = weather
        hass.states.async_set("sensor.frost", "unavailable")
        checker = await _condition(
            hass,
            "temperature_expected",
            threshold={"type": "below", "value": {"entity": "sensor.frost"}},
        )

        with pytest.raises(ForecastConditionError) as err:
            checker.async_check()

        assert err.value.translation_key == "forecast_threshold_not_a_number"
        assert "sensor.frost has no number" in str(err.value)

    async def test_not_known_is_no_no(
        self, hass: HomeAssistant, weather: dict[str, Weather]
    ) -> None:
        """Test a window past the forecast raises, naming the entity and the reason."""
        _ = weather
        checker = await _condition(hass, window={"in_the_next": {"hours": 12}})

        # Rain in two hours settles it, past the forecast or not.
        assert checker.async_check() is True

        weather[HOME].forecasts["hourly"] = hourly(dt_util.utcnow(), DRY, DRY)
        await weather[HOME].async_push()
        with pytest.raises(ForecastConditionError) as err:
            checker.async_check()

        assert err.value.translation_key == "forecast_past_the_forecast"
        assert str(err.value).startswith(f"In 'spook.rain_expected' condition: {HOME}:")
        assert "reaches past what the forecast covers" in str(err.value)

    async def test_a_daily_forecast_and_an_hour(self, hass: HomeAssistant) -> None:
        """Test a daily forecast cannot answer the next hour."""
        await async_set_up_weather(
            hass,
            Weather(
                "Home",
                features=1,
                forecasts={"daily": hourly(dt_util.utcnow(), RAIN)},
            ),
        )
        checker = await _condition(hass, window={"in_the_next": {"hours": 1}})

        with pytest.raises(ForecastConditionError) as err:
            checker.async_check()

        assert err.value.translation_key == "forecast_too_coarse_daily"

    async def test_let_go_on_unload(
        self, hass: HomeAssistant, weather: dict[str, Weather]
    ) -> None:
        """Test the forecast is let go with the condition."""
        _ = weather
        checker = await _condition(hass)
        assert HOME in hass.data[DATA_FORECASTS]

        checker.async_unload()  # type: ignore[attr-defined]

        assert DATA_FORECASTS not in hass.data


class TestAnyAndAll:
    """Several weather entities, in three values."""

    async def test_any(self, hass: HomeAssistant, weather: dict[str, Weather]) -> None:
        """Test one expecting rain is enough for any, not for all."""
        _ = weather
        target = {"entity_id": [HOME, CABIN]}

        assert (await _condition(hass, target=target)).async_check() is True
        assert (
            await _condition(hass, target=target, behavior="all")
        ).async_check() is False

    async def test_one_not_known(
        self, hass: HomeAssistant, weather: dict[str, Weather]
    ) -> None:
        """Test one not known only raises when the others leave it open."""
        weather[CABIN].forecasts["hourly"] = None
        await weather[CABIN].async_push()
        target = {"entity_id": [HOME, CABIN]}

        # Home expecting rain settles any; for all, the cabin leaves it open.
        assert (await _condition(hass, target=target)).async_check() is True
        checker = await _condition(hass, target=target, behavior="all")
        with pytest.raises(ForecastConditionError, match=CABIN):
            checker.async_check()

    async def test_nothing_to_ask(self, hass: HomeAssistant) -> None:
        """Test an area without weather entities is no yes."""
        empty = ar.async_get(hass).async_create("Attic")
        checker = await _condition(hass, target={"area_id": empty.id}, behavior="all")

        assert checker.async_check() is False
