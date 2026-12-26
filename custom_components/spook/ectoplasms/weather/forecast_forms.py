"""Spook - Your homie.

The forms of the Weather expected family: the triggers and conditions that
look ahead at the forecast of a weather entity, and the action that finds a
weather window. The fields, the window and how it is validated, and what
the triggers and conditions share. What the forecast says is worked out in
`forecast.py`, kept in memory by `forecast_cache.py`.
"""

from __future__ import annotations

import asyncio
from datetime import timedelta
from typing import TYPE_CHECKING, Any, ClassVar, Final

import voluptuous as vol

from homeassistant.auth.permissions.const import POLICY_READ
from homeassistant.components.weather import DOMAIN as WEATHER_DOMAIN
from homeassistant.const import (
    ATTR_ENTITY_ID,
    CONF_OPTIONS,
    CONF_TARGET,
    ENTITY_MATCH_ALL,
    UnitOfSpeed,
    UnitOfTemperature,
)
from homeassistant.core import callback, split_entity_id, valid_entity_id
from homeassistant.exceptions import (
    ConditionErrorMessage,
    HomeAssistantError,
    ServiceValidationError,
    Unauthorized,
)
from homeassistant.helpers import config_validation as cv, entity_registry as er
from homeassistant.helpers.condition import Condition
from homeassistant.helpers.event import (
    async_track_point_in_utc_time,
    async_track_state_change_event,
)
from homeassistant.helpers.selector import (
    NumericThresholdMode,
    NumericThresholdSelector,
    NumericThresholdSelectorConfig,
)
from homeassistant.helpers.target import (
    TargetSelection,
    async_extract_excluded_entity_ids,
    async_extract_referenced_entity_ids,
    async_track_target_selector_state_change_event,
)
from homeassistant.helpers.trigger import Trigger
from homeassistant.util import dt as dt_util

from ...const import DOMAIN
from ...controls.target_watching import watchable_target
from ...controls.targets import async_permission_check
from .forecast import (
    PERIODS,
    QUESTIONS,
    UNITS,
    WINDOW_IN_THE_NEXT,
    WINDOW_PERIOD,
    Answer,
    Forecast,
    ask,
    next_change,
    no_entity,
    slot_values,
)
from .forecast_cache import async_use_forecast

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable, Mapping
    from datetime import datetime
    from typing import Unpack

    from homeassistant.core import CALLBACK_TYPE, HomeAssistant, ServiceCall, State
    from homeassistant.helpers.condition import ConditionCheckParams, ConditionConfig
    from homeassistant.helpers.target import TargetStateChangedData
    from homeassistant.helpers.trigger import (
        TriggerActionRunner,
        TriggerConfig,
        TriggerNotTriggeredReporter,
    )
    from homeassistant.helpers.typing import ConfigType

    from .forecast import Question
    from .forecast_cache import ForecastEntry

CONF_BEHAVIOR: Final = "behavior"
CONF_WINDOW: Final = "window"
CONF_AMOUNT: Final = "amount"
CONF_CHANCE: Final = "chance"
CONF_THRESHOLD: Final = "threshold"
CONF_DRY_FOR: Final = "dry_for"
CONF_VALUE: Final = "value"
CONF_TEMPERATURE: Final = "temperature"
CONF_WIND: Final = "wind"

# A trigger fires for each entity, for the first or once all of them; a
# condition passes for any or for all. The same words core's own use.
BEHAVIOR_EACH: Final = "each"
BEHAVIOR_FIRST: Final = "first"
BEHAVIOR_ALL: Final = "all"
BEHAVIOR_ANY: Final = "any"

# The numbers of a forecast slot Weather expected can ask about, by the key
# the forecast of Home Assistant gives them.
FORECAST_VALUES: Final = (
    "humidity",
    "cloud_coverage",
    "dew_point",
    "pressure",
    "apparent_temperature",
    "precipitation_probability",
)

TEMPERATURE_UNITS: Final = [UnitOfTemperature.CELSIUS, UnitOfTemperature.FAHRENHEIT]
WIND_UNITS: Final = [
    UnitOfSpeed.KILOMETERS_PER_HOUR,
    UnitOfSpeed.METERS_PER_SECOND,
    UnitOfSpeed.MILES_PER_HOUR,
    UnitOfSpeed.KNOTS,
    UnitOfSpeed.BEAUFORT,
]

