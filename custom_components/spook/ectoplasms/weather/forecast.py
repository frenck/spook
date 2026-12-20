"""Spook - Your homie. What the forecast of a weather entity says about a window.

The rules of the Weather expected family, without Home Assistant around them:
which part of the forecast a window covers, and what each question makes of
the slots in it. The forecast comes from `forecast_cache.py` for the
triggers and conditions, and straight from the weather entity for the
action and the AI tool.

A slot covers its `datetime` until the next slot starts. Values are in the
weather entity's own units, the ones it shows its state in. A question that
the forecast cannot answer raises `ForecastNotKnownError` with the reason:
not knowing is never a no.
"""

from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from datetime import datetime, time, timedelta
import math
from typing import TYPE_CHECKING, Any, Final

from homeassistant.components.weather import WeatherEntityFeature
from homeassistant.const import UnitOfLength
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.selector import NumericThresholdType
from homeassistant.util import dt as dt_util
from homeassistant.util.unit_conversion import (
    BaseUnitConverter,
    DistanceConverter,
    SpeedConverter,
    TemperatureConverter,
)

from ...const import DOMAIN

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable, Mapping

    from homeassistant.core import HomeAssistant

FORECAST_HOURLY: Final = "hourly"
FORECAST_TWICE_DAILY: Final = "twice_daily"
FORECAST_DAILY: Final = "daily"

# Finest first: an hourly forecast answers a window of a few hours, a daily
# one only whole days.
FORECAST_TYPES: Final = (
    (FORECAST_HOURLY, WeatherEntityFeature.FORECAST_HOURLY),
    (FORECAST_TWICE_DAILY, WeatherEntityFeature.FORECAST_TWICE_DAILY),
    (FORECAST_DAILY, WeatherEntityFeature.FORECAST_DAILY),
)

# How long a slot of each type lasts. The last slot of a forecast has no
# next one to end at, so it lasts this long.
SLOT_SPANS: Final = {
    FORECAST_HOURLY: timedelta(hours=1),
    FORECAST_TWICE_DAILY: timedelta(hours=12),
    FORECAST_DAILY: timedelta(days=1),
}

WINDOW_IN_THE_NEXT: Final = "in_the_next"
WINDOW_PERIOD: Final = "period"

PERIOD_TODAY: Final = "today"
PERIOD_TONIGHT: Final = "tonight"
PERIOD_TOMORROW: Final = "tomorrow"
PERIODS: Final = (PERIOD_TODAY, PERIOD_TONIGHT, PERIOD_TOMORROW)

# Tonight runs from 18:00 until 09:00 the next morning.
EVENING: Final = time(18)
MORNING: Final = time(9)

# The units of the forecast, by the capability attribute of the weather
# entity that says which one it uses.
UNIT_TEMPERATURE: Final = "temperature_unit"
UNIT_WIND_SPEED: Final = "wind_speed_unit"
UNIT_PRECIPITATION: Final = "precipitation_unit"
UNIT_PRESSURE: Final = "pressure_unit"
UNITS: Final = (UNIT_TEMPERATURE, UNIT_WIND_SPEED, UNIT_PRECIPITATION, UNIT_PRESSURE)

CONDITION: Final = "condition"
PRECIPITATION: Final = "precipitation"
PRECIPITATION_PROBABILITY: Final = "precipitation_probability"
TEMPERATURE: Final = "temperature"
TEMPLOW: Final = "templow"
WIND_SPEED: Final = "wind_speed"
WIND_GUST_SPEED: Final = "wind_gust_speed"
UV_INDEX: Final = "uv_index"

# Rain, in the words of the forecast: any precipitation, snow and hail too.
RAINY_CONDITIONS: Final = frozenset(
    {"rainy", "pouring", "lightning-rainy", "snowy", "snowy-rainy", "hail"}
)
SNOWY_CONDITIONS: Final = frozenset({"snowy", "snowy-rainy"})
THUNDER_CONDITIONS: Final = frozenset({"lightning", "lightning-rainy"})
# A slot is not dry with any of these, snow included: the laundry gets wet.
WET_CONDITIONS: Final = RAINY_CONDITIONS | SNOWY_CONDITIONS

# From this chance on, a slot counts as wet for a dry stretch. A coin toss
# is no weather to hang the laundry out in.
WET_CHANCE: Final = 50

# The amount of rain is asked in millimeters, the forecast gives its own.
AMOUNT_UNIT: Final = UnitOfLength.MILLIMETERS


class ForecastNotKnownError(HomeAssistantError):
    """What the forecast cannot tell, and why."""


