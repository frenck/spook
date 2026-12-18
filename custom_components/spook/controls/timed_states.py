"""Spook - Your homie. Entities held in a state for a while, not for good."""

from __future__ import annotations

import asyncio
from collections.abc import Mapping
import contextlib
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

import voluptuous as vol

from homeassistant.components.automation import DOMAIN as AUTOMATION_DOMAIN
from homeassistant.components.climate import (
    DOMAIN as CLIMATE_DOMAIN,
    ClimateService,
    ClimateServiceArgument,
    HVACMode,
)
from homeassistant.const import (
    ATTR_ENTITY_ID,
    EVENT_HOMEASSISTANT_STARTED,
    SERVICE_TURN_OFF,
    SERVICE_TURN_ON,
    STATE_OFF,
    STATE_ON,
    STATE_UNAVAILABLE,
    STATE_UNKNOWN,
)
from homeassistant.core import CoreState, callback, split_entity_id, valid_entity_id
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.helpers import config_validation as cv, entity_registry as er
from homeassistant.helpers.event import (
    async_track_point_in_utc_time,
    async_track_state_change_event,
)
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util
from homeassistant.util.hass_dict import HassKey

from ..const import DOMAIN, LOGGER

if TYPE_CHECKING:
    from collections.abc import Iterator
    from datetime import datetime, timedelta

    from homeassistant.core import CALLBACK_TYPE, Context, Event, HomeAssistant
    from homeassistant.helpers.event import EventStateChangedData

# The field of `automation.turn_off` that keeps running actions running.
# Spelled out rather than imported: it is part of the action, and Home
# Assistant moves the constant between its own modules. #1875.
CONF_STOP_ACTIONS = "stop_actions"

DATA_TIMED_STATES: HassKey[TimedStates] = HassKey("spook_timed_states")

STORAGE_KEY = f"{DOMAIN}.timed_states"
STORAGE_VERSION = 1

# What this register was called when it only knew how to snooze. Records under
# that name are taken over once and the file is dropped.
LEGACY_STORAGE_KEY = f"{DOMAIN}.snoozing"

# Both mean the same thing to a move: it did not happen. A script calling one
# of these actions can be stopped mid-call, and that is not a shutdown, so the
# record has to be sorted out either way before the caller hears about it.
_MOVE_INTERRUPTED = (HomeAssistantError, asyncio.CancelledError)

# A record whose time cannot be read is treated as one whose time is up, and
# the start of Unix time is about as up as a time gets. It goes down the same
# path as a snooze that ran out while Home Assistant was down: put back right
# away, and cleared the ordinary way once it is.
_TIME_UP = dt_util.utc_from_timestamp(0)

# The entities named when records are let go. A damaged file can hold any
# number of them, and a log line that runs for pages helps nobody.
_NAMED_AT_MOST = 10

# Spook held automations only, to begin with, and those records say nothing
# about what they hold: the entity ID did. A record for anything else carries
# this, so one written back then that names a light is read for what it is, a
# damaged file, and not as a light to switch. Automation records keep the
# shape they always had, so an older Spook still reads them back.
CONF_ANY_ENTITY = "any_entity"

# Where a record keeps the state to go back to, when that is not simply the
# other one of on and off: the mode a thermostat was in before it was put on
# `heat` for the night. Written only then, so a record for an automation or a
# light keeps the shape an older Spook reads back.
CONF_RESTORE_TO = "restore_to"

# Neither says where an entity stands. One that reports either is away, not
# changed, and is still owed its putting back once it answers again.
_AWAY = (STATE_UNAVAILABLE, STATE_UNKNOWN)

_HVAC_MODES = frozenset(mode.value for mode in HVACMode)

_COULD_NOT_READ_ANY = (
    "Spook could not read what it wrote down about held automations at all, "
    "or about anything else it was holding, so it cannot put any of them "
    "back; check whether they are on or off as you want them"
)


def a_stretch_of_time(value: Any) -> timedelta:
    """Validate a duration that is actually a duration.

    `cv.positive_time_period` counts nothing at all as positive, and holding
    something for nothing turns it over and straight back: a pulse through
    everything watching it, in exchange for nothing at all.
    """
    period = cv.positive_time_period(value)

    if not period:
        msg = "duration must be longer than nothing"
        raise vol.Invalid(msg)

    return period


@dataclass(frozen=True, slots=True)
class _Held:
    """One entity being kept in a state, and until when."""

    until: datetime
    state: str

    #: The mode a thermostat goes back to, read off it when it was held.
    #: Nothing for everything else, which goes back to the other one of on
    #: and off.
    remembered: str | None = None

    @property
    def restore_to(self) -> str:
        """Return the state it goes back to when the time is up.

        What is plainly on or off goes back to whichever of the two it is not
        being held in. A thermostat held in a mode has more than two to go
        back to, and goes back to the one it had.
        """
        if self.remembered is not None:
            return self.remembered

        return STATE_OFF if self.state == STATE_ON else STATE_ON