_HUNDRED_PERCENT: Final = 100

# How long after a slot boundary or an edge a trigger looks again.
LOOK_JUST_AFTER: Final = timedelta(seconds=1)

# What the `choose` selector writes: the choice that is on, plus the value of
# every choice somebody filled in on the way there. Only the one that is on
# counts. By hand, people write just the one they mean.
ACTIVE_CHOICE: Final = "active_choice"

# The selector also takes a plain value and gives it to the choice that fits:
# a duration opens as In the next. The units are the ones it looks for.
DURATION_KEYS: Final = frozenset(
    {"days", "hours", "minutes", "seconds", "milliseconds"}
)


def _only_the_active_choice(value: Any) -> dict[str, Any]:
    """Return the window with only the choice that counts in it.

    The editor writes `{active_choice: period, in_the_next: {...}, period:
    tonight}`, keeping what was filled in for the other choice. By hand it
    is `{in_the_next: {hours: 3}}` or `{period: tonight}`, or just the plain
    value: `{hours: 3}` or `tonight`.
    """
    if value in PERIODS:
        return {WINDOW_PERIOD: value}

    if isinstance(value, dict) and value and set(value) <= DURATION_KEYS:
        return {WINDOW_IN_THE_NEXT: value}

    if not isinstance(value, dict):
        raise HomeAssistantError(
            translation_domain=DOMAIN,
            translation_key="forecast_window_missing",
        )

    active = value.get(ACTIVE_CHOICE)
    if active is None:
        return value
    if active not in (WINDOW_IN_THE_NEXT, WINDOW_PERIOD):
        raise HomeAssistantError(
            translation_domain=DOMAIN,
            translation_key="forecast_window_missing",
        )
    return {active: value.get(active)}


def _in_the_next(value: Any) -> timedelta:
    """Validate how far ahead In the next looks."""
    try:
        in_the_next = cv.positive_time_period(value)
    except vol.Invalid:
        in_the_next = None

    # The duration selector starts at zero, and looking ahead no time at all
    # is not a window.
    if not in_the_next:
        raise HomeAssistantError(
            translation_domain=DOMAIN,
            translation_key="forecast_window_in_the_next_empty",
        )
    return in_the_next


def window(value: Any) -> dict[str, Any]:
    """Validate the window, as the editor writes it or as written by hand.

    Refused with translated Home Assistant errors rather than plain invalids,
    so the editor names the fields the way the form does, not by their YAML
    keys. Both shapes come out bare, with only the choice that counts.
    """
    value = _only_the_active_choice(value)

    if set(value) == {WINDOW_IN_THE_NEXT}:
        return {WINDOW_IN_THE_NEXT: _in_the_next(value[WINDOW_IN_THE_NEXT])}

    if set(value) == {WINDOW_PERIOD}:
        if value[WINDOW_PERIOD] not in PERIODS:
            raise HomeAssistantError(
                translation_domain=DOMAIN,
                translation_key="forecast_window_period_empty",
            )
        return {WINDOW_PERIOD: str(value[WINDOW_PERIOD])}

    raise HomeAssistantError(
        translation_domain=DOMAIN,
        translation_key="forecast_window_missing",
    )


def threshold(units: list[str] | None = None) -> Callable[[Any], dict[str, Any]]:
    """Return the validator of a threshold: above, below, between or outside.

    Each bound is a number, or an entity whose state is read as a number.
    With units, a number says which one it is in, the way the editor writes
    it. Without, the number is in the weather entity's own unit.
    """
    config = NumericThresholdSelectorConfig(mode=NumericThresholdMode.IS)
    if units:
        config["unit_of_measurement"] = list(units)
    return NumericThresholdSelector(config)  # type: ignore[return-value]


def dry_for(value: Any) -> timedelta:
    """Validate how long the dry stretch has to last: some time at all."""
    duration = cv.positive_time_period(value)
    if not duration:
        message = "A dry stretch has to last some time"
        raise vol.Invalid(message)
    return duration


def is_weather(entity_id: str) -> bool:
    """Return whether an entity is a weather entity: only those forecast."""
    return split_entity_id(entity_id)[0] == WEATHER_DOMAIN


