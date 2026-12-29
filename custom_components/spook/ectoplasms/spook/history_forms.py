"""Spook - Your homie.

The forms of the history conditions and the history action: the fields,
the window and how it is validated, and what the conditions share. The
history itself is read in `recorder_database/history.py`.
"""

from __future__ import annotations

from abc import abstractmethod
import asyncio
from typing import TYPE_CHECKING, Any, ClassVar

import voluptuous as vol

from homeassistant.auth.permissions.const import POLICY_READ
from homeassistant.const import (
    ATTR_ENTITY_ID,
    CONF_OPTIONS,
    CONF_TARGET,
    ENTITY_MATCH_ALL,
)
from homeassistant.core import callback
from homeassistant.exceptions import (
    ConditionErrorMessage,
    HomeAssistantError,
    ServiceValidationError,
    Unauthorized,
)
from homeassistant.helpers import config_validation as cv, entity_registry as er
from homeassistant.helpers.condition import Condition
from homeassistant.helpers.recorder import DATA_INSTANCE, get_instance
from homeassistant.helpers.target import (
    TargetSelection,
    async_extract_referenced_entity_ids,
    async_track_target_selector_state_change_event,
)
from homeassistant.util import dt as dt_util

from ...const import DOMAIN
from ...controls.target_watching import watchable_target
from ...controls.targets import async_permission_check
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
    from collections.abc import Callable, Mapping
    from datetime import datetime, timedelta
    from typing import Unpack

    from homeassistant.core import CALLBACK_TYPE, HomeAssistant, ServiceCall, State
    from homeassistant.helpers.condition import ConditionCheckParams, ConditionConfig
    from homeassistant.helpers.target import TargetStateChangedData
    from homeassistant.helpers.typing import ConfigType

    from ...recorder_database.history_buffer import HistoryBuffer

CONF_BEHAVIOR = "behavior"
BEHAVIOR_ANY = "any"
BEHAVIOR_ALL = "all"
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

    def __init__(
        self, condition: str, error: HomeAssistantError, entity_id: str | None = None
    ) -> None:
        """Initialize the error, keeping what it was translated from."""
        message = str(error) if entity_id is None else f"{entity_id}: {error}"
        super().__init__(condition, message)
        self.translation_domain = error.translation_domain
        self.translation_key = error.translation_key
        self.translation_placeholders = error.translation_placeholders


@callback
def async_worth_asking(hass: HomeAssistant, entity_id: str) -> bool:
    """Return whether an entity picked up by a target has history to tell.

    One that comes along with a device, an area, a floor or a label is left
    out when it is disabled, or when the recorder does not keep it: neither
    is a reason for a whole room to be not known. One named outright is
    always asked, and says why it is not known.
    """
    entry = er.async_get(hass).async_get(entity_id)
    if entry is not None and entry.disabled_by is not None:
        return False
    if DATA_INSTANCE not in hass.data:
        return True
    entity_filter = get_instance(hass).entity_filter
    return entity_filter is None or entity_filter(entity_id)


@callback
def async_history_targets(
    hass: HomeAssistant, target: ConfigType
) -> tuple[set[str], set[str]]:
    """Return the entities a target names outright, and the ones it picks up.

    Groups are not opened up: the history of a group is its own. An area,
    a device or a floor brings only its primary entities along, as it does
    for any action of Home Assistant.
    """
    selection = TargetSelection(target)
    selected = async_extract_referenced_entity_ids(hass, selection, expand_group=False)
    named = selected.referenced & set(selection.entity_ids)
    picked_up = {
        entity_id
        for entity_id in (selected.referenced | selected.indirectly_referenced) - named
        if async_worth_asking(hass, entity_id)
    }
    return named, picked_up


