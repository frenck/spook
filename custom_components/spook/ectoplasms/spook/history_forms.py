"""Spook - Your homie.

The forms of the history conditions and the history action: the fields,
the window and how it is validated, and what the conditions share. The
history itself is read in `recorder_database/history.py`.
"""

from __future__ import annotations

from abc import abstractmethod
from typing import TYPE_CHECKING, Any, ClassVar

import voluptuous as vol

from homeassistant.const import CONF_OPTIONS
from homeassistant.core import callback
from homeassistant.exceptions import ConditionErrorMessage, HomeAssistantError
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.condition import Condition
from homeassistant.helpers.event import async_track_state_change_event
from homeassistant.helpers.recorder import get_instance
from homeassistant.util import dt as dt_util

from ...const import DOMAIN
from ...recorder_database.history import (
    PERIOD_REACH,
    WINDOW_IN_THE_LAST,
    WINDOW_PERIOD,
    Answers,
    Change,
    HistoryNotKnownError,
    answer,
    async_recorder_known_from,
    check_known,
    window_bounds,
    window_reach,
)
from ...recorder_database.history_buffer import async_use_history_buffer

if TYPE_CHECKING:
    from collections.abc import Callable
    from datetime import datetime, timedelta
    from typing import Unpack

    from homeassistant.core import CALLBACK_TYPE, Event, HomeAssistant
    from homeassistant.helpers.condition import ConditionCheckParams, ConditionConfig
    from homeassistant.helpers.event import EventStateChangedData
    from homeassistant.helpers.typing import ConfigType

    from ...recorder_database.history_buffer import HistoryBuffer

CONF_ENTITY = "entity"
CONF_STATE = "state"
CONF_WINDOW = "window"
CONF_COMPARISON = "comparison"
CONF_DURATION = "duration"
CONF_TIMES = "times"
CONF_HOW_LONG_AGO = "how_long_ago"

PERIODS = tuple(PERIOD_REACH)

# What the `choose` selector writes: the choice that is on, plus the value of
# every choice somebody filled in on the way there. Only the one that is on
# counts. By hand, people write just the one they mean.
ACTIVE_CHOICE = "active_choice"

# The selector also takes a plain value and gives it to the choice that fits:
# a duration opens as In the last. The units are the ones it looks for.
DURATION_KEYS = frozenset({"days", "hours", "minutes", "seconds", "milliseconds"})


def _only_the_active_choice(value: Any) -> dict[str, Any]:
    """Return the window with only the choice that counts in it.

    The editor writes `{active_choice: period, in_the_last: {...}, period:
    this_month}`, keeping what was filled in for the other choice. By hand it
    is `{in_the_last: {days: 3}}` or `{period: this_month}`, or just the plain
    value: `{days: 3}` or `this_month`.
    """
    if value in PERIODS:
        return {WINDOW_PERIOD: value}

    if isinstance(value, dict) and value and set(value) <= DURATION_KEYS:
        return {WINDOW_IN_THE_LAST: value}

    if not isinstance(value, dict):
        raise HomeAssistantError(
            translation_domain=DOMAIN,
            translation_key="history_window_missing",
        )

    active = value.get(ACTIVE_CHOICE)
    if active is None:
        return value
    if active not in (WINDOW_IN_THE_LAST, WINDOW_PERIOD):
        raise HomeAssistantError(
            translation_domain=DOMAIN,
            translation_key="history_window_missing",
        )
    return {active: value.get(active)}


def _in_the_last(value: Any) -> timedelta:
    """Validate how far back In the last looks."""
    try:
        in_the_last = cv.positive_time_period(value)
    except vol.Invalid:
        in_the_last = None

    # The duration selector starts at zero, and looking back no time at all
    # is not a window.
    if not in_the_last:
        raise HomeAssistantError(
            translation_domain=DOMAIN,
            translation_key="history_window_in_the_last_empty",
        )
    return in_the_last


def _period(value: Any) -> str:
    """Validate the calendar period."""
    if value not in PERIODS:
        raise HomeAssistantError(
            translation_domain=DOMAIN,
            translation_key="history_window_period_empty",
        )
    return str(value)