def _named_not_weather(target: ConfigType) -> list[str]:
    """Return the entities a target names outright that are not weather entities.

    An entity registry ID cannot tell its domain here: it is left to what
    the target picks up later.
    """
    return sorted(
        entity_id
        for entity_id in TargetSelection(target).entity_ids
        if valid_entity_id(entity_id) and not is_weather(entity_id)
    )


def weather_target(target: ConfigType) -> ConfigType:
    """Validate a target: an entity named outright must be a weather entity."""
    if not_weather := _named_not_weather(target):
        message = (
            "Weather expected only looks at weather entities, which have a "
            f"forecast: {', '.join(not_weather)} is not one"
        )
        raise vol.Invalid(message, path=[ATTR_ENTITY_ID])
    return target


def refuse_named_not_weather(target: ConfigType) -> None:
    """Refuse an action that names an entity outright that is not a weather entity."""
    if not_weather := _named_not_weather(target):
        raise ServiceValidationError(
            translation_domain=DOMAIN,
            translation_key="forecast_not_a_weather_entity",
            translation_placeholders={"entity_id": ", ".join(not_weather)},
        )


@callback
def _worth_asking(hass: HomeAssistant, entity_id: str) -> bool:
    """Return whether a weather entity picked up by a target is worth asking.

    One that is disabled has no forecast, and is no reason for a whole area
    to be not known. One named outright is always asked, and says why.
    """
    if not is_weather(entity_id):
        return False
    entry = er.async_get(hass).async_get(entity_id)
    return entry is None or entry.disabled_by is None


def weather_entity_filter(
    hass: HomeAssistant, target: ConfigType
) -> Callable[[set[str]], set[str]]:
    """Return the filter for the entities a target tracker follows: weather only."""
    named = set(TargetSelection(target).entity_ids)

    def _filter(entity_ids: set[str]) -> set[str]:
        return {
            entity_id
            for entity_id in entity_ids
            if entity_id in named or _worth_asking(hass, entity_id)
        }

    return _filter


async def async_readable_weather_targets(
    hass: HomeAssistant, call: ServiceCall
) -> set[str]:
    """Return the weather entities of an action's target the caller may read.

    Goes the way of the history actions: an entity named outright that the
    caller may not read refuses the call, one that only comes along with an
    area, a device or a label is left out. A named entity that is not a
    weather entity refuses the call too.
    """
    refuse_named_not_weather(call.data)

    if call.data.get(ATTR_ENTITY_ID) == ENTITY_MATCH_ALL:
        named: set[str] = set()
        # All can come with an exclude block too: the other targets get it
        # applied by the helper, all does not.
        picked_up = set(
            hass.states.async_entity_ids(WEATHER_DOMAIN)
        ) - async_extract_excluded_entity_ids(
            hass, TargetSelection(call.data), expand_group=False
        )
    else:
        selection = TargetSelection(call.data)
        selected = async_extract_referenced_entity_ids(
            hass, selection, expand_group=False
        )
        named = selected.referenced & set(selection.entity_ids)
        picked_up = (selected.referenced | selected.indirectly_referenced) - named
    picked_up = {entity_id for entity_id in picked_up if _worth_asking(hass, entity_id)}

    if (may_read := await async_permission_check(hass, call)) is None:
        return named | picked_up

    for entity_id in sorted(named):
        if not may_read(entity_id, POLICY_READ):
            raise Unauthorized(
                context=call.context,
                entity_id=entity_id,
                permission=POLICY_READ,
            )

    return named | {
        entity_id for entity_id in picked_up if may_read(entity_id, POLICY_READ)
    }


WINDOW_OPTIONS: Final = {vol.Required(CONF_WINDOW): window}