async def async_readable_history_targets(
    hass: HomeAssistant, call: ServiceCall
) -> set[str]:
    """Return the entities of an action's target the caller may read.

    Goes the way of Home Assistant's own history: an entity named outright
    that the caller may not read refuses the call, one that only comes along
    with an area, a device or a label is left out. Every entity in the house
    is refused too: that is the recorder's whole database, not an answer.
    """
    if call.data.get(ATTR_ENTITY_ID) == ENTITY_MATCH_ALL:
        raise ServiceValidationError(
            translation_domain=DOMAIN,
            translation_key="history_everything",
        )

    named, picked_up = async_history_targets(hass, call.data)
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


def history_entity_filter(
    hass: HomeAssistant, target: ConfigType
) -> Callable[[set[str]], set[str]]:
    """Return the filter for the entities a target tracker follows."""
    named = set(TargetSelection(target).entity_ids)

    def _filter(entity_ids: set[str]) -> set[str]:
        return {
            entity_id
            for entity_id in entity_ids
            if entity_id in named or async_worth_asking(hass, entity_id)
        }

    return _filter


def history_response(answers: Answers | HistoryNotKnownError) -> dict[str, Any]:
    """Return the answers of one entity, or why they are not known."""
    if isinstance(answers, HistoryNotKnownError):
        return {"error": str(answers)}

    return {
        "was": answers.was,
        "time_spent": round(answers.time_spent.total_seconds()),
        "how_often": answers.how_often,
        "last_time": answers.last_time.isoformat() if answers.last_time else None,
    }