def window(value: Any) -> dict[str, Any]:
    """Validate the window, as the editor writes it or as written by hand.

    Refused with translated Home Assistant errors rather than plain invalids,
    so the editor names the fields the way the form does, not by their YAML
    keys. Both shapes come out bare, with only the choice that counts.
    """
    value = _only_the_active_choice(value)

    if set(value) == {WINDOW_IN_THE_LAST}:
        return {WINDOW_IN_THE_LAST: _in_the_last(value[WINDOW_IN_THE_LAST])}
    if set(value) == {WINDOW_PERIOD}:
        return {WINDOW_PERIOD: _period(value[WINDOW_PERIOD])}

    raise HomeAssistantError(
        translation_domain=DOMAIN,
        translation_key="history_window_missing",
    )


class HistoryConditionError(ConditionErrorMessage):
    """A history condition that cannot answer, in the words of the reason."""

    def __init__(self, condition: str, error: HomeAssistantError) -> None:
        """Initialize the error, keeping what it was translated from."""
        super().__init__(condition, str(error))
        self.translation_domain = error.translation_domain
        self.translation_key = error.translation_key
        self.translation_placeholders = error.translation_placeholders


class HistoryCondition(Condition):
    """The shape every history condition shares.

    Answers from the shared buffer of its entity, loaded when it is set up:
    a condition is checked without waiting, so it never asks the recorder
    then. When the answer cannot be known, it raises instead of saying no.
    """

    condition: ClassVar[str]
    options_schema: ClassVar[Any]

    @classmethod
    async def async_validate_config(
        cls,
        hass: HomeAssistant,  # noqa: ARG003
        config: ConfigType,
    ) -> ConfigType:
        """Validate the condition config."""
        schema = vol.Schema({vol.Required(CONF_OPTIONS): cls.options_schema})
        return schema(config)  # type: ignore[no-any-return]

    def __init__(self, hass: HomeAssistant, config: ConditionConfig) -> None:
        """Initialize the condition."""
        super().__init__(hass, config)
        self._options: dict[str, Any] = config.options or {}
        self._entity_id: str = self._options[CONF_ENTITY]
        self._state: str = self._options[CONF_STATE]
        self._buffer: HistoryBuffer | None = None
        self._release: CALLBACK_TYPE | None = None
        self._setup_error: HomeAssistantError | None = None

    def _reach(self) -> timedelta:
        """Return how far back this condition looks, at most."""
        return window_reach(self._options[CONF_WINDOW])

    def _window(self, now: datetime) -> tuple[datetime, datetime]:
        """Return the window this condition looks at, now."""
        return window_bounds(self._options[CONF_WINDOW], now)

    def _answer(
        self, changes: list[Change], start: datetime, end: datetime, now: datetime
    ) -> Answers:
        """Answer for the window; one that is over leaves its end to the next."""
        return answer(changes, self._state, start, end, until_now=end >= now)

    @abstractmethod
    def _decide(self, answers: Answers, now: datetime) -> bool:
        """Return whether the answers pass this condition."""

    async def _async_setup(self) -> None:
        """Get the history of the entity in, and keep up with it."""
        try:
            self._buffer, self._release = await async_use_history_buffer(
                self._hass, self._entity_id, self._reach()
            )
        except HistoryNotKnownError as err:
            self._setup_error = err

    def _async_unload(self) -> None:
        """Let go of the history."""
        if self._release is not None:
            self._release()
            self._release = None
        self._buffer = None

    async def _async_track_changes(self, action: Callable[[], None]) -> CALLBACK_TYPE:
        """Ask again when the entity changes; time moves it too, so poll as well."""

        @callback
        def _async_changed(_event: Event[EventStateChangedData]) -> None:
            action()

        return async_track_state_change_event(
            self._hass, [self._entity_id], _async_changed
        )

    def _async_check(self, **kwargs: Unpack[ConditionCheckParams]) -> bool:  # noqa: ARG002
        """Answer from the buffer, or raise when that cannot be known."""
        try:
            if self._setup_error is not None:
                raise self._setup_error
            if self._buffer is None:
                raise HistoryNotKnownError(
                    translation_domain=DOMAIN, translation_key="history_loading"
                )

            changes, buffer_known_from = self._buffer.async_changes()
            now = dt_util.utcnow()
            start, end = self._window(now)
            check_known(
                start,
                max(buffer_known_from, async_recorder_known_from(self._hass, now)),
                keep_days=get_instance(self._hass).keep_days,
                now=now,
            )
            answers = self._answer(changes, start, end, now)
        except HomeAssistantError as err:
            condition = f"{DOMAIN}.{self.condition}"
            raise HistoryConditionError(condition, err) from err

        return self._decide(answers, now)
