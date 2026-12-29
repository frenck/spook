"""Spook - Your homie. The recent history of an entity, kept in memory.

Conditions in Home Assistant are asked without waiting: only their setup
can wait. So a history condition cannot ask the recorder when it is
checked. It loads its window once, when it is set up, and keeps up with
what happens from then on. Conditions about the same entity share one
buffer; it reaches as far back as the longest of their windows, and is let
go when the last of them is unloaded.

The order of the setup is the point. The live listener goes on first, then
the recorder is asked: whatever happens during the question is caught live,
and the rows of the answer from that moment on are dropped. What happened
just before the listener went on is still in the recorder's queue, so that
is flushed (or read from the queue, before the recorder is ready) first.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Final

from homeassistant.core import CALLBACK_TYPE, Event, HomeAssistant, callback
from homeassistant.helpers.event import async_track_state_change_event
from homeassistant.helpers.recorder import get_instance
from homeassistant.util import dt as dt_util
from homeassistant.util.hass_dict import HassKey

from ..const import DOMAIN, LOGGER
from .history import (
    NOT_TOLD,
    Change,
    HistoryNotKnownError,
    async_check_recorded,
    async_flush,
    async_read_changes,
    changes_from_states,
    without_repeats,
)

if TYPE_CHECKING:
    from homeassistant.helpers.event import EventStateChangedData

# How long a condition's setup waits for its history. The automation is not
# held up longer than this; the history keeps loading after, and until it is
# there the condition says it does not know yet.
SETUP_WAITS: Final = 10

# How long after a failed load it is tried again, when asked.
RETRY_AFTER: Final = timedelta(minutes=1)

DATA_HISTORY_BUFFERS: HassKey[dict[str, HistoryBuffer]] = HassKey(
    "spook_history_buffers"
)


@dataclass(slots=True, eq=False)
class HistoryBuffer:  # pylint: disable=too-many-instance-attributes
    """The changes of one entity, from `known_from` on, kept up live."""

    hass: HomeAssistant
    entity_id: str
    # How far back each user of the buffer needs it, by who asked.
    reaches: dict[object, timedelta] = field(default_factory=dict)
    changes: list[Change] = field(default_factory=list)
    # From when on the changes are complete. `None` until the first load is in.
    known_from: datetime | None = None
    # What arrived live while the first load ran.
    live_during_load: list[Change] | None = None
    # Loading further back: the far end stays put until that is in, so what
    # the read covers and what the buffer holds still meet.
    extending: bool = False
    loading: asyncio.Task[None] | None = None
    failed_at: datetime | None = None
    unsubscribe: CALLBACK_TYPE | None = None

    @property
    def reach(self) -> timedelta:
        """Return how far back the buffer must reach: the longest window wins."""
        return max(self.reaches.values(), default=timedelta())

    @callback
    def async_start(self) -> None:
        """Listen first, then load."""
        self.unsubscribe = async_track_state_change_event(
            self.hass, [self.entity_id], self._async_changed
        )
        self.async_load()

    @callback
    def async_stop(self) -> None:
        """Stop listening and loading."""
        if self.unsubscribe is not None:
            self.unsubscribe()
            self.unsubscribe = None
        if self.loading is not None and not self.loading.done():
            self.loading.cancel()
        self.loading = None

    @callback
    def async_load(self) -> None:
        """Load what is missing at the far end, in the background."""
        if self.loading is not None and not self.loading.done():
            return
        self.failed_at = None
        self.loading = self.hass.async_create_background_task(
            self._async_load(),
            f"Spook loads the history of {self.entity_id}",
            eager_start=True,
        )

    async def _async_load(self) -> None:
        """Load the changes from the far end of the reach to what is known."""
        now = dt_util.utcnow()
        instance = get_instance(self.hass)
        # Never further back than the recorder keeps: before that, nothing
        # is answered anyway.
        start = max(now - self.reach, now - timedelta(days=instance.keep_days))

        first_load = self.known_from is None
        if first_load:
            self.live_during_load = []
            end = None
        else:
            if self.known_from is not None and start >= self.known_from:
                return
            end = self.known_from
            self.extending = True

        try:
            queued = instance.async_get_queued_states([self.entity_id])
            # A recorder that is ready writes what it has queued: waited for,
            # the read has it. One that is not ready yet hands its queue.
            if queued is None:
                await async_flush(self.hass)
            loaded = await async_read_changes(self.hass, self.entity_id, start, end)
        except HistoryNotKnownError as err:
            LOGGER.debug("Could not load the history of %s: %s", self.entity_id, err)
            self.failed_at = dt_util.utcnow()
            if first_load:
                self.live_during_load = None
            return
        finally:
            self.extending = False

        if queued:
            loaded = with_queued(
                loaded, changes_from_states(queued.get(self.entity_id, [])), start
            )

        if first_load:
            live = self.live_during_load or []
            self.live_during_load = None
            if live:
                # What arrived live is the truth from its first moment on.
                loaded = [
                    change for change in loaded if change.timestamp < live[0].timestamp
                ]
            self.changes = without_repeats([*loaded, *live])
        else:
            self._async_add_older(loaded, end)  # type: ignore[arg-type]

        self.known_from = start
        self._async_trim()

        # A condition with a longer window came along while this loaded.
        if (
            self.reaches
            and now - self.reach < start
            and start > now - timedelta(days=instance.keep_days)
        ):
            self.hass.loop.call_soon(self.async_load)

    @callback
    def _async_add_older(self, loaded: list[Change], end: datetime) -> None:
        """Put changes from before where the read ended in front of the buffer.

        The buffer holds the state at that moment (and the one that carried
        through it, when that was unavailable or unknown): the read has those
        too, at their own moments, so the buffer's copies go.
        """
        end_ts = end.timestamp()
        older = [change for change in loaded if change.timestamp < end_ts]
        if not older:
            return

        newer = [change for change in self.changes if change.timestamp >= end_ts]
        self.changes = merged(older, newer)

    @callback
    def _async_changed(self, event: Event[EventStateChangedData]) -> None:
        """Keep up with a change of the entity."""
        new_state = event.data["new_state"]
        old_state = event.data["old_state"]
        if (
            new_state is not None
            and old_state is not None
            and new_state.state == old_state.state
        ):
            return

        change = (
            Change(new_state.last_changed_timestamp, new_state.state)
            if new_state is not None
            else Change(event.time_fired_timestamp, None)
        )
        if self.live_during_load is not None:
            self.live_during_load.append(change)
            return
        # Nothing known, after a load that failed: the next load reads these
        # from the recorder, so they are not piled up meanwhile.
        if self.known_from is None:
            return
        if self.changes and self.changes[-1].state == change.state:
            return
        self.changes.append(change)
        self._async_trim()

    @callback
    def _async_trim(self, now: datetime | None = None) -> None:
        """Drop what no window reaches any more.

        The last change before the far end stays: it is the state the entity
        was in there, also when a change lands exactly on it. When that one
        is unavailable or unknown, the last ordinary state before it stays as
        well: that is the one that carries through.
        """
        if self.known_from is None or self.extending:
            return
        cut = (now or dt_util.utcnow()) - self.reach
        if cut <= self.known_from:
            return

        cut_ts = cut.timestamp()
        boundary = 0
        for index, change in enumerate(self.changes):
            if change.timestamp >= cut_ts:
                break
            boundary = index

        # Only what carries through matters of what came before the boundary:
        # unavailable and unknown in between go, or flapping grows forever.
        kept = []
        if self.changes and self.changes[boundary].state in NOT_TOLD:
            kept = next(
                (
                    [change]
                    for change in reversed(self.changes[:boundary])
                    if change.state not in NOT_TOLD
                ),
                [],
            )
        if boundary:
            self.changes[:boundary] = kept
        self.known_from = cut

    @callback
    def async_changes(self, now: datetime) -> tuple[list[Change], datetime]:
        """Return the changes and from when they are complete.

        `now` is the moment the caller asks about. The clock is not read
        again here: that is a little later, and the start of the longest
        window would be let go just before it is asked for. Issue #3465.

        Raises `HistoryNotKnownError` while the history is loading, or after
        loading it failed (then it is tried again, after a while).
        """
        # A failed load is tried again after a while: the first one, and one
        # reaching further back for a longer window. Meanwhile, what is
        # loaded keeps answering the windows it covers.
        if (
            self.failed_at is not None
            and dt_util.utcnow() - self.failed_at >= RETRY_AFTER
        ):
            self.async_load()

        if self.known_from is None:
            if self.failed_at is not None:
                raise HistoryNotKnownError(
                    translation_domain=DOMAIN, translation_key="history_could_not_load"
                )
            raise HistoryNotKnownError(
                translation_domain=DOMAIN, translation_key="history_loading"
            )

        self._async_trim(now)
        return self.changes, self.known_from


def merged(*sources: list[Change]) -> list[Change]:
    """Return changes from several sources in order of time, each once.

    The same change in two sources, like a state both queued and written by
    the time it was read, counts once. Different states at the same moment
    keep the order they came in.
    """
    combined: list[Change] = []
    for source in sources:
        # Only what an earlier source has already: within one, a state can
        # come back at the very same moment.
        earlier = set(combined)
        combined.extend(change for change in source if change not in earlier)
    return without_repeats(sorted(combined, key=lambda change: change.timestamp))


def with_queued(
    loaded: list[Change], queued: list[Change], start: datetime
) -> list[Change]:
    """Return what was read with what is still queued, in order of time.

    The recorder hands the state at the start of a read stamped with that
    start, not with when it began. A queued change from before the start is
    newer than anything written, so it is the state at the start instead.
    When that queued change is unavailable or unknown, the written state
    is what it carries through, so that one stays in front of it.
    """
    start_ts = start.timestamp()
    if queued_before := [change for change in queued if change.timestamp < start_ts]:
        first = queued_before[0].timestamp
        replaced = [change for change in loaded if first <= change.timestamp < start_ts]
        loaded = [
            change for change in loaded if not first <= change.timestamp < start_ts
        ]

        carried = [
            change
            for change in replaced
            if not change.before_kept and change.state not in NOT_TOLD
        ]
        if queued_before[0].state in NOT_TOLD and carried:
            loaded.append(Change(first, carried[-1].state))

    return without_repeats(
        sorted(_after_overlap(loaded, queued), key=lambda change: change.timestamp)
    )


def _after_overlap(loaded: list[Change], queued: list[Change]) -> list[Change]:
    """Return the queue after what was read, without what is in both.

    The recorder may have written the first of the queue by the time it was
    read: that part ends what was read too. Only that part goes. A state
    that comes back at the very same moment is a change of its own.
    """
    for overlap in range(min(len(loaded), len(queued)), 0, -1):
        if loaded[-overlap:] == queued[:overlap]:
            return [*loaded, *queued[overlap:]]
    return [*loaded, *queued]


async def async_use_history_buffer(
    hass: HomeAssistant, entity_id: str, reach: timedelta
) -> tuple[HistoryBuffer, CALLBACK_TYPE]:
    """Get the shared buffer of an entity, reaching at least this far back.

    Waits a while for its history to load. Returns the buffer and what to
    call to let it go. Raises `HistoryNotKnownError` when the recorder does
    not keep this entity; then there is nothing to buffer.
    """
    async_check_recorded(hass, entity_id)

    buffers = hass.data.setdefault(DATA_HISTORY_BUFFERS, {})
    user = object()
    if (buffer := buffers.get(entity_id)) is None:
        buffer = buffers[entity_id] = HistoryBuffer(hass, entity_id)
        buffer.reaches[user] = reach
        buffer.async_start()
    else:
        longer = reach > buffer.reach
        buffer.reaches[user] = reach
        if longer and buffer.known_from is not None:
            buffer.async_load()

    @callback
    def _async_release() -> None:
        buffer.reaches.pop(user, None)
        if buffer.reaches:
            return
        buffer.async_stop()
        if buffers.get(entity_id) is buffer:
            del buffers[entity_id]

    if (loading := buffer.loading) is not None and not loading.done():
        try:
            async with asyncio.timeout(SETUP_WAITS):
                await asyncio.shield(loading)
        except TimeoutError:
            LOGGER.debug("The history of %s is still loading", entity_id)
        except BaseException:
            # Cancelled, or failed, while waiting: nobody gets the release,
            # so let go here, or the buffer outlives its real users.
            _async_release()
            raise

    return buffer, _async_release