def field_missing(key: str) -> ForecastNotKnownError:
    """Return the error of a forecast without a value the question needs."""
    if key == TEMPLOW:
        return ForecastNotKnownError(
            translation_domain=DOMAIN, translation_key="forecast_no_low"
        )
    return ForecastNotKnownError(
        translation_domain=DOMAIN,
        translation_key="forecast_field_missing",
        translation_placeholders={"field": key},
    )


def past_the_forecast() -> ForecastNotKnownError:
    """Return the error of a window that reaches past the forecast."""
    return ForecastNotKnownError(
        translation_domain=DOMAIN, translation_key="forecast_past_the_forecast"
    )


def no_entity() -> ForecastNotKnownError:
    """Return the error of a weather entity that is not there."""
    return ForecastNotKnownError(
        translation_domain=DOMAIN, translation_key="forecast_no_entity"
    )


def not_supported() -> ForecastNotKnownError:
    """Return the error of a weather entity without any forecast."""
    return ForecastNotKnownError(
        translation_domain=DOMAIN, translation_key="forecast_not_supported"
    )


def no_forecast() -> ForecastNotKnownError:
    """Return the error of a weather entity that has not given a forecast."""
    return ForecastNotKnownError(
        translation_domain=DOMAIN, translation_key="forecast_none"
    )


def too_coarse(forecast_type: str) -> ForecastNotKnownError:
    """Return the error of a window shorter than a slot of the forecast."""
    if forecast_type == FORECAST_DAILY:
        return ForecastNotKnownError(
            translation_domain=DOMAIN, translation_key="forecast_too_coarse_daily"
        )
    if forecast_type == FORECAST_TWICE_DAILY:
        return ForecastNotKnownError(
            translation_domain=DOMAIN,
            translation_key="forecast_too_coarse_twice_daily",
        )
    return ForecastNotKnownError(
        translation_domain=DOMAIN, translation_key="forecast_too_coarse_hourly"
    )


def forecast_type_of(supported_features: int | None) -> str | None:
    """Return the finest forecast a weather entity has, or None without one."""
    features = supported_features or 0
    for forecast_type, feature in FORECAST_TYPES:
        if features & feature:
            return forecast_type
    return None


@dataclass(frozen=True, slots=True)
class Slot:
    """One slot of a forecast: from its start until the next one starts."""

    start: datetime
    end: datetime
    values: Mapping[str, Any]

    def number(self, key: str) -> float | None:
        """Return a value of the slot as a number, or None without one."""
        try:
            number = float(self.values[key])
        except KeyError, TypeError, ValueError:
            return None
        return number if math.isfinite(number) else None

    @property
    def condition(self) -> str | None:
        """Return the weather the forecast gives the slot."""
        condition = self.values.get(CONDITION)
        return condition if isinstance(condition, str) else None


def forecast_slots(
    forecast: Iterable[Mapping[str, Any]], forecast_type: str
) -> tuple[Slot, ...]:
    """Return the slots of a forecast, in order of time.

    An entry without a time it can be placed at is left out, and so is a
    second one at the same time.
    """
    entries: dict[datetime, Mapping[str, Any]] = {}
    for entry in forecast:
        when = entry.get("datetime")
        if isinstance(when, str):
            when = dt_util.parse_datetime(when)
        if not isinstance(when, datetime):
            continue
        entries.setdefault(dt_util.as_utc(when), entry)

    starts = sorted(entries)
    if not starts:
        return ()

    ends = [*starts[1:], _last_slot_end(starts[-1], forecast_type)]
    return tuple(
        Slot(start, end, entries[start])
        for start, end in zip(starts, ends, strict=True)
    )


def _last_slot_end(start: datetime, forecast_type: str) -> datetime:
    """Return where the last slot ends, by the clock for a day or half a day.

    A day of the forecast runs to the next midnight, and on the day the
    clocks change that is 23 or 25 hours away.
    """
    span = SLOT_SPANS[forecast_type]
    if forecast_type == FORECAST_HOURLY:
        return start + span
    return dt_util.as_utc(dt_util.as_local(start) + span)


@dataclass(frozen=True, slots=True)
class Forecast:
    """The forecast of one weather entity, ready to be asked."""

    entity_id: str
    forecast_type: str
    slots: tuple[Slot, ...]
    units: Mapping[str, str | None] = field(default_factory=dict)


@dataclass(frozen=True, slots=True)
class Window:
    """The part of the forecast a question looks at."""

    start: datetime
    end: datetime


def _at(day: Any, moment: time) -> datetime:
    """Return a moment of a local day, in UTC."""
    local = datetime.combine(day, moment, tzinfo=dt_util.get_default_time_zone())
    return dt_util.as_utc(local)


