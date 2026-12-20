"""Spook - Your homie."""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, Any

import voluptuous as vol

from homeassistant.const import CONF_OPTIONS, CONF_TARGET
from homeassistant.core import callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.condition import Condition
from homeassistant.helpers.target import (
    async_track_target_selector_state_change_event,
)
from homeassistant.util import dt as dt_util

from ....const import DOMAIN
from ....controls.target_watching import watchable_target
from ....recorder_database.history import HistoryNotKnownError
from ....recorder_database.value_history import (
    COMPARED_TO,
    STATISTICS,
    statistic_of,
)
from ....recorder_database.value_history_cache import async_use_value_history
from ..history_forms import (
    BEHAVIOR_ALL,
    BEHAVIOR_ANY,
    CONF_BEHAVIOR,
    CONF_WINDOW,
    HistoryConditionError,
    history_entity_filter,
    window,
)
from ..value_history_forms import (
    CONF_COMPARED_TO,
    CONF_STATISTIC,
    CONF_THRESHOLD,
    is_sensor,
    passes_threshold,
    sensors_target,
    threshold,
    threshold_bounds,
)

if TYPE_CHECKING:
    from collections.abc import Callable, Mapping
    from datetime import datetime
    from typing import Unpack

    from homeassistant.core import CALLBACK_TYPE, HomeAssistant, State
    from homeassistant.helpers.condition import ConditionCheckParams, ConditionConfig
    from homeassistant.helpers.target import TargetStateChangedData
    from homeassistant.helpers.typing import ConfigType

    from ....recorder_database.value_history_cache import ValueHistoryEntry

_CONDITION_SCHEMA = vol.Schema(
    {
        vol.Required(CONF_TARGET): vol.All(watchable_target, sensors_target),
        vol.Required(CONF_OPTIONS): {
            vol.Optional(CONF_BEHAVIOR, default=BEHAVIOR_ANY): vol.In(
                [BEHAVIOR_ANY, BEHAVIOR_ALL]
            ),
            vol.Required(CONF_STATISTIC): vol.In(STATISTICS),
            vol.Required(CONF_WINDOW): window,
            vol.Optional(CONF_COMPARED_TO): vol.In(COMPARED_TO),
            vol.Required(CONF_THRESHOLD): threshold,
        },
    }
)