def _is_hvac_mode(value: object) -> bool:
    """Return whether something is a mode a thermostat can be put in."""
    return isinstance(value, str) and value in _HVAC_MODES


def _remembers(entity_id: str, state: str) -> bool:
    """Return whether a hold in this state remembers the mode to go back to.

    A thermostat held in a mode, `off` included: turned back on, it comes back
    in whatever mode it picks, which is not putting it back. Held `on`, it is
    turned on and back off like anything else.
    """
    return split_entity_id(entity_id)[0] == CLIMATE_DOMAIN and state != STATE_ON


def _asks_for_the_way_back(entity_id: str, held: _Held, state: str) -> bool:
    """Return whether a hold asks for the mode a held thermostat goes back to."""
    return (
        held.state != state
        and held.restore_to == state
        and _remembers(entity_id, state)
    )


def _in_state(entity_id: str, actual: str, state: str) -> bool:
    """Return whether what an entity reports is the state it would be held in.

    A thermostat is never plainly on. On, for one of those, is any mode it
    heats, cools or blows air in, and off is the mode called off. So one
    moved from `heat` to `cool` while held on is still on.
    """
    if state == STATE_ON and split_entity_id(entity_id)[0] == CLIMATE_DOMAIN:
        return actual not in (HVACMode.OFF, *_AWAY)

    return actual == state


def _still_held(entity_id: str, held: _Held, actual: str) -> bool:
    """Return whether what an entity reports leaves it in the hold.

    Anything other than what it is held in ends the hold: the way back, and
    for a thermostat any other mode too. Away is the exception, saying
    nothing about where it stands.
    """
    return actual in _AWAY or _in_state(entity_id, actual, held.state)


def read_stored_time(stored: object) -> datetime | None:
    """Return a time Spook wrote to disk, in UTC, or None if it cannot be read.

    The file can be edited by hand or come back from an old backup, so
    anything can be in there. What to do with a time that cannot be read is
    up to whoever reads it.
    """
    if not isinstance(stored, str):
        return None

    # Text that is no time at all comes back as nothing. A time that cannot
    # be raises instead: the thirtieth of February as a `ValueError`, and
    # midnight at the end of the last day of the calendar as an
    # `OverflowError`.
    try:
        moment = dt_util.parse_datetime(stored)
    except ValueError, OverflowError:
        return None

    if moment is None:
        return None

    # Spook writes UTC, so that is the best guess for a time that lost its
    # zone. Not `as_utc`: that reads a time without a zone as local time.
    if moment.tzinfo is None:
        return moment.replace(tzinfo=dt_util.UTC)

    # Waiting is done in UTC, and a time at the very edge of the calendar can
    # land past it once moved there.
    try:
        return dt_util.as_utc(moment)
    except OverflowError:
        return None


def _read_until(stored: object) -> datetime:
    """Return when a record comes due, read back from disk.

    A time that cannot be read is one that is up. Forgetting the record
    instead would leave the entity held for good, with nothing left to say
    so, and that is the one thing this register is here to prevent. Put back
    early, it is back a bit sooner than asked, which somebody notices.
    """
    if (until := read_stored_time(stored)) is None:
        return _TIME_UP

    return until


def _read_held(entity_id: str, stored: object) -> _Held | None:
    """Return a record read back from disk, or None if it makes no sense.

    Only one that does not say which way the entity is held makes no sense.
    Guessing a direction would move it the wrong way half the time, and
    anything other than "on" used to read as held off. A mode to go back to
    is for a thermostat only, and only between two modes it can be put in:
    set on a light, it is a damaged file, not a mode to put a light in.
    """
    if not isinstance(stored, Mapping):
        return None

    until = _read_until(stored.get("until"))
    state = stored.get("state")

    if (remembered := stored.get(CONF_RESTORE_TO)) is None:
        if state not in (STATE_ON, STATE_OFF):
            return None

        if _remembers(entity_id, state):
            # A thermostat held off goes back to a mode, and this does not
            # say which. Back "on" is no mode to put it in.
            return None

        return _Held(until=until, state=state)

    if (
        not _remembers(entity_id, state)
        or not _is_hvac_mode(state)
        or not _is_hvac_mode(remembered)
        or state == remembered
    ):
        return None

    return _Held(until=until, state=state, remembered=remembered)


def _read_records(stored: object) -> dict[str, _Held]:
    """Return what was being held, read back from disk.

    The file can be edited by hand, come back from an old backup, or have
    been written by a version with a bug. Whatever is in it, Spook sets up.
    What makes no sense goes, but out loud: a record let go is an entity
    nothing will put back, and the person has to know which ones to check.
    """
    if not isinstance(stored, Mapping):
        LOGGER.warning(_COULD_NOT_READ_ANY)
        return {}

    held: dict[str, _Held] = {}
    unreadable: list[str] = []
    unnamed = 0
    never_held = 0

    for entity_id, record in stored.items():
        if not isinstance(entity_id, str):
            # Could have been anything, so it is counted, never printed.
            unnamed += 1
            continue

        if not valid_entity_id(entity_id) or not _may_name(entity_id, record):
            # Names nothing Spook could have held. Calling an action on a
            # light, say, is not something to do on the word of a damaged
            # file.
            never_held += 1
            continue

        if (reading := _read_held(entity_id, record)) is None:
            unreadable.append(entity_id)
            continue

        held[entity_id] = reading

    if never_held:
        LOGGER.debug(
            "Spook dropped %s timed states for something it never held",
            never_held,
        )

    if unreadable or unnamed:
        LOGGER.warning(
            "Spook could not read what it wrote down about holding %s, so it "
            "cannot put them back; check whether they are on or off as you "
            "want them",
            describe_unreadable(unreadable, unnamed),
        )

    return held