def window_bounds(window: Mapping[str, Any], now: datetime) -> Window:
    """Return the window, now, in local time.

    In the next is from now on. Today is the rest of today. Tonight is from
    18:00, or from now once it is later, until 09:00; before 09:00 it is
    the rest of the night. Tomorrow is the whole of tomorrow.
    """
    if WINDOW_IN_THE_NEXT in window:
        return Window(now, now + window[WINDOW_IN_THE_NEXT])

    today = dt_util.as_local(now).date()
    tomorrow = today + timedelta(days=1)
    period = window[WINDOW_PERIOD]

    if period == PERIOD_TODAY:
        return Window(now, dt_util.as_utc(dt_util.start_of_local_day(tomorrow)))
    if period == PERIOD_TOMORROW:
        return Window(
            dt_util.as_utc(dt_util.start_of_local_day(tomorrow)),
            dt_util.as_utc(dt_util.start_of_local_day(tomorrow + timedelta(days=1))),
        )

    this_morning = _at(today, MORNING)
    if now < this_morning:
        return Window(now, this_morning)
    return Window(max(now, _at(today, EVENING)), _at(tomorrow, MORNING))


def window_edges(window: Mapping[str, Any], now: datetime) -> list[datetime]:
    """Return the moments after now a period moves by itself.

    Midnight for today and tomorrow, 09:00 and 18:00 for tonight. In the
    next moves all the time, along with the slots it passes.
    """
    if WINDOW_IN_THE_NEXT in window:
        return []

    today = dt_util.as_local(now).date()
    days = (today, today + timedelta(days=1))
    edges = [dt_util.as_utc(dt_util.start_of_local_day(day)) for day in days]
    if window[WINDOW_PERIOD] == PERIOD_TONIGHT:
        edges += [_at(day, moment) for day in days for moment in (MORNING, EVENING)]
    return [edge for edge in edges if edge > now]


def check_resolvable(forecast_type: str, window: Mapping[str, Any]) -> None:
    """Raise when the slots of a forecast are too coarse for the window.

    A daily forecast cannot say anything about the next hour: its one slot
    is about the whole day. A period is always answered: the daily slot of
    today is still about today.
    """
    in_the_next = window.get(WINDOW_IN_THE_NEXT)
    if in_the_next is not None and in_the_next < SLOT_SPANS[forecast_type]:
        raise too_coarse(forecast_type)


@dataclass(frozen=True, slots=True)
class InWindow:
    """The slots that overlap a window, and whether they cover all of it."""

    window: Window
    slots: list[Slot]
    covered: bool

    def start_of(self, slot: Slot) -> datetime:
        """Return when a slot starts to count: never before the window."""
        return max(slot.start, self.window.start)

    def end_of(self, slot: Slot) -> datetime:
        """Return when a slot stops counting: never after the window."""
        return min(slot.end, self.window.end)


def slots_in_window(forecast: Forecast, window: Window) -> InWindow:
    """Return the slots that overlap the window, and if they cover all of it.

    The slots follow each other without gaps, so the window is covered when
    the first one starts by its start and the last one ends by its end.
    """
    slots = [
        slot
        for slot in forecast.slots
        if slot.start < window.end and slot.end > window.start
    ]
    covered = bool(slots) and (
        slots[0].start <= window.start and slots[-1].end >= window.end
    )
    return InWindow(window, slots, covered)


def next_change(
    forecast: Forecast | None,
    window: Mapping[str, Any],
    now: datetime,
    *,
    stretch: timedelta | None = None,
) -> datetime | None:
    """Return the next moment the answer can change without a new forecast.

    When the window passes a slot boundary, at either end, or a period
    moves on. With a stretch, also when a dry stretch at an end of the
    window grows or shrinks past how long it has to be. A moment too many
    only costs a look; one too few misses a change.
    """
    moments = window_edges(window, now)
    if forecast is not None and forecast.slots:
        boundaries = [slot.start for slot in forecast.slots]
        boundaries.append(forecast.slots[-1].end)
        in_the_next: timedelta | None = window.get(WINDOW_IN_THE_NEXT)
        for boundary in boundaries:
            moments.append(boundary)
            if in_the_next is not None:
                moments.append(boundary - in_the_next)
            if stretch is not None:
                moments.append(boundary - stretch)
                if in_the_next is not None:
                    moments.append(boundary + stretch - in_the_next)
    # A moment that is now still counts: the look comes just after it, when
    # a slot at the far end of the window has started to overlap it.
    return min((moment for moment in moments if moment >= now), default=None)


