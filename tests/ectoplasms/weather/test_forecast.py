"""Tests for what the forecast says about a window.

The rules without Home Assistant around them: the window in local time, the
slots it covers, each question of the family and every reason it can have
to not know. Amsterdam time, with a summer and a winter clock change.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any
from zoneinfo import ZoneInfo

from homeassistant.components.weather import WeatherEntityFeature
from homeassistant.util import dt as dt_util
from homeassistant.util.unit_conversion import SpeedConverter, TemperatureConverter

from custom_components.spook.ectoplasms.weather.forecast import (
    Bound,
    ConditionQuestion,
    DryQuestion,
    Forecast,
    ForecastNotKnownError,
    Meets,
    RainQuestion,
    SNOWY_CONDITIONS,
    THUNDER_CONDITIONS,
    TemperatureQuestion,
    ThresholdQuestion,
    WeatherWindowQuestion,
    WindQuestion,
    ask,
    check_resolvable,
    forecast_slots,
    forecast_type_of,
    is_wet,
    next_change,
    slots_in_window,
    threshold_bounds,
    window_bounds,
    window_edges,
)
import pytest

if TYPE_CHECKING:
    from collections.abc import Iterator

    from homeassistant.core import HomeAssistant

AMSTERDAM = ZoneInfo("Europe/Amsterdam")
# Wednesday 17 June 2026, 10:00 in Amsterdam.
NOW = datetime(2026, 6, 17, 10, 0, tzinfo=AMSTERDAM)
HOUR = timedelta(hours=1)
METRIC = {
    "temperature_unit": "°C",
    "wind_speed_unit": "km/h",
    "precipitation_unit": "mm",
    "pressure_unit": "hPa",
}


@pytest.fixture(autouse=True)
def in_amsterdam() -> Iterator[None]:
    """Live in Amsterdam for the length of a test."""
    before = dt_util.get_default_time_zone()
    dt_util.set_default_time_zone(AMSTERDAM)
    yield
    dt_util.set_default_time_zone(before)


def _local(*args: int) -> datetime:
    """Return a moment in Amsterdam."""
    return datetime(*args, tzinfo=AMSTERDAM)  # type: ignore[misc]


def _forecast(
    *slots: dict[str, Any],
    start: datetime = NOW,
    forecast_type: str = "hourly",
    step: timedelta = HOUR,
    units: dict[str, str] | None = None,
) -> Forecast:
    """Return a forecast from a moment on, one slot per step."""
    entries = [
        {"datetime": (start + step * index).isoformat(), **values}
        for index, values in enumerate(slots)
    ]
    return Forecast(
        "weather.home",
        forecast_type,
        forecast_slots(entries, forecast_type),
        units or METRIC,
    )


def _next(hours: float) -> dict[str, Any]:
    """Return the window In the next, this many hours."""
    return {"in_the_next": timedelta(hours=hours)}


def _above(number: float, unit: str | None = None) -> Meets:
    return Meets("above", Bound(number, unit), None, None)


def _below(number: float, unit: str | None = None) -> Meets:
    return Meets("below", None, Bound(number, unit), None)


def _reason(err: pytest.ExceptionInfo[ForecastNotKnownError]) -> str:
    return str(err.value.translation_key)


SUNNY = {"condition": "sunny", "precipitation": 0, "precipitation_probability": 0}
RAINY = {"condition": "rainy", "precipitation": 1.5, "precipitation_probability": 90}


class TestForecastType:  # pylint: disable=too-few-public-methods
    """Which forecast a weather entity answers with."""

    @pytest.mark.parametrize(
        ("features", "expected"),
        [
            (
                WeatherEntityFeature.FORECAST_DAILY
                | WeatherEntityFeature.FORECAST_HOURLY,
                "hourly",
            ),
            (
                WeatherEntityFeature.FORECAST_DAILY
                | WeatherEntityFeature.FORECAST_TWICE_DAILY,
                "twice_daily",
            ),
            (WeatherEntityFeature.FORECAST_DAILY, "daily"),
            (0, None),
            (None, None),
        ],
    )
    def test_the_finest_one(self, features: int | None, expected: str | None) -> None:
        """Test hourly goes first, then twice daily, then daily."""
        assert forecast_type_of(features) == expected


class TestSlots:
    """A slot covers its time until the next one starts."""

    @pytest.mark.parametrize(
        ("forecast_type", "span"),
        [
            ("hourly", timedelta(hours=1)),
            ("twice_daily", timedelta(hours=12)),
            ("daily", timedelta(days=1)),
        ],
    )
    def test_the_last_slot_lasts_its_span(
        self, forecast_type: str, span: timedelta
    ) -> None:
        """Test the last slot has no next one, and lasts as long as its type."""
        slots = _forecast(SUNNY, SUNNY, forecast_type=forecast_type, step=span).slots

        assert slots[0].end == slots[1].start
        assert slots[1].end - slots[1].start == span

    @pytest.mark.parametrize(
        ("day", "hours"),
        [((2026, 3, 29), 23), ((2026, 10, 25), 25)],
    )
    def test_a_day_the_clocks_change(
        self, day: tuple[int, int, int], hours: int
    ) -> None:
        """Test the last day of a forecast runs to midnight, when the clocks change too."""
        slots = _forecast(
            SUNNY, start=_local(*day), forecast_type="daily", step=timedelta(days=1)
        ).slots

        assert slots[0].end - slots[0].start == timedelta(hours=hours)

    def test_until_the_next_one(self) -> None:
        """Test a gap in the forecast is covered by the slot before it."""
        entries = [
            {"datetime": NOW.isoformat()},
            {"datetime": (NOW + 3 * HOUR).isoformat()},
        ]

        first, _ = forecast_slots(entries, "hourly")

        assert first.end - first.start == 3 * HOUR

    def test_in_order_once_and_only_with_a_time(self) -> None:
        """Test slots are sorted, a second one at the same time and one without are left out."""
        entries = [
            {"datetime": (NOW + HOUR).isoformat(), "temperature": 2},
            {"datetime": NOW.isoformat(), "temperature": 1},
            {"datetime": NOW, "temperature": 99},
            {"datetime": "not a time", "temperature": 3},
            {"temperature": 4},
        ]

        slots = forecast_slots(entries, "hourly")

        assert [slot.values["temperature"] for slot in slots] == [1, 2]

    def test_no_slots(self) -> None:
        """Test an empty forecast has no slots."""
        assert not forecast_slots([], "daily")


class TestWindow:
    """The window, in local time."""

    def test_in_the_next(self) -> None:
        """Test In the next is from now on."""
        window = window_bounds(_next(3), NOW)

        assert (window.start, window.end) == (NOW, NOW + 3 * HOUR)

    def test_today(self) -> None:
        """Test today is the rest of today."""
        window = window_bounds({"period": "today"}, NOW)

        assert (window.start, window.end) == (NOW, _local(2026, 6, 18))

    def test_tomorrow(self) -> None:
        """Test tomorrow is the whole of it."""
        window = window_bounds({"period": "tomorrow"}, NOW)

        assert (window.start, window.end) == (_local(2026, 6, 18), _local(2026, 6, 19))

    @pytest.mark.parametrize(
        ("now", "start", "end"),
        [
            # Before 09:00 it is the rest of the night.
            (_local(2026, 6, 17, 3), _local(2026, 6, 17, 3), _local(2026, 6, 17, 9)),
            # From 09:00 on, the coming night.
            (_local(2026, 6, 17, 9), _local(2026, 6, 17, 18), _local(2026, 6, 18, 9)),
            (_local(2026, 6, 17, 10), _local(2026, 6, 17, 18), _local(2026, 6, 18, 9)),
            # From 18:00 on, from now.
            (_local(2026, 6, 17, 18), _local(2026, 6, 17, 18), _local(2026, 6, 18, 9)),
            (_local(2026, 6, 17, 23), _local(2026, 6, 17, 23), _local(2026, 6, 18, 9)),
        ],
    )
    def test_tonight(self, now: datetime, start: datetime, end: datetime) -> None:
        """Test tonight before 09:00, before 18:00 and after it."""
        window = window_bounds({"period": "tonight"}, now)

        assert (window.start, window.end) == (start, end)

    @pytest.mark.parametrize(
        ("day", "hours"),
        [
            # The clocks go forward, and back.
            (_local(2026, 3, 28, 12), 23),
            (_local(2026, 10, 24, 12), 25),
        ],
    )
    def test_tomorrow_over_a_clock_change(self, day: datetime, hours: int) -> None:
        """Test a day with a clock change is as long as it is."""
        window = window_bounds({"period": "tomorrow"}, day)

        assert window.end - window.start == timedelta(hours=hours)

    def test_tonight_over_a_clock_change(self) -> None:
        """Test the night the clocks go back is an hour longer."""
        window = window_bounds({"period": "tonight"}, _local(2026, 10, 24, 12))

        assert window.end - window.start == timedelta(hours=16)

    def test_the_edges_of_tonight(self) -> None:
        """Test tonight moves at 18:00, 09:00 and midnight."""
        edges = window_edges({"period": "tonight"}, NOW)

        assert min(edges) == dt_util.as_utc(_local(2026, 6, 17, 18))
        assert dt_util.as_utc(_local(2026, 6, 18, 9)) in edges

    def test_in_the_next_has_no_edges(self) -> None:
        """Test In the next moves with the clock, not at an edge."""
        assert window_edges(_next(3), NOW) == []


class TestResolvable:
    """A window the slots of the forecast are too coarse for."""

    @pytest.mark.parametrize(
        ("forecast_type", "hours"),
        [("daily", 3), ("daily", 23), ("twice_daily", 6), ("hourly", 0.5)],
    )
    def test_too_coarse(self, forecast_type: str, hours: float) -> None:
        """Test In the next shorter than a slot is not known."""
        with pytest.raises(ForecastNotKnownError) as err:
            check_resolvable(forecast_type, _next(hours))

        assert _reason(err) == f"forecast_too_coarse_{forecast_type}"

    @pytest.mark.parametrize("period", ["today", "tonight", "tomorrow"])
    def test_a_period_always_is(self, period: str) -> None:
        """Test the daily slot of today is about today."""
        check_resolvable("daily", {"period": period})

    def test_through_ask(self) -> None:
        """Test asking with a window too short says so."""
        forecast = _forecast(RAINY, forecast_type="daily", step=timedelta(days=1))

        with pytest.raises(ForecastNotKnownError) as err:
            ask(RainQuestion(), forecast, _next(1), NOW)

        assert _reason(err) == "forecast_too_coarse_daily"


class TestCoverage:
    """The part of the window the forecast covers."""

    def test_a_slot_that_started_counts(self) -> None:
        """Test the slot of this hour overlaps a window from now on."""
        forecast = _forecast(SUNNY, RAINY, start=NOW - timedelta(minutes=30))

        part = slots_in_window(forecast, window_bounds(_next(1), NOW))

        assert len(part.slots) == 2  # noqa: PLR2004
        assert part.covered

    def test_past_the_forecast(self) -> None:
        """Test a window that reaches past the last slot is not covered."""
        part = slots_in_window(_forecast(SUNNY), window_bounds(_next(3), NOW))

        assert not part.covered

    def test_a_forecast_that_is_over(self) -> None:
        """Test a forecast of yesterday covers nothing of today."""
        forecast = _forecast(RAINY, start=NOW - timedelta(days=1))

        with pytest.raises(ForecastNotKnownError) as err:
            ask(RainQuestion(), forecast, _next(3), NOW)

        assert _reason(err) == "forecast_past_the_forecast"


class TestRain:
    """Rain expected: any precipitation, or a rainy weather."""

    @pytest.mark.parametrize(
        "slot",
        [
            {"condition": "cloudy", "precipitation": 0.2},
            {"condition": "pouring"},
            {"condition": "hail"},
            {"condition": "snowy"},
            {"condition": "snowy-rainy"},
            {"precipitation": 3},
        ],
    )
    def test_any_rain(self, slot: dict[str, Any]) -> None:
        """Test an amount or a rainy weather is rain, snow and hail included."""
        forecast = _forecast(SUNNY, slot, SUNNY)

        answer = ask(RainQuestion(), forecast, _next(3), NOW)

        assert answer.expected
        assert answer.at == NOW + HOUR

    def test_no_rain(self) -> None:
        """Test dry slots are no rain."""
        assert not ask(RainQuestion(), _forecast(SUNNY, SUNNY), _next(2), NOW).expected

    def test_an_amount(self) -> None:
        """Test only more than the amount counts."""
        forecast = _forecast({"precipitation": 0.5}, {"precipitation": 0.6})
        question = RainQuestion(amount=Bound(0.5, "mm"))

        assert ask(question, forecast, _next(2), NOW).at == NOW + HOUR

    def test_an_amount_in_inches(self) -> None:
        """Test the amount in millimeters is held against a forecast in inches."""
        forecast = _forecast(
            {"precipitation": 0.03}, units={**METRIC, "precipitation_unit": "in"}
        )

        assert ask(
            RainQuestion(amount=Bound(0.5, "mm")), forecast, _next(1), NOW
        ).expected
        assert not ask(
            RainQuestion(amount=Bound(1, "mm")), forecast, _next(1), NOW
        ).expected

    def test_both_in_one_slot(self) -> None:
        """Test the amount and the chance have to come together."""
        forecast = _forecast(
            {"precipitation": 2, "precipitation_probability": 30},
            {"precipitation": 0.1, "precipitation_probability": 90},
        )
        question = RainQuestion(amount=Bound(1, "mm"), chance=60)

        assert not ask(question, forecast, _next(2), NOW).expected

    def test_both_names_the_value_that_is_missing(self) -> None:
        """Test a slot that only lacks its chance names the chance."""
        forecast = _forecast(
            {"precipitation": 2},
            {"precipitation": 2, "precipitation_probability": 20},
        )
        question = RainQuestion(amount=Bound(1, "mm"), chance=60)

        with pytest.raises(ForecastNotKnownError) as err:
            ask(question, forecast, _next(2), NOW)

        assert err.value.translation_placeholders == {
            "field": "precipitation_probability"
        }

    def test_both_without_chances_and_no_amount(self) -> None:
        """Test an amount that rules out every slot is a no, without chances."""
        forecast = _forecast({"precipitation": 0}, {"precipitation": 0.5})
        question = RainQuestion(amount=Bound(1, "mm"), chance=60)

        assert ask(question, forecast, _next(2), NOW).expected is False

    def test_a_chance_without_chances(self) -> None:
        """Test a chance asked of a forecast that has none is not known."""
        forecast = _forecast({"precipitation": 2}, {"precipitation": 0})

        with pytest.raises(ForecastNotKnownError) as err:
            ask(RainQuestion(chance=50), forecast, _next(2), NOW)

        assert _reason(err) == "forecast_field_missing"
        assert err.value.translation_placeholders == {
            "field": "precipitation_probability"
        }

    def test_one_slot_without_a_chance(self) -> None:
        """Test a slot that cannot tell leaves a no open."""
        forecast = _forecast({"precipitation_probability": 10}, {"condition": "sunny"})

        with pytest.raises(ForecastNotKnownError):
            ask(RainQuestion(chance=50), forecast, _next(2), NOW)

    def test_rain_before_the_end_of_the_forecast(self) -> None:
        """Test rain in the part the forecast covers settles it."""
        forecast = _forecast(SUNNY, RAINY)

        assert ask(RainQuestion(), forecast, _next(6), NOW).expected

    def test_dry_until_the_end_of_the_forecast(self) -> None:
        """Test no rain until the forecast ends is not a no for after it."""
        with pytest.raises(ForecastNotKnownError) as err:
            ask(RainQuestion(), _forecast(SUNNY, SUNNY), _next(6), NOW)

        assert _reason(err) == "forecast_past_the_forecast"

    def test_nothing_to_tell_rain_by(self) -> None:
        """Test a forecast with only temperatures cannot tell rain."""
        with pytest.raises(ForecastNotKnownError) as err:
            ask(RainQuestion(), _forecast({"temperature": 3}), _next(1), NOW)

        assert err.value.translation_placeholders == {"field": "precipitation"}


class TestConditions:
    """Snow and thunder: by the weather the forecast gives each slot."""

    def test_snow(self) -> None:
        """Test snowy is snow, and cold rain is not."""
        question = ConditionQuestion(SNOWY_CONDITIONS)
        cold_rain = {"condition": "rainy", "temperature": 0.5, "precipitation": 2}

        assert not ask(question, _forecast(cold_rain), _next(1), NOW).expected
        assert ask(question, _forecast({"condition": "snowy"}), _next(1), NOW).expected

    def test_thunder(self) -> None:
        """Test lightning with or without rain is thunder."""
        question = ConditionQuestion(THUNDER_CONDITIONS)
        forecast = _forecast(RAINY, {"condition": "lightning-rainy"})

        assert ask(question, forecast, _next(2), NOW).at == NOW + HOUR

    def test_no_condition(self) -> None:
        """Test a forecast without the weather cannot tell."""
        with pytest.raises(ForecastNotKnownError):
            ask(
                ConditionQuestion(THUNDER_CONDITIONS),
                _forecast({"temperature": 3}),
                _next(1),
                NOW,
            )


def _temperature(
    kind: str, lower: float | None = None, upper: float | None = None, unit: str = "°C"
) -> TemperatureQuestion:
    return TemperatureQuestion(
        Meets(
            kind,
            None if lower is None else Bound(lower, unit),
            None if upper is None else Bound(upper, unit),
            TemperatureConverter,
        )
    )


DAY = timedelta(days=1)
TONIGHT = {"period": "tonight"}


class TestTemperature:
    """Temperature expected: heat today, frost tonight."""

    def test_above(self) -> None:
        """Test the highest temperature going above."""
        forecast = _forecast({"temperature": 24}, {"temperature": 26})

        assert ask(_temperature("above", 25), forecast, _next(2), NOW).expected
        assert not ask(_temperature("above", 26), forecast, _next(2), NOW).expected

    def test_below_hourly(self) -> None:
        """Test an hourly forecast goes by its temperature."""
        forecast = _forecast(
            {"temperature": 3}, {"temperature": -1}, start=_local(2026, 6, 17, 18)
        )

        answer = ask(_temperature("below", upper=0), forecast, TONIGHT, NOW)

        assert answer.at == dt_util.as_utc(_local(2026, 6, 17, 19))

    def test_below_daily_goes_by_the_low(self) -> None:
        """Test a daily forecast goes by its low."""
        forecast = _forecast(
            {"temperature": 12, "templow": -2},
            start=_local(2026, 6, 17),
            forecast_type="daily",
            step=DAY,
        )

        assert ask(
            _temperature("below", upper=0), forecast, {"period": "today"}, NOW
        ).expected

    def test_one_day_without_its_low(self) -> None:
        """Test a day without its low, among days with one, says the low is missing."""
        forecast = _forecast(
            {"temperature": 12, "templow": 5},
            {"temperature": 12},
            start=_local(2026, 6, 17),
            forecast_type="daily",
            step=DAY,
        )

        with pytest.raises(ForecastNotKnownError) as err:
            ask(_temperature("below", upper=0), forecast, _next(30), NOW)

        assert _reason(err) == "forecast_no_low"

    def test_below_daily_without_a_low(self) -> None:
        """Test a daily forecast without a low cannot say how cold it gets."""
        forecast = _forecast(
            {"temperature": 12},
            start=_local(2026, 6, 17),
            forecast_type="daily",
            step=DAY,
        )

        with pytest.raises(ForecastNotKnownError) as err:
            ask(_temperature("below", upper=0), forecast, {"period": "today"}, NOW)

        assert _reason(err) == "forecast_no_low"

    def test_twice_daily_night_low(self) -> None:
        """Test a twice daily forecast gives the night low as its temperature."""
        forecast = _forecast(
            {"temperature": 15, "is_daytime": True},
            {"temperature": -3, "is_daytime": False},
            start=_local(2026, 6, 17, 6),
            forecast_type="twice_daily",
            step=timedelta(hours=12),
        )

        answer = ask(_temperature("below", upper=0), forecast, TONIGHT, NOW)

        assert answer.at == dt_util.as_utc(_local(2026, 6, 17, 18))

    def test_between_the_whole_window(self) -> None:
        """Test between holds when every slot stays in it."""
        forecast = _forecast({"temperature": 18}, {"temperature": 22})

        assert ask(_temperature("between", 15, 25), forecast, _next(2), NOW).expected
        assert not ask(
            _temperature("between", 19, 25), forecast, _next(2), NOW
        ).expected

    def test_between_past_the_forecast(self) -> None:
        """Test the whole window cannot stay in it past the forecast."""
        with pytest.raises(ForecastNotKnownError):
            ask(
                _temperature("between", 15, 25),
                _forecast({"temperature": 18}),
                _next(3),
                NOW,
            )

    def test_between_a_daily_low(self) -> None:
        """Test the low of a daily slot counts for between too."""
        forecast = _forecast(
            {"temperature": 20, "templow": 8},
            start=_local(2026, 6, 18),
            forecast_type="daily",
            step=DAY,
        )

        assert not ask(
            _temperature("between", 10, 25), forecast, {"period": "tomorrow"}, NOW
        ).expected

    def test_outside(self) -> None:
        """Test outside holds when some moment goes outside."""
        forecast = _forecast({"temperature": 18}, {"temperature": 31})

        assert ask(_temperature("outside", 10, 30), forecast, _next(2), NOW).at == (
            NOW + HOUR
        )

    def test_fahrenheit_threshold_on_a_celsius_forecast(self) -> None:
        """Test below 32 °F is below 0 °C."""
        forecast = _forecast({"temperature": 0.5}, {"temperature": -0.5})

        answer = ask(
            _temperature("below", upper=32, unit="°F"), forecast, _next(2), NOW
        )

        assert answer.at == NOW + HOUR

    def test_celsius_threshold_on_a_fahrenheit_forecast(self) -> None:
        """Test a forecast in °F against a threshold in °C."""
        forecast = _forecast(
            {"temperature": 80}, units={**METRIC, "temperature_unit": "°F"}
        )

        assert ask(_temperature("above", 26), forecast, _next(1), NOW).expected
        assert not ask(_temperature("above", 27), forecast, _next(1), NOW).expected


def _wind(kind: str, number: float, unit: str = "km/h") -> WindQuestion:
    bound = Bound(number, unit)
    if kind == "above":
        return WindQuestion(Meets(kind, bound, None, SpeedConverter))
    return WindQuestion(Meets(kind, None, bound, SpeedConverter))


class TestWind:
    """Wind expected: the gusts, else the wind speed."""

    def test_gusts_first(self) -> None:
        """Test the gusts count when the forecast has them."""
        forecast = _forecast({"wind_speed": 20, "wind_gust_speed": 55})

        assert ask(_wind("above", 50), forecast, _next(1), NOW).expected

    def test_wind_speed_without_gusts(self) -> None:
        """Test the wind speed counts without gusts."""
        forecast = _forecast({"wind_speed": 20})

        assert not ask(_wind("above", 50), forecast, _next(1), NOW).expected

    @pytest.mark.parametrize(("speed", "expected"), [(49, False), (50, True)])
    def test_beaufort(self, speed: float, *, expected: bool) -> None:
        """Test above 6 Beaufort is from 7 on: 49 km/h is still a 6."""
        forecast = _forecast({"wind_speed": speed})

        assert ask(_wind("above", 6, "Beaufort"), forecast, _next(1), NOW).expected is (
            expected
        )

    def test_no_wind(self) -> None:
        """Test a forecast without wind cannot tell."""
        with pytest.raises(ForecastNotKnownError) as err:
            ask(_wind("above", 50), _forecast(SUNNY), _next(1), NOW)

        assert err.value.translation_placeholders == {"field": "wind_speed"}


class TestValues:
    """UV expected and Weather expected: a number of the forecast as it is."""

    def test_uv(self) -> None:
        """Test above 6 is sunscreen weather."""
        question = ThresholdQuestion(_above(6), "uv_index")
        forecast = _forecast({"uv_index": 5}, {"uv_index": 7})

        assert ask(question, forecast, _next(2), NOW).at == NOW + HOUR

    def test_a_value_the_forecast_does_not_have(self) -> None:
        """Test a value no slot has is not known, naming it."""
        question = ThresholdQuestion(_above(80), "cloud_coverage")

        with pytest.raises(ForecastNotKnownError) as err:
            ask(question, _forecast(SUNNY), _next(1), NOW)

        assert err.value.translation_placeholders == {"field": "cloud_coverage"}

    def test_below(self) -> None:
        """Test below on a value without a unit."""
        question = ThresholdQuestion(_below(40), "humidity")

        assert ask(question, _forecast({"humidity": 35}), _next(1), NOW).expected


class TestDry:
    """Dry stretch expected."""

    @pytest.mark.parametrize(
        ("slot", "wet"),
        [
            ({"precipitation": 0.1}, True),
            ({"precipitation_probability": 50}, True),
            ({"precipitation_probability": 49}, False),
            ({"condition": "snowy"}, True),
            ({"condition": "cloudy", "precipitation": 0}, False),
            ({"temperature": 3}, None),
        ],
    )
    def test_wet(self, slot: dict[str, Any], wet: bool | None) -> None:  # noqa: FBT001
        """Test rain, a fair chance of it or a wet weather is wet."""
        assert is_wet(_forecast(slot).slots[0]) is wet

    def test_a_stretch(self) -> None:
        """Test the first dry stretch long enough."""
        forecast = _forecast(SUNNY, RAINY, SUNNY, SUNNY, SUNNY, RAINY)

        answer = ask(DryQuestion(2 * HOUR), forecast, _next(6), NOW)

        assert (answer.at, answer.end) == (NOW + 2 * HOUR, NOW + 5 * HOUR)

    def test_too_short(self) -> None:
        """Test dry stretches shorter than asked are no."""
        forecast = _forecast(SUNNY, RAINY, SUNNY, RAINY)

        assert not ask(DryQuestion(2 * HOUR), forecast, _next(4), NOW).expected

    def test_a_slot_that_started_counts_from_now(self) -> None:
        """Test the part of a slot before now is not dry time left."""
        forecast = _forecast(SUNNY, SUNNY, RAINY, start=NOW - timedelta(minutes=30))

        assert not ask(DryQuestion(2 * HOUR), forecast, _next(2.5), NOW).expected

    def test_unsure_slot(self) -> None:
        """Test a slot that cannot tell leaves a no open."""
        forecast = _forecast(SUNNY, {"temperature": 3}, RAINY)

        with pytest.raises(ForecastNotKnownError):
            ask(DryQuestion(2 * HOUR), forecast, _next(3), NOW)


class TestWeatherWindow:
    """The question of the find a weather window action."""

    def test_dry_and_warm_enough(self) -> None:
        """Test every slot of the stretch has to meet the temperature."""
        warm = {**SUNNY, "temperature": 15, "wind_speed": 10}
        cold = {**SUNNY, "temperature": 5, "wind_speed": 10}
        forecast = _forecast(cold, warm, warm, warm, RAINY)
        question = WeatherWindowQuestion(
            2 * HOUR,
            temperature=_temperature("above", 10),
            wind=_wind("below", 20),
        )

        answer = ask(question, forecast, _next(5), NOW)

        assert (answer.at, answer.end) == (NOW + HOUR, NOW + 4 * HOUR)

    def test_too_windy(self) -> None:
        """Test a windy slot breaks the stretch."""
        calm = {**SUNNY, "wind_speed": 10}
        windy = {**SUNNY, "wind_speed": 40}
        forecast = _forecast(calm, windy, calm)

        answer = ask(
            WeatherWindowQuestion(2 * HOUR, wind=_wind("below", 20)),
            forecast,
            _next(3),
            NOW,
        )

        assert not answer.expected

    def test_outside_on_a_daily_forecast(self) -> None:
        """Test outside reads a day the way the condition does: one of high or low."""
        day = {**SUNNY, "temperature": 30, "templow": 20}
        forecast = _forecast(day, day, forecast_type="daily", step=DAY)
        question = WeatherWindowQuestion(
            timedelta(hours=12), temperature=_temperature("outside", 10, 25)
        )

        assert ask(question, forecast, _next(24), NOW).expected

    def test_says_which_value_is_missing(self) -> None:
        """Test a stretch the wind cannot settle names the wind, not the rain."""
        forecast = _forecast({**SUNNY, "wind_speed": 10}, SUNNY)
        question = WeatherWindowQuestion(2 * HOUR, wind=_wind("below", 20))

        with pytest.raises(ForecastNotKnownError) as err:
            ask(question, forecast, _next(2), NOW)

        assert err.value.translation_placeholders == {"field": "wind_speed"}

    def test_a_rejected_slot_does_not_name_the_missing_value(self) -> None:
        """Test a wet slot without wind is a no, the unsure slot names its value."""
        forecast = _forecast(
            {**RAINY, "temperature": 15},
            {**SUNNY, "wind_speed": 10},
            {**SUNNY, "wind_speed": 10, "temperature": None},
        )
        question = WeatherWindowQuestion(
            2 * HOUR,
            temperature=_temperature("above", 10),
            wind=_wind("below", 20),
        )

        with pytest.raises(ForecastNotKnownError) as err:
            ask(question, forecast, _next(3), NOW)

        assert err.value.translation_placeholders == {"field": "temperature"}

    def test_wet_without_wind_is_no(self) -> None:
        """Test a wet window is no stretch, even without any wind."""
        forecast = _forecast(RAINY, RAINY)
        question = WeatherWindowQuestion(HOUR, wind=_wind("below", 20))

        assert ask(question, forecast, _next(2), NOW).expected is False

    def test_dry_without_wind_is_not_known(self) -> None:
        """Test a dry window without any wind names the wind."""
        forecast = _forecast(SUNNY, SUNNY)
        question = WeatherWindowQuestion(HOUR, wind=_wind("below", 20))

        with pytest.raises(ForecastNotKnownError) as err:
            ask(question, forecast, _next(2), NOW)

        assert err.value.translation_placeholders == {"field": "wind_speed"}

    def test_a_daily_high_without_its_low(self) -> None:
        """Test a dry day without its low says the low is missing."""
        forecast = _forecast(
            {**SUNNY, "temperature": 12},
            start=_local(2026, 6, 17),
            forecast_type="daily",
            step=timedelta(days=1),
        )
        question = WeatherWindowQuestion(
            2 * HOUR, temperature=_temperature("below", upper=10)
        )

        with pytest.raises(ForecastNotKnownError) as err:
            ask(question, forecast, {"period": "today"}, NOW)

        assert _reason(err) == "forecast_no_low"

    def test_ruled_out_without_knowing_the_rain(self) -> None:
        """Test a temperature that rules out every slot is no, without rain values."""
        forecast = _forecast({"temperature": 5}, {"temperature": 6})
        question = WeatherWindowQuestion(HOUR, temperature=_temperature("above", 10))

        assert ask(question, forecast, _next(2), NOW).expected is False

    def test_runs_until_the_window_ends(self) -> None:
        """Test a stretch that lasts to the end of the window ends there."""
        forecast = _forecast(SUNNY, SUNNY, SUNNY, SUNNY)

        answer = ask(WeatherWindowQuestion(HOUR), forecast, _next(3), NOW)

        assert answer.end == NOW + 3 * HOUR


class TestNextChange:
    """When time alone can change the answer."""

    def test_the_next_slot_boundary(self) -> None:
        """Test the next slot that starts, for a window from now on."""
        forecast = _forecast(SUNNY, RAINY, start=NOW - timedelta(minutes=30))

        assert next_change(forecast, _next(1), NOW) == NOW + timedelta(minutes=30)

    def test_a_slot_entering_at_the_far_end(self) -> None:
        """Test a slot enters In the next when its far end reaches it."""
        forecast = _forecast(SUNNY, SUNNY, SUNNY, RAINY, start=NOW)

        moment = next_change(forecast, _next(2.5), NOW + timedelta(minutes=10))

        assert moment == NOW + timedelta(minutes=30)

    def test_a_slot_entering_at_the_far_end_right_now(self) -> None:
        """Test a slot that reaches the far end at this very moment is looked at."""
        forecast = _forecast(SUNNY, SUNNY, SUNNY, RAINY, start=NOW)

        moment = next_change(forecast, _next(3), NOW)

        assert moment == NOW

    def test_midnight(self) -> None:
        """Test today moves on at midnight, without a forecast."""
        assert next_change(None, {"period": "today"}, NOW) == dt_util.as_utc(
            _local(2026, 6, 18)
        )

    def test_a_stretch_running_out(self) -> None:
        """Test a dry stretch at the start of the window shrinks below how long it has to be."""
        forecast = _forecast(SUNNY, SUNNY, SUNNY, RAINY, start=NOW)

        moment = next_change(
            forecast, {"period": "today"}, NOW + timedelta(minutes=10), stretch=2 * HOUR
        )

        assert moment == NOW + HOUR


class TestThresholdBounds:
    """A threshold from an entity, read now."""

    async def test_an_entity_with_its_unit(self, hass: HomeAssistant) -> None:
        """Test an entity's own unit goes along with its number."""
        hass.states.async_set("sensor.frost_line", "33", {"unit_of_measurement": "°F"})

        lower, _ = threshold_bounds(
            hass,
            {"type": "above", "value": {"entity": "sensor.frost_line"}},
            TemperatureConverter,
        )

        assert lower == Bound(33.0, "°F")

    async def test_an_entity_without_a_unit(self, hass: HomeAssistant) -> None:
        """Test an entity without a unit is in the weather entity's own."""
        hass.states.async_set("input_number.limit", "3")

        lower, _ = threshold_bounds(
            hass,
            {"type": "above", "value": {"entity": "input_number.limit"}},
            TemperatureConverter,
        )

        assert lower == Bound(3.0, None)

    @pytest.mark.parametrize(
        ("state", "attributes"),
        [
            ("unavailable", {}),
            ("nan", {}),
            ("inf", {}),
            ("40", {"unit_of_measurement": "%"}),
        ],
    )
    async def test_not_a_number(
        self, hass: HomeAssistant, state: str, attributes: dict[str, Any]
    ) -> None:
        """Test a state that is no number for the threshold is not known."""
        hass.states.async_set("sensor.limit", state, attributes)

        with pytest.raises(ForecastNotKnownError) as err:
            threshold_bounds(
                hass,
                {"type": "below", "value": {"entity": "sensor.limit"}},
                TemperatureConverter,
            )

        assert err.value.translation_placeholders == {"entity_id": "sensor.limit"}

    async def test_a_missing_entity(self, hass: HomeAssistant) -> None:
        """Test an entity that is not there is no number."""
        with pytest.raises(ForecastNotKnownError):
            threshold_bounds(
                hass,
                {
                    "type": "between",
                    "value_min": {"number": 1},
                    "value_max": {"entity": "sensor.gone"},
                },
            )