def _may_name(entity_id: str, record: object) -> bool:
    """Return whether a record may be for this entity at all.

    An automation, always. Anything else only from a record that says it may
    be anything, which the ones written when Spook held automations alone
    never do.
    """
    if split_entity_id(entity_id)[0] == AUTOMATION_DOMAIN:
        return True

    return isinstance(record, Mapping) and record.get(CONF_ANY_ENTITY) is True


def _log_left_alone(entity_id: str, state: str) -> None:
    """Say a hold was not started, the entity being there already."""
    LOGGER.warning(
        "Spook left %s alone because it is already %s, "
        "and putting it back would change it",
        entity_id,
        state,
    )


def describe_unreadable(entity_ids: list[str], unnamed: int) -> str:
    """Return the entities whose records were let go, for the log."""
    named = sorted(entity_ids)[:_NAMED_AT_MOST]
    not_named = len(entity_ids) - len(named) + unnamed

    if not named:
        return f"{not_named} entities it cannot name"

    if not_named:
        return f"{', '.join(named)} and {not_named} more"

    return ", ".join(named)


# Three of the attributes below are subscriptions, each cancelled in its own
# way and at its own moment, so folding them into one bag would cost more than
# the count saves.
class TimedStates:  # pylint: disable=too-many-instance-attributes
    """Keeps entities in a state until their time is up, restarts included.

    An automation keeps whatever state it had across a restart, and so does a
    switch or a light, which is the whole reason this has to be written down
    rather than left in a timer. Home Assistant coming back up with something
    still held and nothing left to put it back is how a snooze becomes a
    disable nobody remembers making, and "the fan for fifteen minutes" a fan
    that runs all week.
    """

    def __init__(self, hass: HomeAssistant) -> None:
        """Initialize the register."""
        self._hass = hass
        self._store: Store[dict[str, dict[str, Any]]] = Store(
            hass, STORAGE_VERSION, STORAGE_KEY
        )
        self._held: dict[str, _Held] = {}
        self._timers: dict[str, CALLBACK_TYPE] = {}
        self._unsub_watching: CALLBACK_TYPE | None = None
        self._unsub_started: CALLBACK_TYPE | None = None
        self._unsub_registry: CALLBACK_TYPE | None = None
        self._moving: dict[str, list[str]] = {}
        # Where somebody put an entity when that ended its hold, for a move
        # of Spook's that lands after it and has to be taken back.
        self._put_by_hand: dict[str, str] = {}
        self._stopped = False

        # Whoever follows what is held, like a dashboard showing when a
        # snoozed automation comes back. Each with what to call when it
        # changes, and what to call when the register stops.
        self._listeners: dict[object, tuple[CALLBACK_TYPE, CALLBACK_TYPE]] = {}
        self._last_told: dict[str, _Held] = {}

    async def async_start(self) -> CALLBACK_TYPE:
        """Read back what was being held, and take it from there."""
        stored = await self._async_load()

        if self._stopped:
            # Unloaded while the store was being read. Stopping cannot reach
            # into a coroutine that is waiting, so anything arming something
            # after an `await` has to look for itself. Here that is the
            # listener below; the timers and the state watch refuse on their
            # own.
            return self.async_stop

        # Whatever was let go here is written over by the save at the end of
        # catching up, so a damaged file is complained about once.
        self._held = _read_records(stored)
        self._last_told = dict(self._held)

        # Records are filed under an entity ID, so the register has to hear
        # about the ones that change or go away.
        self._unsub_registry = self._hass.bus.async_listen(
            er.EVENT_ENTITY_REGISTRY_UPDATED, self._async_registry_changed
        )

        # Putting things back needs the entities to exist, and at setup they
        # may not yet. Anything still held waits for Home Assistant to say it
        # has finished starting.
        if self._hass.state is CoreState.running:
            await self._async_catch_up()
        else:
            self._unsub_started = self._hass.bus.async_listen_once(
                EVENT_HOMEASSISTANT_STARTED, self._async_started
            )

        return self.async_stop

    async def _async_load(self) -> object:
        """Read the records, taking over from the snooze-only store if need be.

        A store migration only runs for the file being loaded, and this one is
        under its own name, so the old file has to be picked up by hand or
        every snooze made before the upgrade is silently dropped: automations
        left off with nothing to turn them back on.
        """
        legacy: Store[dict[str, str]] = Store(self._hass, 1, LEGACY_STORAGE_KEY)

        if (stored := await self._store.async_load()) is not None:
            # The records are here, and they are the ones that count. An old
            # file still lying about is one a take-over could not confirm,
            # since written over by a later save, and it goes now.
            await legacy.async_remove()
            return stored

        if (snoozes := await legacy.async_load()) is None:
            return {}

        if not isinstance(snoozes, Mapping):
            # Nothing in there to take over. Taken over as nothing, the old
            # file goes the ordinary way below, rather than being read and
            # complained about again on every start.
            LOGGER.warning(_COULD_NOT_READ_ANY)
            snoozes = {}

        LOGGER.debug("Spook took over %s snoozes written down before", len(snoozes))

        # Everything in there was a snooze, so an automation being held off.
        # The time goes over as it was, readable or not: reading it back makes
        # one that cannot be read a snooze whose time is up.
        taken_over = {
            entity_id: {"until": until, "state": STATE_OFF}
            for entity_id, until in snoozes.items()
        }
        await self._store.async_save(taken_over)

        # Home Assistant logs a failed write rather than raising it, so what
        # landed is read back rather than assumed. Removing the old file on the
        # strength of having asked would, on a full disk say, leave no copy at
        # all, and every snoozed automation off for good after the next
        # restart. Kept, the old file is simply taken over again next time.
        written = await Store[dict[str, dict[str, Any]]](
            self._hass, STORAGE_VERSION, STORAGE_KEY
        ).async_load()
        if written != taken_over:
            return taken_over

        await legacy.async_remove()

        return taken_over

    @callback
    def async_stop(self) -> None:
        """Stop waiting, without putting anything back.

        What is held stays written down, so it is picked up again next time
        rather than left where it is for good.
        """
        self._stopped = True

        # Told before anything else goes, and only once: a follower that
        # stops following in the middle of this is simply not called again.
        for key in list(self._listeners):
            if (listener := self._listeners.pop(key, None)) is not None:
                _changed, stopped = listener
                stopped()

        for entity_id in list(self._timers):
            self._async_cancel_timer(entity_id)

        if self._unsub_watching is not None:
            self._unsub_watching()
            self._unsub_watching = None

        if self._unsub_started is not None:
            self._unsub_started()
            self._unsub_started = None

        if self._unsub_registry is not None:
            self._unsub_registry()
            self._unsub_registry = None

    async def async_hold(
        self,
        entity_id: str,
        duration: timedelta,
        state: str,
        context: Context | None = None,
    ) -> None:
        """Put an entity in a state, and arrange for it to come back.

        Asking again for one already being held moves the time it comes back,
        rather than being turned away for already being in that state: it is
        in it because of this, and asking for longer is the ordinary way to
        use it.

        A thermostat held in a mode goes back to the mode it is in now. Asked
        for longer, or for another mode, to the one the first hold found it
        in: the mode it is in now is the one a hold put it in.
        """
        held = self._held.get(entity_id)
        if held is None and self._is_in(entity_id, state):
            # Putting it back later would be a change nobody asked for: it was
            # like this before, and this is not the thing that made it so.
            _log_left_alone(entity_id, state)
            return

        if held is not None and _asks_for_the_way_back(entity_id, held, state):
            # Off for the evening, then asked for heat, the mode it goes back
            # to: that is putting it back now. Held in it, it would go back
            # to off, a mode it never had of its own.
            await self._async_put_back_now(entity_id, held, context)
            return

        left_alone, remembered = self._way_back(entity_id, held, state)
        if left_alone:
            return

        try:
            deadline = dt_util.utcnow() + duration
        except OverflowError as err:
            # Time periods run further than datetimes do, so a big enough
            # number of days lands past the end of the calendar. Worked out
            # here rather than at the door, because the answer depends on what
            # time it is by the time the call actually happens.
            raise ServiceValidationError(
                translation_domain=DOMAIN,
                translation_key="hold_until_nonexistent_time",
                translation_placeholders={
                    "entity_id": entity_id,
                },
            ) from err

        # Whatever a hand did before this call is the past, and no move of
        # this one's is to be taken back to it. Only now, past the calls that
        # end up doing nothing or are refused: one of those leaves an earlier
        # move still on its way, and that one still has to be taken back to
        # the hand.
        self._put_by_hand.pop(entity_id, None)

        holding = _Held(until=deadline, state=state, remembered=remembered)
        self._held[entity_id] = holding
        await self._async_save()

        if held is None and not self._is_in(entity_id, holding.restore_to):
            # Changed by somebody else while that was saving, and Spook does
            # not put back what it did not move.
            self._async_forget(entity_id)
            return

        if self._held.get(entity_id) != holding:
            # Somebody put the entity back while that was saving, which
            # cancels the hold. Extending one is where that can happen, the
            # entity being held and watched at the time. Moving it now would
            # leave it there with nothing to put it back.
            return

        # Unloaded while that was saving leaves this refusing, and the
        # entity is still moved below: it is written down, so the next
        # start picks it up. Only the waiting goes.
        self._async_watch()

        # Moved every time, including one already held. Skipping it would save
        # nothing observable and opens a gap: somebody putting the entity
        # back by hand cancels the hold through a state event, and a fresh one
        # arriving before that event lands would find it still written down as
        # held and leave it where it is with a time to come back.
        try:
            await self._async_set(entity_id, holding, holding.state, context)
        except _MOVE_INTERRUPTED:
            self._async_move_failed(entity_id, holding, held)
            raise

        if (current := self._held.get(entity_id)) != holding:
            await self._async_give_way(entity_id, holding, current, context)
            return

        # And only now the waiting, because a hold short enough to come due
        # while that was happening would otherwise put the entity back
        # before this moved it, leaving it moved with nothing to put it back.
        # A deadline that has already passed by this point simply fires at
        # once.
        self._async_rearm(entity_id)

    @callback
    def _way_back(
        self, entity_id: str, held: _Held | None, state: str
    ) -> tuple[bool, str | None]:
        """Return whether a new hold is left alone, and the mode it goes back to.

        Nothing to remember for what is plainly on or off. Asked for longer,
        the one it already remembers.
        """
        if held is not None and held.state == state:
            return False, held.remembered

        if not _remembers(entity_id, state):
            return False, None

        remembered = self._mode_to_go_back_to(entity_id, state, held)
        return remembered is None, remembered

    async def _async_put_back_now(
        self, entity_id: str, held: _Held, context: Context | None
    ) -> None:
        """Put a held entity back before its time, and let the hold go.

        Moved first and let go after: a move that fails leaves the hold
        standing, and it is still put back when its time comes.
        """
        await self._async_set(entity_id, held, held.restore_to, context)

        if (current := self._held.get(entity_id)) != held:
            # Changed while that was on its way: by a hand, which has the
            # last word, or by a newer hold, which wants it where it asked.
            # The same as when a hold's own move lands late.
            await self._async_give_way(entity_id, held, current, context)
            return

        # Not there, out of reach between the action checking and the call,
        # and the hold stands: it is put back once it is in reach again, the
        # same as at its time.
        if self._is_in(entity_id, held.restore_to):
            self._async_forget(entity_id)

    @callback
    def _mode_to_go_back_to(
        self, entity_id: str, state: str, held: _Held | None
    ) -> str | None:
        """Return the mode a thermostat is in, to put it back in later.

        Nothing, out loud, when there is no telling: out of reach, or in a
        mode it does not say, between the action checking and this. Holding
        it anyway would leave nothing to go back to.

        Asked for another mode while one is held, heat for the evening and
        then cool for an hour, the mode it is in is the one the first hold
        put it in. The way back is still the one that hold found.
        """
        current = self._hass.states.get(entity_id)
        if current is None or not _is_hvac_mode(current.state):
            LOGGER.warning(
                "Spook left %s alone because it cannot tell which mode it is "
                "in, so there would be nothing to put it back in",
                entity_id,
            )
            return None

        if current.state == state:
            # Held in another mode, and in this one already by the time the
            # call got here. Held in it, it would go back to it.
            _log_left_alone(entity_id, state)
            return None

        if (
            held is not None
            and held.restore_to != state
            and _is_hvac_mode(held.restore_to)
        ):
            return held.restore_to

        return current.state

    async def _async_set(
        self,
        entity_id: str,
        held: _Held,
        state: str,
        context: Context | None = None,
    ) -> None:
        """Put an entity in one of the two states of a hold, and wait for it.

        Marked with where it is going while it happens, so the state that
        comes of it is not read as somebody reaching for the switch. Marking
        the entity alone would be too much: a person turning it the other way
        during the call is exactly the thing that has to keep counting, and
        that is the one an entity-wide mark would swallow.

        Each goes through its own domain's action: `light.turn_off` for a
        light, `automation.turn_off` for an automation. The same place
        `homeassistant.turn_off` hands it to, with the caller's rights checked
        there again, and the only place the automation's extra field exists.

        Turning an automation off leaves whatever it is doing to finish.
        Snoozing is about an automation not starting again for a while, not
        about stopping the run that asked, and `automation.turn_off` would
        otherwise stop it: its default is to kill the running actions.

        An automation snoozing itself is the plain way to write "not again
        for an hour", and it is the case that breaks. The snooze arrives from
        inside the run, Home Assistant cancels that run to turn the
        automation off, and the cancellation lands in here, halfway through
        writing the snooze down. What was left was an automation switched off
        with nothing anywhere to switch it back on. #1632.

        A thermostat that remembers a mode goes both ways through
        `climate.set_hvac_mode`, `off` included. `climate.turn_on` lets the
        thermostat pick its own mode, which is not putting it back.
        """
        domain = split_entity_id(entity_id)[0]
        data: dict[str, Any] = {ATTR_ENTITY_ID: entity_id}

        if held.remembered is not None:
            service = ClimateService.SET_HVAC_MODE
            data[ClimateServiceArgument.HVAC_MODE] = state
        elif state == STATE_ON:
            service = SERVICE_TURN_ON
        else:
            service = SERVICE_TURN_OFF
            if domain == AUTOMATION_DOMAIN:
                data[CONF_STOP_ACTIONS] = False

        with self._moving_to(entity_id, state):
            await self._hass.services.async_call(
                domain, service, data, blocking=True, context=context
            )

    @contextlib.contextmanager
    def _moving_to(self, entity_id: str, state: str) -> Iterator[None]:
        """Note where Spook is putting an entity, for as long as it takes.

        A list rather than one state per entity, because two calls can have a
        move in flight for the same one and each has to take its own
        mark back rather than the other's.

        A mark is read the way a hold is: a thermostat Spook is turning on
        lands in whatever mode it picks, and that is still Spook's doing.
        """
        moves = self._moving.setdefault(entity_id, [])
        moves.append(state)

        try:
            yield
        finally:
            moves.remove(state)

            if not moves:
                self._moving.pop(entity_id, None)

    @callback
    def _async_move_failed(
        self,
        entity_id: str,
        holding: _Held,
        before: _Held | None,
    ) -> None:
        """Sort out the record for a move that did not happen."""
        if self._held.get(entity_id) != holding:
            # Somebody else's record by now, and theirs to look after.
            return

        if self._is_in(entity_id, holding.restore_to):
            # Never moved, so this call leaves no trace: the register goes
            # back to whatever it said before, which is an older hold still
            # standing or nothing at all. Keeping this one would have Spook
            # change an entity it never touched.
            self._async_put_back(entity_id, before)
            return

        # Moved already, by the hold this one was extending. The deadline is
        # written down, and a record with nothing waiting on it is an
        # entity stuck until a restart: the wait it had was let go to make
        # room for this one.
        self._async_rearm(entity_id)

    async def _async_give_way(
        self,
        entity_id: str,
        holding: _Held,
        current: _Held | None,
        context: Context | None,
    ) -> None:
        """Hand the entity over, this call's record having been replaced."""
        if current is None:
            # Put back by hand between the last check and the call landing,
            # which cancels the hold. The move went through anyway, so it is
            # taken back here: leaving it would be an entity held with
            # nothing left to put it back. Taken back to where that hand put
            # it, which for a thermostat need not be the mode it had: put on
            # `auto` while Spook was putting it on `heat`, it stays on `auto`.
            back = self._put_by_hand.pop(entity_id, holding.restore_to)
            await self._async_set(entity_id, holding, back, context)
            return

        if not self._is_in(entity_id, current.state):
            # A newer hold stands, and the entity is not where that one
            # wants it: this move landed after theirs did and undid it.
            # Whichever way round they asked for is the one that counts.
            await self._async_set(entity_id, current, current.state, context)

    @callback
    def _is_in(self, entity_id: str, state: str) -> bool:
        """Return whether an entity is in a state right now."""
        current = self._hass.states.get(entity_id)
        return current is not None and _in_state(entity_id, current.state, state)

    @callback
    def _is_moving_to(self, entity_id: str, actual: str) -> bool:
        """Return whether a state is one Spook is putting the entity in."""
        return any(
            _in_state(entity_id, actual, state)
            for state in self._moving.get(entity_id, ())
        )

    @callback
    def async_until(self, entity_id: str) -> datetime | None:
        """Return when an entity comes back, if it is being held."""
        held = self._held.get(entity_id)
        return held.until if held is not None else None

    @callback
    def async_held(self) -> dict[str, _Held]:
        """Return every automation being held, and how, by its entity ID.

        What is written down, which is not always what the automation is in
        right now. A fresh hold is written down before the automation is
        moved, and one that was away when its time came stays written down
        until it is back and put back.
        """
        return dict(self._held)

    @callback
    def async_listen(
        self, changed: CALLBACK_TYPE, stopped: CALLBACK_TYPE
    ) -> CALLBACK_TYPE:
        """Call `changed` when what is held changes, `stopped` when this stops.

        Returns what stops listening. A register that has already stopped
        calls `stopped` right away: nothing it holds changes any more.
        """
        if self._stopped:
            stopped()
            return lambda: None

        key = object()
        self._listeners[key] = (changed, stopped)

        @callback
        def _async_stop_listening() -> None:
            self._listeners.pop(key, None)

        return _async_stop_listening

    @callback
    def _async_tell_listeners(self) -> None:
        """Tell whoever follows, if what is held changed since they heard."""
        if self._held == self._last_told:
            return

        self._last_told = dict(self._held)
        for changed, _stopped in list(self._listeners.values()):
            changed()

    async def _async_started(self, _event: Event) -> None:
        """Home Assistant has finished starting, so the entities are here."""
        self._unsub_started = None
        await self._async_catch_up()

    async def _async_catch_up(self) -> None:
        """Sort out everything that was held when the lights went out."""
        now = dt_util.utcnow()

        # Watched from the outset rather than only at the end, because the end
        # is a store write and somebody putting an entity back during it
        # would go unseen, leaving a record counting down for something that
        # is already back.
        self._async_watch()

        for entity_id, held in list(self._held.items()):
            if self._stopped:
                # Unloaded partway through, putting one of them back.
                return

            state = self._hass.states.get(entity_id)

            if state is None and er.async_get(self._hass).async_get(entity_id) is None:
                # Gone while Home Assistant was down. Nothing to put back.
                LOGGER.debug("Spook forgot a timed state for missing %s", entity_id)
                self._held.pop(entity_id, None)
            elif state is None:
                # No state but still in the registry, so disabled rather than
                # gone. The record waits, and the watch sees to it if it comes
                # back; the wait below is armed either way so a deadline that
                # passes while it is away is not lost.
                self._async_rearm(entity_id)
            elif not _still_held(entity_id, held, state.state):
                # Somebody put it back, or somewhere else, in the meantime,
                # which says more about what they want than the record does.
                self._held.pop(entity_id, None)
            elif held.until <= now:
                await self._async_restore(entity_id, held)
            else:
                self._async_rearm(entity_id)

        await self._async_save()
        self._async_watch()

    @callback
    def _async_rearm(self, entity_id: str) -> None:
        """Wait until this one is due.

        In UTC, because the wait is a fixed instant and adding a duration to a
        local time is wall-clock arithmetic: an hour out, twice a year.
        """
        self._async_cancel_timer(entity_id)

        if self._stopped or (held := self._held.get(entity_id)) is None:
            return

        self._timers[entity_id] = async_track_point_in_utc_time(
            self._hass, self._async_due(entity_id, held), held.until
        )

    @callback
    def _async_due(self, entity_id: str, held: _Held) -> CALLBACK_TYPE:
        """Return the callback that puts one entity back at this time.

        Carrying the record it was set for, because cancelling a wait does not
        recall a callback already on its way. One that arrives after somebody
        asked for longer would otherwise drop the new wait and put the
        entity back at the old time.

        Nor does cancelling recall one that came due in the same breath as the
        unload, which is why the flag is worth another look here.
        """

        async def _restore(_now: datetime) -> None:
            if self._stopped or self._held.get(entity_id) != held:
                return

            self._timers.pop(entity_id, None)
            await self._async_restore(entity_id, held)

        return _restore

    async def _async_restore(self, entity_id: str, held: _Held) -> None:
        """Put an entity back, its time being up.

        The record stays put until the entity is actually back. Removing
        it first and putting it back on failure reads the same most of the
        time, but not when the failure is the process going away: a
        cancellation partway leaves nothing written down, and an entity held
        with nothing written down is the change-nobody-remembers this whole
        thing exists to prevent.
        """
        if self._stopped or self._held.get(entity_id) != held:
            # A second chance is handed to the loop, so both unloading and
            # somebody putting the entity back can happen between that
            # being arranged and this getting to run.
            return

        self._async_cancel_timer(entity_id)

        try:
            await self._async_set(entity_id, held, held.restore_to)
        except HomeAssistantError:
            LOGGER.exception(
                "Spook could not put %s back and left the record on the books, "
                "to try again after a restart",
                entity_id,
            )
            return

        if not self._is_in(entity_id, held.restore_to):
            # Entity services quietly pass over whatever is unavailable and
            # come back as though all was well, so a call landing in the
            # middle of a reload, or on a light whose bulb is out of reach,
            # changes nothing. The record stays, and the watch below has
            # another go once the entity is back.
            LOGGER.debug(
                "Spook could not put %s back, which is not there at the moment",
                entity_id,
            )
            return

        if (asked_for := self._held.get(entity_id)) != held:
            # Asked for again while this was putting it back, so theirs is the
            # newer word on it and the entity belongs held. It was just
            # put back, so that has to be undone, and in whichever direction
            # the newer record asks for rather than this one's.
            #
            # No record at all does not happen here: losing one midway takes
            # the entity going with it, and the check above has already
            # turned back for that.
            if asked_for is not None:
                await self._async_set(entity_id, asked_for, asked_for.state)

            return

        del self._held[entity_id]
        await self._async_save()
        self._async_watch()

    @callback
    def _async_registry_changed(
        self,
        event: Event[er.EventEntityRegistryUpdatedData],
    ) -> None:
        """Follow a renamed entity, and let go of a removed one.

        The record is filed under an entity ID, and an entity ID is something
        people change. Following it here keeps the record on the entity rather
        than on the name it happened to have.
        """
        data = event.data
        entity_id = data["entity_id"]

        if data["action"] == "remove":
            # Nothing left to put back, so the record is dead weight.
            self._async_forget(entity_id)
            return

        if old_entity_id := data.get("old_entity_id"):
            if (held := self._held.pop(old_entity_id, None)) is None:
                return

            self._async_cancel_timer(old_entity_id)
            self._held[entity_id] = held
            self._async_rearm(entity_id)
            self._async_watch()
            self._hass.async_create_task(self._async_save())

    @callback
    def _async_put_back(self, entity_id: str, held: _Held | None) -> None:
        """Undo a record a call wrote, leaving whatever was there before it."""
        if held is None:
            self._async_forget(entity_id)
            return

        self._held[entity_id] = held
        self._async_rearm(entity_id)
        self._async_watch()
        self._hass.async_create_task(self._async_save())

    @callback
    def _async_forget(self, entity_id: str) -> None:
        """Drop a record, there being nothing left to put back."""
        if self._held.pop(entity_id, None) is None:
            return

        self._async_cancel_timer(entity_id)
        self._async_watch()
        self._hass.async_create_task(self._async_save())

    @callback
    def _async_watch(self) -> None:
        """Listen to everything being held.

        For two things. Somebody moving one out of what it is held in, which
        cancels the hold: it is a clearer statement of what they want than a
        time set earlier. And
        one coming back from wherever it was, which is the second chance for a
        call that arrived while it was away.
        """
        previous = self._unsub_watching
        self._unsub_watching = None

        if self._held and not self._stopped:
            self._unsub_watching = async_track_state_change_event(
                self._hass, list(self._held), self._async_state_changed
            )

        if previous is not None:
            previous()

    @callback
    def _async_state_changed(self, event: Event[EventStateChangedData]) -> None:
        """Deal with something being held changing state.

        A state that is gone usually says nothing here: a rename takes the old
        one away as surely as a delete does, and telling those apart is what
        the registry is for. Usually, because a YAML automation written
        without an `id`, or any other entity without a unique ID, has no
        registry entry to be renamed in, and for those a state gone for good
        is the only word there is.
        """
        entity_id = event.data[ATTR_ENTITY_ID]

        new_state = event.data["new_state"]
        if new_state is None:
            if er.async_get(self._hass).async_get(entity_id) is None:
                self._async_forget(entity_id)

            return

        old_state = event.data["old_state"]
        if old_state is not None and old_state.state == new_state.state:
            # Only an attribute changed. A light reporting its brightness
            # while it is still off, halfway through being turned on, is not
            # somebody turning it off.
            return

        if self._is_moving_to(entity_id, new_state.state):
            # Spook's own doing, which is neither somebody changing their mind
            # nor something coming back.
            return

        if (held := self._held.get(entity_id)) is None:
            return

        if _still_held(entity_id, held, new_state.state):
            self._async_try_again(entity_id, held, new_state.state)
            return

        # Out of what Spook holds it in, by somebody else. Back where it goes
        # back to, or for a thermostat somewhere else entirely: either way the
        # hold is over, and Spook leaves it alone.
        self._put_by_hand[entity_id] = new_state.state
        self._async_forget(entity_id)

    @callback
    def _async_try_again(self, entity_id: str, held: _Held, state: str) -> None:
        """Put back an entity that was away when its time came.

        Its call found nothing to change and left the record alone, so this is
        where it gets its second chance: the entity is back, and it is still
        owed a putting-back. A light can be out of reach for hours, and it is
        owed the same once it answers again. One that comes back anywhere
        else is caught by the caller first: that is somebody, or the device
        itself, saying where it stands, and the hold is over.
        """
        if state == STATE_UNAVAILABLE or held.until > dt_util.utcnow():
            return

        # Handed to the loop rather than started here and now, so that
        # unloading in this same breath is seen before anything is changed.
        self._hass.async_create_task(
            self._async_restore(entity_id, held),
            eager_start=False,
        )

    @callback
    def _async_cancel_timer(self, entity_id: str) -> None:
        """Drop the pending wait for one entity, if there is one."""
        if (timer := self._timers.pop(entity_id, None)) is not None:
            timer()

    async def _async_save(self) -> None:
        """Write down what is being held, and tell whoever follows it.

        Every change to what is held ends in a save, which makes this the one
        place that sees them all. Told before the write rather than after:
        what is held in memory is what counts, and a write can take a while.
        """
        self._async_tell_listeners()

        await self._store.async_save(
            {
                entity_id: _write_held(entity_id, held)
                for entity_id, held in self._held.items()
            }
        )


def _write_held(entity_id: str, held: _Held) -> dict[str, Any]:
    """Return one record, the way it goes on disk."""
    record: dict[str, Any] = {"until": held.until.isoformat(), "state": held.state}

    if split_entity_id(entity_id)[0] != AUTOMATION_DOMAIN:
        record[CONF_ANY_ENTITY] = True

    if held.remembered is not None:
        record[CONF_RESTORE_TO] = held.remembered

    return record


@callback
def async_get_timed_states(hass: HomeAssistant) -> TimedStates:
    """Return the shared register."""
    return hass.data[DATA_TIMED_STATES]


async def async_setup_timed_states(hass: HomeAssistant) -> CALLBACK_TYPE:
    """Start keeping track of what is held, and return the way to stop."""
    timed_states = hass.data[DATA_TIMED_STATES] = TimedStates(hass)
    stop = await timed_states.async_start()

    @callback
    def _unload() -> None:
        """Stop, and take the register with it.

        Leaving a stopped register behind would hand the next thing that asks
        one that no longer keeps time.
        """
        stop()
        hass.data.pop(DATA_TIMED_STATES, None)

    return _unload