@dataclass(frozen=True, slots=True)
class Bound:
    """One bound of a threshold: a number, and the unit it is in.

    Without a unit, the number is in the unit of the weather entity.
    """

    number: float
    unit: str | None = None


def _bound_from_config(
    hass: HomeAssistant,
    bound: Mapping[str, Any],
    converter: type[BaseUnitConverter] | None,
) -> Bound:
    """Return a bound of a threshold, now, or raise when it has no number."""
    if "number" in bound:
        return Bound(float(bound["number"]), bound.get("unit_of_measurement"))

    entity_id = bound["entity"]
    state = hass.states.get(entity_id)
    try:
        number = float(state.state)  # type: ignore[union-attr]
    except AttributeError, TypeError, ValueError:
        number = math.nan

    unit = state.attributes.get("unit_of_measurement") if state else None
    # A number in a unit the threshold cannot be converted from is no
    # number for it either: 20 % is no temperature.
    unusable_unit = (
        converter is not None and unit is not None and unit not in converter.VALID_UNITS
    )
    # Python reads "nan" and "inf" as numbers, a threshold cannot use them.
    if not math.isfinite(number) or unusable_unit:
        raise ForecastNotKnownError(
            translation_domain=DOMAIN,
            translation_key="forecast_threshold_not_a_number",
            translation_placeholders={"entity_id": entity_id},
        )
    return Bound(number, unit if converter is not None else None)


def threshold_bounds(
    hass: HomeAssistant,
    config: Mapping[str, Any],
    converter: type[BaseUnitConverter] | None = None,
) -> tuple[Bound | None, Bound | None]:
    """Return the lower and the upper bound of a threshold, now.

    Above has only a lower one, below only an upper one. Raises when an
    entity of the threshold has no number for a state.
    """
    kind = config["type"]
    if kind == NumericThresholdType.ABOVE:
        return _bound_from_config(hass, config["value"], converter), None
    if kind == NumericThresholdType.BELOW:
        return None, _bound_from_config(hass, config["value"], converter)
    return (
        _bound_from_config(hass, config["value_min"], converter),
        _bound_from_config(hass, config["value_max"], converter),
    )


def _all_of(verdicts: Iterable[bool | None]) -> bool | None:
    """Return whether all are true, in three values: one false settles it."""
    verdicts = list(verdicts)
    if False in verdicts:
        return False
    if None in verdicts:
        return None
    return True


def _any_of(verdicts: Iterable[bool | None]) -> bool | None:
    """Return whether one is true, in three values: one true settles it."""
    verdicts = list(verdicts)
    if True in verdicts:
        return True
    if None in verdicts:
        return None
    return False


@dataclass(frozen=True, slots=True)
class Answer:
    """What a question makes of the forecast: expected or not, and where.

    For a yes, the first slot that answers it and when that is, never
    before the window starts. For a stretch, also when it ends.
    """

    expected: bool
    slot: Slot | None = None
    at: datetime | None = None
    end: datetime | None = None


NOT_EXPECTED: Final = Answer(expected=False)


def _require(slots: list[Slot], *keys: str) -> None:
    """Raise when no slot in the window has any of these values.

    Without any slot in the window, the window is past the forecast, and
    that is said where the coverage is checked.
    """
    if not slots:
        return
    if not any(slot.values.get(key) is not None for slot in slots for key in keys):
        raise field_missing(keys[-1])


def _some_slot(
    part: InWindow,
    verdict: Callable[[Slot], bool | None],
    missing: str | Callable[[], str],
) -> Answer:
    """Return the first slot in the window that says yes, or why none can.

    A slot that cannot tell, or a part of the window past the forecast,
    leaves a no open: then it is not known.
    """
    unsure = False
    for slot in part.slots:
        said = verdict(slot)
        if said:
            return Answer(expected=True, slot=slot, at=part.start_of(slot))
        if said is None:
            unsure = True

    if unsure:
        raise field_missing(missing() if callable(missing) else missing)
    if not part.covered:
        raise past_the_forecast()
    return NOT_EXPECTED


def _every_slot(
    part: InWindow,
    verdict: Callable[[Slot], bool | None],
    missing: str | Callable[[], str],
) -> Answer:
    """Return whether every slot in the window says yes, or why that is not known.

    One slot saying no settles it. Otherwise a slot that cannot tell, or a
    part of the window past the forecast, leaves it open.
    """
    verdicts = [verdict(slot) for slot in part.slots]
    if False in verdicts:
        return NOT_EXPECTED
    if None in verdicts:
        raise field_missing(missing() if callable(missing) else missing)
    if not part.covered:
        raise past_the_forecast()

    first = part.slots[0]
    return Answer(expected=True, slot=first, at=part.start_of(first))