RAIN_OPTIONS: Final = {
    **WINDOW_OPTIONS,
    vol.Optional(CONF_AMOUNT): vol.All(vol.Coerce(float), vol.Range(min=0)),
    vol.Optional(CONF_CHANCE): vol.All(
        vol.Coerce(float), vol.Range(min=0, max=_HUNDRED_PERCENT)
    ),
}
TEMPERATURE_OPTIONS: Final = {
    **WINDOW_OPTIONS,
    vol.Required(CONF_THRESHOLD): threshold(TEMPERATURE_UNITS),
}
WIND_OPTIONS: Final = {
    **WINDOW_OPTIONS,
    vol.Required(CONF_THRESHOLD): threshold(WIND_UNITS),
}
UV_OPTIONS: Final = {
    **WINDOW_OPTIONS,
    vol.Required(CONF_THRESHOLD): threshold(),
}
DRY_OPTIONS: Final = {
    **WINDOW_OPTIONS,
    vol.Required(CONF_DRY_FOR): dry_for,
}
WEATHER_OPTIONS: Final = {
    **WINDOW_OPTIONS,
    vol.Required(CONF_VALUE): vol.In(FORECAST_VALUES),
    vol.Required(CONF_THRESHOLD): threshold(),
}


class ForecastConditionError(ConditionErrorMessage):
    """A forecast condition that cannot answer, in the words of the reason."""

    def __init__(
        self, condition: str, error: HomeAssistantError, entity_id: str | None = None
    ) -> None:
        """Initialize the error, keeping what it was translated from."""
        message = str(error) if entity_id is None else f"{entity_id}: {error}"
        super().__init__(condition, message)
        self.translation_domain = error.translation_domain
        self.translation_key = error.translation_key
        self.translation_placeholders = error.translation_placeholders


def _schema(behaviors: list[str], default: str, options: dict[Any, Any]) -> vol.Schema:
    """Return the schema of a forecast trigger or condition."""
    return vol.Schema(
        {
            vol.Required(CONF_TARGET): vol.All(watchable_target, weather_target),
            vol.Required(CONF_OPTIONS): {
                vol.Optional(CONF_BEHAVIOR, default=default): vol.In(behaviors),
                **options,
            },
        }
    )


def _threshold_entities(options: Mapping[str, Any]) -> set[str]:
    """Return the entities a threshold reads its bounds from."""
    config = options.get(CONF_THRESHOLD) or {}
    bounds = (config.get(key) or {} for key in ("value", "value_min", "value_max"))
    return {bound["entity"] for bound in bounds if "entity" in bound}


class TargetForecasts:  # pylint: disable=too-many-instance-attributes
    """The forecasts of the weather entities a target covers, followed as it moves.

    Each weather entity answers from its own shared forecast, see
    `forecast_cache.py`. Entities that join or leave later, through their
    area, device or labels, are followed.
    """

    def __init__(
        self,
        hass: HomeAssistant,
        target: ConfigType,
        *,
        on_change: Callable[[], None] | None = None,
        wait: bool = False,
    ) -> None:
        """Initialize the forecasts of a target."""
        self._hass = hass
        self._target = target
        self._on_change = on_change
        self._wait = wait
        self._entries: dict[str, ForecastEntry] = {}
        self._releases: dict[str, list[CALLBACK_TYPE]] = {}
        self._stop_following: CALLBACK_TYPE | None = None
        self._gone = False

    @property
    def entity_ids(self) -> list[str]:
        """Return the weather entities the target covers now, in order."""
        return sorted(self._entries)

    async def async_setup(self) -> None:
        """Follow the weather entities of the target, each with its forecast."""
        self._stop_following = await async_track_target_selector_state_change_event(
            self._hass,
            self._target,
            _ignore_state_change,
            weather_entity_filter(self._hass, self._target),
            self._async_entities_changed,
        )

    async def _async_entities_changed(
        self,
        added: set[str],
        removed: set[str],
        _states: Mapping[str, State | None],
    ) -> None:
        """Get the forecast of entities that joined, let go of those that left.

        A condition waits a while for the first forecast of the entities
        there at setup. One that joins later is not known until it is in.
        """
        for entity_id in removed:
            self._async_let_go(entity_id)

        joined: list[ForecastEntry] = []
        for entity_id in added - set(self._entries):
            entry, release = async_use_forecast(self._hass, entity_id)
            self._entries[entity_id] = entry
            self._releases[entity_id] = [release]
            if self._on_change is not None:
                self._releases[entity_id].append(entry.async_listen(self._on_change))
            joined.append(entry)

        if self._wait:
            await asyncio.gather(*(entry.async_wait_for_first() for entry in joined))
        if not self._gone and self._on_change is not None:
            self._on_change()

    @callback
    def _async_let_go(self, entity_id: str) -> None:
        """Let go of the forecast of one weather entity."""
        self._entries.pop(entity_id, None)
        for release in self._releases.pop(entity_id, []):
            release()

    @callback
    def async_unload(self) -> None:
        """Stop following the target, and let go of every forecast."""
        self._gone = True
        if self._stop_following is not None:
            self._stop_following()
            self._stop_following = None
        for entity_id in list(self._entries):
            self._async_let_go(entity_id)

    @callback
    def async_forecast(self, entity_id: str) -> Forecast:
        """Return the forecast of one weather entity, or raise why there is none."""
        if (entry := self._entries.get(entity_id)) is None:
            raise no_entity()
        return entry.async_forecast()


