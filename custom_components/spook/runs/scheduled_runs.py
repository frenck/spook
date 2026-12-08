"""Spook - Your homie. Scripts started once, later, restarts included."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

from homeassistant.components.script import DOMAIN as SCRIPT_DOMAIN
from homeassistant.const import (
    ATTR_ENTITY_ID,
    EVENT_HOMEASSISTANT_STARTED,
    SERVICE_TURN_ON,
    STATE_UNAVAILABLE,
)
from homeassistant.core import (
    Context,
    CoreState,
    callback,
    split_entity_id,
    valid_entity_id,
)
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.event import async_track_point_in_utc_time
from homeassistant.helpers.json import json_bytes
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util
from homeassistant.util.hass_dict import HassKey
from homeassistant.util.json import json_loads_object

from ..const import DOMAIN, LOGGER
from ..controls.timed_states import describe_unreadable, read_stored_time

if TYPE_CHECKING:
    from datetime import datetime

    from homeassistant.core import CALLBACK_TYPE, Event, HomeAssistant

# What `script.turn_on` hands the script. Spelled out, the same way Home
# Assistant spells it in the action's own schema.
ATTR_VARIABLES = "variables"

DATA_SCHEDULED_RUNS: HassKey[ScheduledRuns] = HassKey("spook_scheduled_runs")

STORAGE_KEY = f"{DOMAIN}.scheduled_runs"
STORAGE_VERSION = 1

_COULD_NOT_READ_ANY = (
    "Spook could not read the scheduled script runs it wrote down, so none "
    "of them will run; schedule the ones you still want again"
)


@dataclass(frozen=True, slots=True)
class ScheduledRun:
    """One script to start later, and how."""

    #: When to start it, in UTC.
    at: datetime

    #: What the script gets handed, the way it reads back from disk.
    variables: dict[str, Any]

    #: Who asked for it, so the run is theirs in the trace and the logbook.
    #: Nobody, for an automation that asked on its own.
    user_id: str | None

    #: Whether a run whose time passed while Home Assistant was down is
    #: dropped, rather than started once it is back.
    skip_if_missed: bool


def unstorable(variables: Mapping[str, Any]) -> list[str]:
    """Return the names of the variables that cannot be written down.

    Asked one at a time, so the error can say which. Writing them all at
    once would only say that something somewhere could not be.
    """
    names = []

    for name, value in variables.items():
        try:
            json_bytes(value)
        except TypeError:
            names.append(name)

    return sorted(names)


def as_written_down(variables: Mapping[str, Any]) -> dict[str, Any]:
    """Return variables the way they read back from disk.

    The script gets the same before a restart as after one: a time as text,
    a set as a list. Without this, a run that happens to land before a
    restart would see something different from one that lands after.
    """
    return json_loads_object(json_bytes(dict(variables)))


def _read_run(stored: object) -> ScheduledRun | None:
    """Return a record read back from disk, or None if it makes no sense.

    A time that cannot be read is one nobody can tell. Starting a script at
    some moment picked on the word of a damaged file is a change nobody asked
    for, so the record goes, out loud.
    """
    if not isinstance(stored, Mapping):
        return None

    if (at := read_stored_time(stored.get("at"))) is None:
        return None

    variables = stored.get(ATTR_VARIABLES, {})
    if not isinstance(variables, Mapping) or not all(
        isinstance(name, str) for name in variables
    ):
        return None

    user_id = stored.get("user_id")
    if user_id is not None and not isinstance(user_id, str):
        return None

    skip_if_missed = stored.get("skip_if_missed", False)
    if not isinstance(skip_if_missed, bool):
        return None

    return ScheduledRun(
        at=at,
        variables=dict(variables),
        user_id=user_id,
        skip_if_missed=skip_if_missed,
    )


def _read_runs(stored: object) -> dict[str, ScheduledRun]:
    """Return what was scheduled, read back from disk.

    Whatever is in the file, Spook sets up. What makes no sense goes, but
    out loud: a run let go is a script that will not start, and the person
    has to know which ones to schedule again.
    """
    if stored is None:
        return {}

    if not isinstance(stored, Mapping):
        LOGGER.warning(_COULD_NOT_READ_ANY)
        return {}

    runs: dict[str, ScheduledRun] = {}
    unreadable: list[str] = []
    unnamed = 0

    for entity_id, record in stored.items():
        if not _is_script(entity_id):
            # Could have been anything, so it is counted, never printed.
            unnamed += 1
            continue

        if (run := _read_run(record)) is None:
            unreadable.append(entity_id)
            continue

        runs[entity_id] = run

    if unreadable or unnamed:
        LOGGER.warning(
            "Spook could not read what it wrote down about the scheduled "
            "runs of %s, so they will not run; schedule the ones you still "
            "want again",
            describe_unreadable(unreadable, unnamed),
        )

    return runs


def _is_script(entity_id: object) -> bool:
    """Return whether something names a script, the only thing run here."""
    return (
        isinstance(entity_id, str)
        and valid_entity_id(entity_id)
        and split_entity_id(entity_id)[0] == SCRIPT_DOMAIN
    )


def _write_run(run: ScheduledRun) -> dict[str, Any]:
    """Return one record, the way it goes on disk."""
    return {
        "at": run.at.isoformat(),
        ATTR_VARIABLES: run.variables,
        "user_id": run.user_id,
        "skip_if_missed": run.skip_if_missed,
    }


# pylint: disable-next=too-many-instance-attributes
class ScheduledRuns:
    """Starts scripts once, later, and remembers them across a restart.

    A script with a delay does the "later" just fine, until Home Assistant
    restarts in between: then the run is gone, and nothing says so. This
    writes every run down, and picks them up again after a restart.

    One run per script. Asking again for one that has a run moves it, which
    is what pressing "in 30 minutes" twice means.
    """

    def __init__(
        self,
        hass: HomeAssistant,
        store: Store[dict[str, dict[str, Any]]],
    ) -> None:
        """Initialize the register."""
        self._hass = hass
        self._store = store
        self._runs: dict[str, ScheduledRun] = {}
        self._timers: dict[str, CALLBACK_TYPE] = {}
        self._unsub_started: CALLBACK_TYPE | None = None
        self._unsub_registry: CALLBACK_TYPE | None = None
        self._caught_up = False
        self._stopped = False

    async def async_start(self) -> CALLBACK_TYPE:
        """Read back what was scheduled, without starting any of it yet.

        What is due starts once `async_catch_up` is called.
        """
        stored = await self._async_load()

        if self._stopped:
            # Unloaded while the store was being read. Nothing is armed yet,
            # and nothing should be.
            return self.async_stop

        # Whatever was let go here is written over by the save at the end of
        # catching up, so a damaged file is complained about once.
        self._runs = _read_runs(stored)

        # Records are filed under an entity ID, so the register has to hear
        # about the scripts that are renamed or removed.
        self._unsub_registry = self._hass.bus.async_listen(
            er.EVENT_ENTITY_REGISTRY_UPDATED, self._async_registry_changed
        )

        return self.async_stop

    async def async_catch_up(self) -> None:
        """Start what is due, and wait for the rest.

        Starting a script needs the script to be there, and at setup it may
        not be yet. A run that is due waits for Home Assistant to say it has
        finished starting.
        """
        if self._stopped:
            return

        if self._hass.state is CoreState.running:
            await self._async_catch_up()
            return

        self._unsub_started = self._hass.bus.async_listen_once(
            EVENT_HOMEASSISTANT_STARTED, self._async_started
        )

    async def _async_load(self) -> object:
        """Read the records, whatever shape the file is in.

        Home Assistant moves a file that is no JSON at all out of the way by
        itself. One that is JSON but not the shape a store has raises
        instead, and Spook still sets up.
        """
        try:
            return await self._store.async_load()
        except (
            HomeAssistantError,
            KeyError,
            NotImplementedError,
            TypeError,
            ValueError,
        ):
            LOGGER.warning(_COULD_NOT_READ_ANY)
            return None

    @callback
    def async_stop(self) -> None:
        """Stop waiting, without starting anything.

        What is scheduled stays written down, so it is picked up again next
        time.
        """
        self._stopped = True

        for entity_id in list(self._timers):
            self._async_cancel_timer(entity_id)

        if self._unsub_started is not None:
            self._unsub_started()
            self._unsub_started = None

        if self._unsub_registry is not None:
            self._unsub_registry()
            self._unsub_registry = None

    async def async_schedule(
        self,
        entity_id: str,
        run: ScheduledRun,
    ) -> None:
        """Start a script later, replacing a run it already has.

        The wait of the run it replaces goes when the new one is armed. One
        that comes due in between finds its run replaced, and does nothing.
        """
        self._runs[entity_id] = run

        # Written down before the wait starts, so a run that is waited for is
        # always one a restart picks up again. Unloaded while this saves, the
        # wait below is refused, and the next start takes it from the disk.
        await self._async_save()

        self._async_arm(entity_id)

    async def async_cancel(self, entity_id: str) -> bool:
        """Drop the run a script has, and return whether it had one."""
        if not self._async_drop(entity_id):
            return False

        await self._async_save()
        return True

    @callback
    def async_runs(self) -> dict[str, ScheduledRun]:
        """Return every scheduled run, by script, the first one first."""
        return dict(sorted(self._runs.items(), key=lambda item: item[1].at))

    async def _async_started(self, _event: Event) -> None:
        """Home Assistant has finished starting, so the scripts are here."""
        self._unsub_started = None
        await self._async_catch_up()

    async def _async_catch_up(self) -> None:
        """Sort out everything that was scheduled when the lights went out.

        A run whose time passed while Home Assistant was down starts now,
        once, unless it said to skip a missed run. Several start in the
        order of their times, the way they would have.

        Until this is done, a rename only moves a record. The records are
        looked at again after every start, so one renamed in the meantime is
        judged here under its new name, like the rest, and not armed early.
        """
        now = dt_util.utcnow()
        judged: dict[str, ScheduledRun] = {}

        while not self._stopped:
            waiting = [
                (entity_id, run)
                for entity_id, run in self._runs.items()
                if judged.get(entity_id) is not run
            ]
            if not waiting:
                break

            entity_id, run = min(waiting, key=lambda item: item[1].at)
            judged[entity_id] = run

            if self._is_gone(entity_id):
                # Removed while Home Assistant was down, which takes its run
                # along, the same as a removal while it is up.
                LOGGER.debug("Spook dropped the scheduled run of missing %s", entity_id)
                self._async_drop(entity_id)
            elif run.at > now:
                self._async_arm(entity_id)
            elif run.skip_if_missed:
                LOGGER.info(
                    "Spook skipped the run of %s scheduled for %s, because "
                    "Home Assistant was not running at the time and the run "
                    "said to skip it then",
                    entity_id,
                    run.at.isoformat(),
                )
                self._async_drop(entity_id)
            else:
                await self._async_run(entity_id, run)

        if self._stopped:
            # Unloaded partway through, starting one of them.
            return

        self._caught_up = True
        await self._async_save()

    @callback
    def _is_gone(self, entity_id: str) -> bool:
        """Return whether a script is gone for good, not merely away.

        Every script has a unique ID, so a script that exists has a registry
        entry, also while it is disabled.
        """
        return (
            self._hass.states.get(entity_id) is None
            and er.async_get(self._hass).async_get(entity_id) is None
        )

    @callback
    def _async_arm(self, entity_id: str) -> None:
        """Wait until this one is due.

        In UTC, because the wait is a fixed instant: a local time would be
        an hour out, twice a year.
        """
        self._async_cancel_timer(entity_id)

        if self._stopped or (run := self._runs.get(entity_id)) is None:
            return

        self._timers[entity_id] = async_track_point_in_utc_time(
            self._hass, self._async_due(entity_id, run), run.at
        )

    @callback
    def _async_due(self, entity_id: str, run: ScheduledRun) -> CALLBACK_TYPE:
        """Return the callback that starts one script at its time.

        Carrying the run it was set for, because cancelling a wait does not
        recall a callback already on its way. One that arrives after the run
        was moved would otherwise start the script at the old time.
        """

        async def _start(_now: datetime) -> None:
            if self._runs.get(entity_id) is not run:
                return

            self._timers.pop(entity_id, None)
            await self._async_run(entity_id, run)

        return _start

    async def _async_run(self, entity_id: str, run: ScheduledRun) -> None:
        """Start a script, its time being up, and let the record go.

        Through `script.turn_on`, the way anybody starts one, under the user
        who asked for it. That is who the trace and the logbook name, and
        whose rights the actions in the script are checked against, the same
        as if they had started it themselves.

        The record goes before the run is started, not once it is done. A
        script can run for hours, and a restart in the middle of one is not
        a reason to start it again. A record still there while the script
        starts would also follow a rename in that moment, and start it twice.

        Nothing is awaited between the check for an unload and the start, the
        save included: an unload in between would start a script for a Spook
        that is gone.
        """
        if self._stopped:
            # Unloaded, with this one already on its way. It stays written
            # down, for the next start to pick up.
            return

        self._async_drop(entity_id, run)
        self._hass.async_create_task(self._async_save())

        state = self._hass.states.get(entity_id)
        if state is None or state.state == STATE_UNAVAILABLE:
            LOGGER.warning(
                "Spook did not start %s as scheduled, because the script is "
                "not there at the moment; the scheduled run is dropped",
                entity_id,
            )
            return

        try:
            await self._hass.services.async_call(
                SCRIPT_DOMAIN,
                SERVICE_TURN_ON,
                {ATTR_ENTITY_ID: entity_id, ATTR_VARIABLES: dict(run.variables)},
                blocking=True,
                context=Context(user_id=run.user_id),
            )
        except HomeAssistantError:
            # Trying again at some later moment would start it at a time
            # nobody asked for. Said, and let go.
            LOGGER.exception(
                "Spook could not start %s as scheduled; the scheduled run is dropped",
                entity_id,
            )

    @callback
    def _async_registry_changed(
        self,
        event: Event[er.EventEntityRegistryUpdatedData],
    ) -> None:
        """Follow a renamed script, and let go of a removed one."""
        data = event.data
        entity_id = data["entity_id"]

        if data["action"] == "remove":
            if self._async_drop(entity_id):
                self._hass.async_create_task(self._async_save())
            return

        if (old_entity_id := data.get("old_entity_id")) is None:
            return

        if (run := self._runs.pop(old_entity_id, None)) is None:
            return

        self._async_cancel_timer(old_entity_id)
        self._runs[entity_id] = run

        # Until catching up is done, a run may be overdue, and one that said
        # to skip a missed run would start anyway. Catching up judges it.
        if self._caught_up:
            self._async_arm(entity_id)

        self._hass.async_create_task(self._async_save())

    @callback
    def _async_drop(self, entity_id: str, run: ScheduledRun | None = None) -> bool:
        """Drop the run of a script, and return whether there was one.

        Given a run, only that one: a newer one asked for in the meantime
        stays.
        """
        current = self._runs.get(entity_id)
        if current is None or (run is not None and current is not run):
            return False

        del self._runs[entity_id]
        self._async_cancel_timer(entity_id)
        return True

    @callback
    def _async_cancel_timer(self, entity_id: str) -> None:
        """Drop the pending wait for one script, if there is one."""
        if (timer := self._timers.pop(entity_id, None)) is not None:
            timer()

    async def _async_save(self) -> None:
        """Write down what is scheduled."""
        await self._store.async_save(
            {entity_id: _write_run(run) for entity_id, run in self._runs.items()}
        )


@callback
def async_get_scheduled_runs(hass: HomeAssistant) -> ScheduledRuns:
    """Return the shared register."""
    return hass.data[DATA_SCHEDULED_RUNS]


async def async_setup_scheduled_runs(hass: HomeAssistant) -> CALLBACK_TYPE:
    """Start keeping track of scheduled runs, and return the way to stop."""
    store: Store[dict[str, dict[str, Any]]] = Store(hass, STORAGE_VERSION, STORAGE_KEY)
    scheduled_runs = hass.data[DATA_SCHEDULED_RUNS] = ScheduledRuns(hass, store)
    stop = await scheduled_runs.async_start()

    @callback
    def _unload() -> None:
        """Stop, and take the register with it.

        Leaving a stopped register behind would hand the next thing that asks
        one that no longer keeps time.
        """
        stop()
        hass.data.pop(DATA_SCHEDULED_RUNS, None)

    return _unload


async def async_catch_up_scheduled_runs(hass: HomeAssistant) -> None:
    """Start the runs that are due, and wait for the others."""
    await async_get_scheduled_runs(hass).async_catch_up()