def find_stretch(
    part: InWindow,
    verdict: Callable[[Slot], bool | None],
    at_least: timedelta,
    missing: str | Callable[[], str] = PRECIPITATION,
) -> Answer:
    """Return the first stretch in the window of slots that say yes, at least this long.

    The stretch runs on until a slot says no or the window ends, so it can
    be longer than asked for. A slot that cannot tell breaks it, and leaves
    a no open, like a part of the window past the forecast does.
    """
    unsure = False
    found = False
    first: Slot | None = None

    for slot in part.slots:
        said = verdict(slot)

        if said:
            first = first or slot
            if part.end_of(slot) - part.start_of(first) >= at_least:
                found = True
            continue

        if found and first is not None:
            return Answer(
                expected=True,
                slot=first,
                at=part.start_of(first),
                end=part.start_of(slot),
            )
        if said is None:
            unsure = True
        first = None

    if found and first is not None:
        return Answer(
            expected=True,
            slot=first,
            at=part.start_of(first),
            end=part.end_of(part.slots[-1]),
        )
    if unsure:
        raise field_missing(missing() if callable(missing) else missing)
    if not part.covered:
        raise past_the_forecast()
    return NOT_EXPECTED


def is_wet(slot: Slot) -> bool | None:
    """Return whether a slot is wet: any rain, a wet weather, or a fair chance of it.

    Wet when one of them says so; dry when what the slot has says dry. A
    slot with none of them cannot tell.
    """
    precipitation = slot.number(PRECIPITATION)
    chance = slot.number(PRECIPITATION_PROBABILITY)
    condition = slot.condition
    if precipitation is None and chance is None and condition is None:
        return None
    return (
        (precipitation is not None and precipitation > 0)
        or (chance is not None and chance >= WET_CHANCE)
        or condition in WET_CONDITIONS
    )


def is_dry(slot: Slot) -> bool | None:
    """Return whether a slot is dry, in three values."""
    wet = is_wet(slot)
    return None if wet is None else not wet


def _in_unit(
    value: float,
    unit: str | None,
    bound: Bound,
    converter: type[BaseUnitConverter] | None,
) -> float:
    """Return a value of the forecast in the unit of a bound.

    The value goes to the bound rather than the other way around: in
    Beaufort, above 6 is from 7 on, and only the forecast's wind put on the
    Beaufort scale says that.
    """
    if converter is None or bound.unit is None or unit is None or bound.unit == unit:
        return value
    return converter.convert(value, unit, bound.unit)


@dataclass(frozen=True, slots=True)
class Meets:
    """Whether numbers meet a threshold, the way Home Assistant compares.

    Above and below leave the bound itself out, between takes both bounds
    in, outside is the other side of between.
    """

    kind: str
    lower: Bound | None
    upper: Bound | None
    converter: type[BaseUnitConverter] | None = None

    def value(self, value: float | None, unit: str | None) -> bool | None:
        """Return whether one value meets the threshold, None without one."""
        lower, upper = self.lower, self.upper
        if value is None:
            return None

        if self.kind == NumericThresholdType.ABOVE and lower is not None:
            return _in_unit(value, unit, lower, self.converter) > lower.number
        if self.kind == NumericThresholdType.BELOW and upper is not None:
            return _in_unit(value, unit, upper, self.converter) < upper.number
        if lower is None or upper is None:
            return None

        between = (
            lower.number <= _in_unit(value, unit, lower, self.converter)
            and _in_unit(value, unit, upper, self.converter) <= upper.number
        )
        return between if self.kind == NumericThresholdType.BETWEEN else not between

    @property
    def whole_window(self) -> bool:
        """Return whether the whole window has to meet it: only for between."""
        return self.kind == NumericThresholdType.BETWEEN


class Question(ABC):
    """One question to the forecast, about a window."""

    @abstractmethod
    def answer(self, forecast: Forecast, window: Window) -> Answer:
        """Return the answer, or raise why the forecast cannot tell."""

    @property
    def stretch(self) -> timedelta | None:
        """Return how long a stretch has to last, for a question about one."""
        return None


@dataclass(frozen=True, slots=True)
class ConditionQuestion(Question):
    """Is one of these weathers in the window: snow, thunder."""

    conditions: frozenset[str]

    def answer(self, forecast: Forecast, window: Window) -> Answer:
        """Return the first slot with one of the weathers."""
        part = slots_in_window(forecast, window)
        _require(part.slots, CONDITION)

        def verdict(slot: Slot) -> bool | None:
            condition = slot.condition
            return None if condition is None else condition in self.conditions

        return _some_slot(part, verdict, CONDITION)