@callback
def _ignore_state_change(_data: TargetStateChangedData) -> None:
    """Let a state change pass: the forecasts keep up by themselves."""


class ForecastCondition(Condition):
    """The shape every Weather expected condition shares.

    Each one asks one question of the forecast of the weather entities in
    its target, within the window. It answers from the forecasts in memory,
    fetched when it is set up: a condition is checked without waiting, so
    it never asks the weather entity then.

    Any and all combine in three values, the way the History conditions
    do: one entity expecting it settles any, one not expecting it settles
    all. Only when none settles it and one is not known, the condition
    raises, naming that one: not knowing never turns into a yes or a no.
    """

    condition: ClassVar[str]
    options_schema: ClassVar[dict[Any, Any]]
    # Only looks at the forecast, never at the run it is in.
    needs_run_context = False

    @classmethod
    async def async_validate_config(
        cls,
        hass: HomeAssistant,  # noqa: ARG003
        config: ConfigType,
    ) -> ConfigType:
        """Validate the condition config."""
        schema = _schema([BEHAVIOR_ANY, BEHAVIOR_ALL], BEHAVIOR_ANY, cls.options_schema)
        return schema(config)  # type: ignore[no-any-return]

    def __init__(self, hass: HomeAssistant, config: ConditionConfig) -> None:
        """Initialize the condition."""
        super().__init__(hass, config)
        self._options: dict[str, Any] = config.options or {}
        self._all = self._options.get(CONF_BEHAVIOR, BEHAVIOR_ANY) == BEHAVIOR_ALL
        self._forecasts = TargetForecasts(hass, config.target or {}, wait=True)

    async def _async_setup(self) -> None:
        """Follow the weather entities of the target, each with its forecast."""
        await self._forecasts.async_setup()

    def _async_unload(self) -> None:
        """Let go of every forecast."""
        self._forecasts.async_unload()

    def _async_check(self, **kwargs: Unpack[ConditionCheckParams]) -> bool:  # noqa: ARG002
        """Answer from the forecasts in memory, or raise when that cannot be known."""
        condition = f"{DOMAIN}.{self.condition}"

        # A threshold without a number leaves every entity not known.
        try:
            question = QUESTIONS[self.condition](self._hass, self._options)
        except HomeAssistantError as err:
            raise ForecastConditionError(condition, err) from err

        now = dt_util.utcnow()
        entity_ids = self._forecasts.entity_ids
        not_known_yet: tuple[str, HomeAssistantError] | None = None

        for entity_id in entity_ids:
            try:
                answer = ask(
                    question,
                    self._forecasts.async_forecast(entity_id),
                    self._options[CONF_WINDOW],
                    now,
                )
            except HomeAssistantError as err:
                not_known_yet = not_known_yet or (entity_id, err)
                continue
            # One expecting it settles any, one not expecting it settles all.
            if answer.expected != self._all:
                return answer.expected

        if not_known_yet is not None:
            entity_id, err = not_known_yet
            raise ForecastConditionError(condition, err, entity_id)

        # Nothing to ask is not a yes, whatever all makes of an empty list.
        return bool(entity_ids) and self._all


def _edge(*, previous: bool | None, answer: bool | None) -> tuple[bool | None, bool]:
    """Return what to remember, and whether to fire.

    Fires from a known no to a known yes. The first answer is where it
    starts from and never fires. Not known changes nothing: it does not
    fire, and it does not get ready to fire again either.
    """
    if answer is None:
        return previous, False
    return answer, previous is False and answer