class SpookCondition(Condition):  # pylint: disable=too-many-instance-attributes
    """Spook condition: a number from the history of sensors, against a threshold.

    The highest, lowest, average or usage of a window, from the long-term
    statistics, or how much it differs from an earlier window. Each sensor
    of the target answers from numbers kept in memory, read when it joins
    the target: a condition is checked without waiting, so it never asks
    the recorder then.

    Any and all combine in three values, the way the History conditions
    do (see `HistoryCondition`): one sensor passing settles any, one
    failing settles all. Only when none settles it and one is not known,
    the condition raises, naming that one.
    """

    condition = "value_history"
    # Only looks at the history of its entities, never at the run it is in.
    needs_run_context = False

    @classmethod
    async def async_validate_config(
        cls,
        hass: HomeAssistant,  # noqa: ARG003
        config: ConfigType,
    ) -> ConfigType:
        """Validate the condition config."""
        return _CONDITION_SCHEMA(config)  # type: ignore[no-any-return]

    def __init__(self, hass: HomeAssistant, config: ConditionConfig) -> None:
        """Initialize the condition."""
        super().__init__(hass, config)
        self._options: dict[str, Any] = config.options or {}
        self._target: ConfigType = config.target or {}
        self._statistic: str = self._options[CONF_STATISTIC]
        self._threshold: dict[str, Any] = self._options[CONF_THRESHOLD]
        self._all = self._options.get(CONF_BEHAVIOR, BEHAVIOR_ANY) == BEHAVIOR_ALL
        # The entities the target covers now, and what each of them has.
        self._entity_ids: set[str] = set()
        self._entries: dict[str, ValueHistoryEntry] = {}
        self._releases: dict[str, CALLBACK_TYPE] = {}
        self._errors: dict[str, HomeAssistantError] = {}
        self._stop_following: CALLBACK_TYPE | None = None
        self._gone = False

    async def _async_setup(self) -> None:
        """Follow the sensors of the target, each with its numbers."""
        self._stop_following = await async_track_target_selector_state_change_event(
            self._hass,
            self._target,
            _ignore_state_change,
            self._sensors_filter(),
            self._async_entities_changed,
        )

    def _sensors_filter(self) -> Callable[[set[str]], set[str]]:
        """Return the filter of the entities to follow: only the sensors.

        A light in an area with a thermometer has no statistics, and would
        leave the whole condition not known.
        """
        history_filter = history_entity_filter(self._hass, self._target)

        def _filter(entity_ids: set[str]) -> set[str]:
            return {
                entity_id
                for entity_id in history_filter(entity_ids)
                if is_sensor(entity_id)
            }

        return _filter

    async def _async_entities_changed(
        self,
        added: set[str],
        removed: set[str],
        _states: Mapping[str, State | None],
    ) -> None:
        """Read the numbers of sensors that joined, let go of those that left.

        Awaited for the sensors there at setup, so they are read by then.
        One that joins later is not known until its numbers are in.
        """
        self._entity_ids = (self._entity_ids | added) - removed
        for entity_id in removed:
            self._async_let_go(entity_id)
        await asyncio.gather(*(self._async_use(entity_id) for entity_id in added))

    async def _async_use(self, entity_id: str) -> None:
        """Get the shared numbers of one sensor."""
        try:
            entry, release = await async_use_value_history(
                self._hass,
                entity_id,
                self._options[CONF_WINDOW],
                self._options.get(CONF_COMPARED_TO),
            )
        except HistoryNotKnownError as err:
            self._errors[entity_id] = err
            return

        # Left again while it was read, or already had: not needed twice.
        if (
            self._gone
            or entity_id not in self._entity_ids
            or entity_id in self._releases
        ):
            release()
            return
        self._entries[entity_id] = entry
        self._releases[entity_id] = release

    @callback
    def _async_let_go(self, entity_id: str) -> None:
        """Let go of the numbers of one sensor."""
        self._entries.pop(entity_id, None)
        self._errors.pop(entity_id, None)
        if (release := self._releases.pop(entity_id, None)) is not None:
            release()

    def _async_unload(self) -> None:
        """Stop following the target, and let go of all numbers."""
        self._gone = True
        if self._stop_following is not None:
            self._stop_following()
            self._stop_following = None
        for entity_id in list(self._releases):
            self._async_let_go(entity_id)
        self._entity_ids = set()

    def _async_check(self, **kwargs: Unpack[ConditionCheckParams]) -> bool:  # noqa: ARG002
        """Answer from the numbers in memory, or raise when that cannot be known."""
        condition = f"{DOMAIN}.{self.condition}"

        # A threshold without a number leaves every sensor not known.
        try:
            bounds = threshold_bounds(self._hass, self._threshold)
        except HomeAssistantError as err:
            raise HistoryConditionError(condition, err) from err

        now = dt_util.utcnow()
        not_known: tuple[str, HomeAssistantError] | None = None

        for entity_id in sorted(self._entity_ids):
            try:
                number = self._async_number(entity_id, now)
            except HomeAssistantError as err:
                not_known = not_known or (entity_id, err)
                continue
            passed = passes_threshold(self._threshold, number, bounds)
            # One passing settles any, one failing settles all.
            if passed != self._all:
                return passed

        if not_known is not None:
            entity_id, err = not_known
            raise HistoryConditionError(condition, err, entity_id)

        # Nothing to ask is not a yes, whatever all makes of an empty list.
        return bool(self._entity_ids) and self._all

    def _async_number(self, entity_id: str, now: datetime) -> float:
        """Return the number of one sensor to check, or raise why it is not known."""
        if (err := self._errors.get(entity_id)) is not None:
            raise err
        if (entry := self._entries.get(entity_id)) is None:
            raise HistoryNotKnownError(
                translation_domain=DOMAIN, translation_key="value_history_not_yet"
            )
        return statistic_of(entry.async_answer(now), self._statistic, entity_id)


@callback
def _ignore_state_change(_data: TargetStateChangedData) -> None:
    """Let a state change pass: the numbers follow the statistics, not states."""