@dataclass(frozen=True, slots=True)
class RainQuestion(Question):
    """Is rain in the window, of more than an amount, with more than a chance.

    With both, one slot has to meet both. Without either, any rain counts:
    some precipitation, or a rainy weather.
    """

    amount: Bound | None = None
    chance: float | None = None

    def answer(self, forecast: Forecast, window: Window) -> Answer:
        """Return the first slot with rain."""
        part = slots_in_window(forecast, window)
        unit = forecast.units.get(UNIT_PRECIPITATION)
        amount = (
            None
            if self.amount is None
            else Meets(NumericThresholdType.ABOVE, self.amount, None, DistanceConverter)
        )

        if amount is None and self.chance is None:
            _require(part.slots, CONDITION, PRECIPITATION)
            return _some_slot(part, _rains, PRECIPITATION)

        # With both, a slot one of them says no to is no, whatever the other
        # lacks: then only the slots say what is missing.
        if self.chance is None:
            _require(part.slots, PRECIPITATION)
        elif amount is None:
            _require(part.slots, PRECIPITATION_PROBABILITY)

        # What a slot could not tell, for the error when no slot says yes.
        unknown: list[str] = []

        def verdict(slot: Slot) -> bool | None:
            verdicts: list[bool | None] = []
            could_not_tell: list[str] = []
            if amount is not None:
                met = amount.value(slot.number(PRECIPITATION), unit)
                if met is None:
                    could_not_tell.append(PRECIPITATION)
                verdicts.append(met)
            if self.chance is not None:
                chance = slot.number(PRECIPITATION_PROBABILITY)
                if chance is None:
                    could_not_tell.append(PRECIPITATION_PROBABILITY)
                verdicts.append(None if chance is None else chance > self.chance)

            # A slot the other value already says no to is no, not unknown.
            said = _all_of(verdicts)
            if said is None:
                unknown.extend(could_not_tell)
            return said

        return _some_slot(
            part, verdict, lambda: unknown[0] if unknown else PRECIPITATION
        )


def _rains(slot: Slot) -> bool | None:
    """Return whether a slot has any rain: an amount, or a rainy weather."""
    precipitation = slot.number(PRECIPITATION)
    condition = slot.condition
    if precipitation is None and condition is None:
        return None
    return (precipitation is not None and precipitation > 0) or (
        condition in RAINY_CONDITIONS
    )


@dataclass(frozen=True, slots=True)
class ThresholdQuestion(Question):
    """Does a number of the forecast meet a threshold, somewhere in the window.

    Above: some moment goes above it. Below: some moment goes below it.
    Between: the whole window stays in it. Outside: some moment goes
    outside it.
    """

    meets: Meets
    field: str
    unit: str | None = None

    # pylint: disable-next=unused-argument
    def values(self, slot: Slot, forecast_type: str) -> list[float | None]:  # noqa: ARG002
        """Return the numbers of a slot to hold against the threshold."""
        return [slot.number(self.field)]

    # pylint: disable-next=unused-argument
    def required(self, slots: list[Slot], forecast_type: str) -> None:  # noqa: ARG002
        """Raise when the forecast has nothing in the window to answer with."""
        _require(slots, self.field)

    # pylint: disable-next=unused-argument
    def missing(self, slot: Slot, forecast_type: str) -> str:  # noqa: ARG002
        """Return the value a slot lacks when it cannot tell."""
        return self.field

    def answer(self, forecast: Forecast, window: Window) -> Answer:
        """Return the first slot that meets it, or whether the whole window does."""
        part = slots_in_window(forecast, window)
        self.required(part.slots, forecast.forecast_type)
        unit = forecast.units.get(self.unit) if self.unit else None

        # What a slot could not tell, for the error when it is not known.
        unknown: list[str] = []

        def verdict(slot: Slot) -> bool | None:
            verdicts = [
                self.meets.value(value, unit)
                for value in self.values(slot, forecast.forecast_type)
            ]
            said = _all_of(verdicts) if self.meets.whole_window else _any_of(verdicts)
            if said is None:
                unknown.append(self.missing(slot, forecast.forecast_type))
            return said

        def missing() -> str:
            return unknown[0] if unknown else self.field

        if self.meets.whole_window:
            return _every_slot(part, verdict, missing)
        return _some_slot(part, verdict, missing)