def _any_of(answers: Iterable[Answer | None]) -> bool | None:
    """Return whether one expects it, in three values."""
    expected = [None if answer is None else answer.expected for answer in answers]
    if True in expected:
        return True
    if None in expected or not expected:
        return None
    return False


def _all_of(answers: Iterable[Answer | None]) -> bool | None:
    """Return whether all expect it, in three values."""
    expected = [None if answer is None else answer.expected for answer in answers]
    if False in expected:
        return False
    if None in expected or not expected:
        return None
    return True


# One attached trigger has one thing to do: look again.
class _ForecastWatch:  # pylint: disable=too-many-instance-attributes,too-few-public-methods
    """One attached Weather expected trigger: what it remembers, and when it looks.

    It looks when a forecast comes in, when its target moves, when a
    threshold entity changes, and at the next moment time alone can change
    the answer: a slot boundary, or a period moving on. One timer, no
    polling.
    """

    def __init__(
        self,
        hass: HomeAssistant,
        trigger: str,
        options: dict[str, Any],
        target: ConfigType,
        run_action: TriggerActionRunner,
    ) -> None:
        """Initialize the watch."""
        self._hass = hass
        self._trigger = trigger
        self._options = options
        self._run_action = run_action
        self._behavior: str = options.get(CONF_BEHAVIOR, BEHAVIOR_EACH)
        self._forecasts = TargetForecasts(hass, target, on_change=self._async_look)
        # Per entity for each, for the target as a whole for first and all.
        self._previous: dict[str, bool | None] = {}
        self._previous_together: bool | None = None
        self._cancel_timer: CALLBACK_TYPE | None = None
        self._stop_following_thresholds: CALLBACK_TYPE | None = None
        self._gone = False

    async def async_setup(self) -> CALLBACK_TYPE:
        """Start watching; returns what stops it."""
        if entities := _threshold_entities(self._options):
            self._stop_following_thresholds = async_track_state_change_event(
                self._hass, list(entities), self._async_threshold_changed
            )
        await self._forecasts.async_setup()
        return self._async_stop

    @callback
    def _async_stop(self) -> None:
        """Stop watching."""
        self._gone = True
        self._forecasts.async_unload()
        if self._stop_following_thresholds is not None:
            self._stop_following_thresholds()
            self._stop_following_thresholds = None
        if self._cancel_timer is not None:
            self._cancel_timer()
            self._cancel_timer = None

    @callback
    def _async_threshold_changed(self, _event: Any) -> None:
        """Look again: the threshold moved."""
        self._async_look()

    @callback
    def _async_time_moved(self, _now: datetime) -> None:
        """Look again: the window moved past a slot boundary or an edge."""
        self._cancel_timer = None
        self._async_look()

    @callback
    def _async_look(self) -> None:
        """Ask every weather entity, fire on the edges, and plan the next look."""
        if self._gone:
            return

        now = dt_util.utcnow()
        answers, forecasts = self._async_answers(now)

        if self._behavior == BEHAVIOR_EACH:
            self._async_each(answers, forecasts)
        else:
            self._async_together(answers, forecasts)

        self._async_plan_next_look(forecasts, now)

    def _async_answers(
        self, now: datetime
    ) -> tuple[dict[str, Answer | None], dict[str, Forecast]]:
        """Return the answer of each entity, None for not known, and its forecast."""
        answers: dict[str, Answer | None] = {}
        forecasts: dict[str, Forecast] = {}

        # A threshold without a number leaves every entity not known.
        question: Question | None
        try:
            question = QUESTIONS[self._trigger](self._hass, self._options)
        except HomeAssistantError:
            question = None

        for entity_id in self._forecasts.entity_ids:
            answers[entity_id] = None
            try:
                forecasts[entity_id] = self._forecasts.async_forecast(entity_id)
                if question is not None:
                    answers[entity_id] = ask(
                        question,
                        forecasts[entity_id],
                        self._options[CONF_WINDOW],
                        now,
                    )
            except HomeAssistantError:
                continue
        return answers, forecasts

    @callback
    def _async_each(
        self, answers: dict[str, Answer | None], forecasts: dict[str, Forecast]
    ) -> None:
        """Fire for each entity that starts to expect it."""
        # One that left the target starts over when it comes back.
        for entity_id in set(self._previous) - set(answers):
            del self._previous[entity_id]

        for entity_id, answer in answers.items():
            expected = None if answer is None else answer.expected
            self._previous[entity_id], fire = _edge(
                previous=self._previous.get(entity_id), answer=expected
            )
            if fire and answer is not None:
                self._async_fire(entity_id, answer, forecasts[entity_id])

    @callback
    def _async_together(
        self, answers: dict[str, Answer | None], forecasts: dict[str, Forecast]
    ) -> None:
        """Fire when the first starts to expect it, or once all of them do."""
        if self._behavior == BEHAVIOR_FIRST:
            together = _any_of(answers.values())
        else:
            together = _all_of(answers.values())

        self._previous_together, fire = _edge(
            previous=self._previous_together, answer=together
        )
        if not fire:
            return

        # The one expecting it soonest speaks for the target.
        expecting = sorted(
            (answer.at, entity_id)
            for entity_id, answer in answers.items()
            if answer is not None and answer.expected and answer.at is not None
        )
        if expecting:
            _, entity_id = expecting[0]
            self._async_fire(entity_id, answers[entity_id], forecasts[entity_id])  # type: ignore[arg-type]

    @callback
    def _async_fire(self, entity_id: str, answer: Answer, forecast: Forecast) -> None:
        """Run the actions, with the slot that answered."""
        values = slot_values(answer.slot) if answer.slot is not None else {}
        payload: dict[str, Any] = {
            **values,
            "entity_id": entity_id,
            "expected_at": dt_util.as_local(answer.at) if answer.at else None,
            "forecast_type": forecast.forecast_type,
            "units": {
                unit.removesuffix("_unit"): forecast.units.get(unit) for unit in UNITS
            },
        }
        if answer.end is not None:
            payload["expected_until"] = dt_util.as_local(answer.end)

        name = self._trigger.replace("_", " ")
        self._run_action(payload, f"{name} by the forecast of {entity_id}")

    @callback
    def _async_plan_next_look(
        self, forecasts: Mapping[str, Forecast], now: datetime
    ) -> None:
        """Look again at the next moment time alone can change an answer."""
        if self._cancel_timer is not None:
            self._cancel_timer()
            self._cancel_timer = None

        window_config = self._options[CONF_WINDOW]
        stretch = self._options.get(CONF_DRY_FOR)
        moments = [
            moment
            for forecast in [*forecasts.values(), None]
            if (moment := next_change(forecast, window_config, now, stretch=stretch))
            is not None
        ]
        if moments:
            # A moment later: a slot that reaches the far end of the window
            # only overlaps it right after, not at the very moment.
            self._cancel_timer = async_track_point_in_utc_time(
                self._hass, self._async_time_moved, min(moments) + LOOK_JUST_AFTER
            )