class HistoryCondition(Condition):  # pylint: disable=too-many-instance-attributes
    """The shape every history condition shares.

    Each entity of the target answers from its own shared buffer, loaded when
    it joins the target: a condition is checked without waiting, so it never
    asks the recorder then. Entities that join or leave later, through their
    area, device or labels, are followed.

    The answers come together in three values. With any, one entity passing
    is enough; with all, one failing is enough. Only when no entity settles
    it and one of them is not known, the condition raises, naming that one:
    not knowing never turns into a yes or a no.
    """

    condition: ClassVar[str]
    options_schema: ClassVar[dict[Any, Any]]

    @classmethod
    async def async_validate_config(
        cls,
        hass: HomeAssistant,  # noqa: ARG003
        config: ConfigType,
    ) -> ConfigType:
        """Validate the condition config."""
        schema = vol.Schema(
            {
                vol.Required(CONF_TARGET): watchable_target,
                vol.Required(CONF_OPTIONS): {
                    vol.Optional(CONF_BEHAVIOR, default=BEHAVIOR_ANY): vol.In(
                        [BEHAVIOR_ANY, BEHAVIOR_ALL]
                    ),
                    **cls.options_schema,
                },
            }
        )
        return schema(config)  # type: ignore[no-any-return]

    def __init__(self, hass: HomeAssistant, config: ConditionConfig) -> None:
        """Initialize the condition."""
        super().__init__(hass, config)
        self._options: dict[str, Any] = config.options or {}
        self._target: ConfigType = config.target or {}
        self._state: str = self._options[CONF_STATE]
        self._all = self._options.get(CONF_BEHAVIOR, BEHAVIOR_ANY) == BEHAVIOR_ALL
        # The entities the target covers now, and what each of them has.
        self._entity_ids: set[str] = set()
        self._buffers: dict[str, HistoryBuffer] = {}
        self._releases: dict[str, CALLBACK_TYPE] = {}
        self._errors: dict[str, HomeAssistantError] = {}
        self._stop_following: CALLBACK_TYPE | None = None
        self._gone = False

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
        """Return whether the answers of one entity pass this condition."""

    async def _async_setup(self) -> None:
        """Follow the entities of the target, each with its history."""
        self._stop_following = await async_track_target_selector_state_change_event(
            self._hass,
            self._target,
            _ignore_state_change,
            history_entity_filter(self._hass, self._target),
            self._async_entities_changed,
        )

    async def _async_entities_changed(
        self,
        added: set[str],
        removed: set[str],
        _states: Mapping[str, State | None],
    ) -> None:
        """Get the history of entities that joined, let go of those that left.

        Awaited for the entities there at setup, so they are loaded by then.
        One that joins later is not known until its history is in.
        """
        self._entity_ids = (self._entity_ids | added) - removed
        for entity_id in removed:
            self._async_let_go(entity_id)
        await asyncio.gather(*(self._async_use(entity_id) for entity_id in added))

    async def _async_use(self, entity_id: str) -> None:
        """Get the shared history buffer of one entity."""
        try:
            buffer, release = await async_use_history_buffer(
                self._hass, entity_id, self._reach()
            )
        except HistoryNotKnownError as err:
            self._errors[entity_id] = err
            return

        # Left again while it loaded, or already had: not needed twice.
        if (
            self._gone
            or entity_id not in self._entity_ids
            or entity_id in self._releases
        ):
            release()
            return
        self._buffers[entity_id] = buffer
        self._releases[entity_id] = release

    @callback
    def _async_let_go(self, entity_id: str) -> None:
        """Let go of the history of one entity."""
        self._buffers.pop(entity_id, None)
        self._errors.pop(entity_id, None)
        if (release := self._releases.pop(entity_id, None)) is not None:
            release()

    def _async_unload(self) -> None:
        """Stop following the target, and let go of all history."""
        self._gone = True
        if self._stop_following is not None:
            self._stop_following()
            self._stop_following = None
        for entity_id in list(self._releases):
            self._async_let_go(entity_id)
        self._entity_ids = set()

    async def _async_track_changes(self, action: Callable[[], None]) -> CALLBACK_TYPE:
        """Ask again when an entity changes, joins or leaves; time moves it too."""
        tracking = False

        @callback
        def _async_changed(_data: TargetStateChangedData) -> None:
            action()

        @callback
        def _async_entities_updated(
            _added: set[str], _removed: set[str], _states: Mapping[str, State | None]
        ) -> None:
            # The tracker also reports the entities there when it starts.
            if tracking:
                action()

        unsubscribe = await async_track_target_selector_state_change_event(
            self._hass,
            self._target,
            _async_changed,
            history_entity_filter(self._hass, self._target),
            _async_entities_updated,
        )
        tracking = True
        return unsubscribe

    def _async_check(self, **kwargs: Unpack[ConditionCheckParams]) -> bool:  # noqa: ARG002
        """Answer from the buffers, or raise when that cannot be known."""
        now = dt_util.utcnow()
        start, end = self._window(now)
        not_known: tuple[str, HomeAssistantError] | None = None

        for entity_id in sorted(self._entity_ids):
            try:
                passed = self._async_passes(entity_id, start, end, now)
            except HomeAssistantError as err:
                not_known = not_known or (entity_id, err)
                continue
            # One passing settles any, one failing settles all.
            if passed != self._all:
                return passed

        if not_known is not None:
            entity_id, err = not_known
            condition = f"{DOMAIN}.{self.condition}"
            raise HistoryConditionError(condition, err, entity_id)

        # Nothing to ask is not a yes, whatever all makes of an empty list.
        return bool(self._entity_ids) and self._all

    def _async_passes(
        self, entity_id: str, start: datetime, end: datetime, now: datetime
    ) -> bool:
        """Return whether one entity passes, or raise when that is not known."""
        if (err := self._errors.get(entity_id)) is not None:
            raise err
        if (buffer := self._buffers.get(entity_id)) is None:
            raise HistoryNotKnownError(
                translation_domain=DOMAIN, translation_key="history_loading"
            )

        changes, buffer_known_from = buffer.async_changes(now)
        check_known(
            start,
            max(buffer_known_from, async_recorder_known_from(self._hass, now)),
            keep_days=get_instance(self._hass).keep_days,
            now=now,
        )
        return self._decide(self._answer(changes, start, end, now), now)


@callback
def _ignore_state_change(_data: TargetStateChangedData) -> None:
    """Let a state change pass: the buffers keep up by themselves."""