@dataclass(frozen=True, slots=True)
class TemperatureQuestion(ThresholdQuestion):
    """Does the temperature meet a threshold: heat today, frost tonight.

    Above looks at the highest temperature. Below looks at the lowest: the
    low of a daily slot, or the temperature of an hourly one. A twice daily
    forecast gives the night low as the temperature of its night slot.
    """

    field: str = TEMPERATURE
    unit: str | None = UNIT_TEMPERATURE

    def values(self, slot: Slot, forecast_type: str) -> list[float | None]:
        """Return the high, and the low when the threshold looks at it."""
        high = slot.number(TEMPERATURE)
        if forecast_type == FORECAST_HOURLY:
            return [high]

        low = slot.number(TEMPLOW)
        if low is None and forecast_type == FORECAST_TWICE_DAILY:
            low = high
        if self.meets.kind == NumericThresholdType.ABOVE:
            return [high]
        if self.meets.kind == NumericThresholdType.BELOW:
            return [low]
        return [high, low]

    def required(self, slots: list[Slot], forecast_type: str) -> None:
        """Raise without a temperature, or without the low a daily forecast needs."""
        _require(slots, TEMPERATURE)
        needs_low = self.meets.kind != NumericThresholdType.ABOVE
        if needs_low and forecast_type == FORECAST_DAILY:
            _require(slots, TEMPLOW)

    def missing(self, slot: Slot, forecast_type: str) -> str:
        """Return the value a slot lacks: with a high by the day, that is the low."""
        if forecast_type == FORECAST_DAILY and slot.number(TEMPERATURE) is not None:
            return TEMPLOW
        return TEMPERATURE


@dataclass(frozen=True, slots=True)
class WindQuestion(ThresholdQuestion):
    """Does the wind meet a threshold: the gusts, else the wind speed."""

    field: str = WIND_SPEED
    unit: str | None = UNIT_WIND_SPEED

    def values(self, slot: Slot, forecast_type: str) -> list[float | None]:  # noqa: ARG002
        """Return the gusts of a slot, or its wind speed without them."""
        gusts = slot.number(WIND_GUST_SPEED)
        return [gusts if gusts is not None else slot.number(WIND_SPEED)]

    def required(self, slots: list[Slot], forecast_type: str) -> None:  # noqa: ARG002
        """Raise when the window has neither gusts nor wind speed."""
        _require(slots, WIND_GUST_SPEED, WIND_SPEED)


@dataclass(frozen=True, slots=True)
class DryQuestion(Question):
    """Is there a dry stretch in the window, at least this long."""

    dry_for: timedelta

    def answer(self, forecast: Forecast, window: Window) -> Answer:
        """Return the first dry stretch long enough."""
        part = slots_in_window(forecast, window)
        _require(part.slots, CONDITION, PRECIPITATION, PRECIPITATION_PROBABILITY)
        return find_stretch(part, is_dry, self.dry_for)

    @property
    def stretch(self) -> timedelta | None:
        """Return how long the dry stretch has to last."""
        return self.dry_for


@dataclass(frozen=True, slots=True)
class WeatherWindowQuestion(Question):
    """Where is the first stretch in the window that stays dry for long enough.

    Every slot of it dry, and meeting the temperature and the wind when
    those are given. The stretch runs on as long as that holds.
    """

    dry_for: timedelta
    temperature: TemperatureQuestion | None = None
    wind: WindQuestion | None = None

    def answer(self, forecast: Forecast, window: Window) -> Answer:
        """Return the first stretch, with its start and its end."""
        part = slots_in_window(forecast, window)
        # No presence checks: a slot one value says no to is no without the
        # others, so only the slots say what is missing.
        checks = [check for check in (self.temperature, self.wind) if check]

        # What a slot could not tell, for the error when there is no stretch.
        unknown: list[str] = []

        def verdict(slot: Slot) -> bool | None:
            verdicts = [is_dry(slot)]
            could_not_tell = [PRECIPITATION] if verdicts[0] is None else []

            for check in checks:
                unit = forecast.units.get(check.unit) if check.unit else None
                values = [
                    check.meets.value(value, unit)
                    for value in check.values(slot, forecast.forecast_type)
                ]
                # A slot meets a check the way the condition reads it: in
                # range needs the high and the low, the others one of them.
                met = _all_of(values) if check.meets.whole_window else _any_of(values)
                if met is None:
                    could_not_tell.append(check.missing(slot, forecast.forecast_type))
                verdicts.append(met)

            # A slot another value already says no to is no, not unknown.
            said = _all_of(verdicts)
            if said is None:
                unknown.extend(could_not_tell)
            return said

        return find_stretch(
            part,
            verdict,
            self.dry_for,
            missing=lambda: unknown[0] if unknown else PRECIPITATION,
        )

    @property
    def stretch(self) -> timedelta | None:
        """Return how long the stretch has to last."""
        return self.dry_for