class ForecastTrigger(Trigger):
    """The shape every Weather expected trigger shares.

    Fires when the forecast of a weather entity in its target starts to say
    yes, within the window: from a known no to a known yes. The first answer
    after it attaches is where it starts from, and does not fire. Not known
    never fires, and never gets it ready to fire again: only a known no does.
    """

    trigger: ClassVar[str]
    options_schema: ClassVar[dict[Any, Any]]

    @classmethod
    async def async_validate_config(
        cls,
        hass: HomeAssistant,  # noqa: ARG003
        config: ConfigType,
    ) -> ConfigType:
        """Validate the trigger config."""
        schema = _schema(
            [BEHAVIOR_EACH, BEHAVIOR_FIRST, BEHAVIOR_ALL],
            BEHAVIOR_EACH,
            cls.options_schema,
        )
        return schema(config)  # type: ignore[no-any-return]

    def __init__(self, hass: HomeAssistant, config: TriggerConfig) -> None:
        """Initialize the trigger."""
        super().__init__(hass, config)
        self._options: dict[str, Any] = config.options or {}
        self._target: ConfigType = config.target or {}

    async def async_attach_runner(
        self,
        run_action: TriggerActionRunner,
        did_not_trigger: TriggerNotTriggeredReporter | None = None,  # noqa: ARG002
    ) -> CALLBACK_TYPE:
        """Attach the trigger to an action runner."""
        watch = _ForecastWatch(
            self._hass, self.trigger, self._options, self._target, run_action
        )
        return await watch.async_setup()