def meets(
    hass: HomeAssistant,
    config: Mapping[str, Any],
    converter: type[BaseUnitConverter] | None,
) -> Meets:
    """Return a threshold, with its bounds read now."""
    lower, upper = threshold_bounds(hass, config, converter)
    return Meets(config["type"], lower, upper, converter)


def weather_window_question(
    hass: HomeAssistant, data: Mapping[str, Any]
) -> WeatherWindowQuestion:
    """Return the question of the find a weather window action."""
    temperature = data.get("temperature")
    wind = data.get("wind")
    return WeatherWindowQuestion(
        dry_for=data["dry_for"],
        temperature=(
            None
            if temperature is None
            else TemperatureQuestion(meets(hass, temperature, TemperatureConverter))
        ),
        wind=None if wind is None else WindQuestion(meets(hass, wind, SpeedConverter)),
    )


def _threshold(
    hass: HomeAssistant,
    options: Mapping[str, Any],
    converter: type[BaseUnitConverter] | None,
) -> Meets:
    """Return the threshold of the options, with its bounds read now."""
    return meets(hass, options["threshold"], converter)


def _rain(_hass: HomeAssistant, options: Mapping[str, Any]) -> Question:
    amount = options.get("amount")
    return RainQuestion(
        amount=None if amount is None else Bound(float(amount), AMOUNT_UNIT),
        chance=options.get("chance"),
    )


def _snow(_hass: HomeAssistant, _options: Mapping[str, Any]) -> Question:
    return ConditionQuestion(SNOWY_CONDITIONS)


def _thunder(_hass: HomeAssistant, _options: Mapping[str, Any]) -> Question:
    return ConditionQuestion(THUNDER_CONDITIONS)


def _temperature(hass: HomeAssistant, options: Mapping[str, Any]) -> Question:
    return TemperatureQuestion(_threshold(hass, options, TemperatureConverter))


def _wind(hass: HomeAssistant, options: Mapping[str, Any]) -> Question:
    return WindQuestion(_threshold(hass, options, SpeedConverter))


def _uv(hass: HomeAssistant, options: Mapping[str, Any]) -> Question:
    return ThresholdQuestion(_threshold(hass, options, None), UV_INDEX)


def _dry(_hass: HomeAssistant, options: Mapping[str, Any]) -> Question:
    return DryQuestion(options["dry_for"])


def _value(hass: HomeAssistant, options: Mapping[str, Any]) -> Question:
    # In the weather entity's own unit: there is no telling a pressure from
    # a humidity by its number alone.
    return ThresholdQuestion(_threshold(hass, options, None), options["value"])


# The question each member of the family asks, by its key. Built when it is
# asked, so a threshold from an entity is read then.
QUESTIONS: Final[dict[str, Callable[[HomeAssistant, Mapping[str, Any]], Question]]] = {
    "rain_expected": _rain,
    "snow_expected": _snow,
    "thunder_expected": _thunder,
    "temperature_expected": _temperature,
    "wind_expected": _wind,
    "uv_expected": _uv,
    "dry_expected": _dry,
    "weather_expected": _value,
}


def ask(
    question: Question,
    forecast: Forecast,
    window_config: Mapping[str, Any],
    now: datetime,
) -> Answer:
    """Ask a question of a forecast about a window, now."""
    check_resolvable(forecast.forecast_type, window_config)
    return question.answer(forecast, window_bounds(window_config, now))


# What a slot says, for a person or an AI agent to read: everything but the
# time, which the slot says better itself.
SLOT_VALUES: Final = (
    CONDITION,
    TEMPERATURE,
    TEMPLOW,
    "apparent_temperature",
    PRECIPITATION,
    PRECIPITATION_PROBABILITY,
    WIND_SPEED,
    WIND_GUST_SPEED,
    "wind_bearing",
    UV_INDEX,
    "humidity",
    "cloud_coverage",
    "dew_point",
    "pressure",
    "is_daytime",
)


def slot_values(slot: Slot) -> dict[str, Any]:
    """Return what a slot says, only the values it has."""
    return {
        key: slot.values[key] for key in SLOT_VALUES if slot.values.get(key) is not None
    }


def units_of(attributes: Mapping[str, Any]) -> dict[str, str | None]:
    """Return the units of the forecast, from the weather entity's attributes."""
    return {unit: attributes.get(unit) for unit in UNITS}
