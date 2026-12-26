"""Spook - Your homie. The numbers of a sensor's window, kept in memory.

Conditions in Home Assistant are asked without waiting: only their setup
can wait. So a value history condition cannot ask the recorder when it is
checked. Its numbers are read when it is set up, and read again each time
the recorder has worked out the next 5 minutes of statistics, and at
midnight, when the periods turn over.

The check works out the window again, ending where the recorder's
statistics end. When that is not the window the numbers in memory are
about, the numbers are not known yet: a new read starts, and the check
never answers from an old window. Right after a whole 5 minutes, the
recorder is still working out the last of them, a few seconds: the window
ends 5 minutes earlier until it is done. A time trigger at 08:00 is the
most common one there is, and gets an answer. A recorder further behind
than that gets none.

Conditions asking about the same sensor, window and comparison share one
entry; it is let go when the last of them is unloaded.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, Final

from homeassistant.const import (
    EVENT_HOMEASSISTANT_STOP,
    EVENT_RECORDER_5MIN_STATISTICS_GENERATED,
)
from homeassistant.core import CALLBACK_TYPE, Event, HomeAssistant, callback
from homeassistant.helpers.event import async_track_time_change
from homeassistant.helpers.recorder import get_instance
from homeassistant.util import dt as dt_util
from homeassistant.util.hass_dict import HassKey

from ..const import DOMAIN, LOGGER
from .history import (
    WINDOW_IN_THE_LAST,
    WINDOW_PERIOD,
    HistoryNotKnownError,
    async_check_recorded,
)
from .value_history import (
    STATISTICS_STEP,
    EntityValues,
    Windows,
    async_read_values,
    floor_to,
    value_windows,
)

if TYPE_CHECKING:
    from datetime import datetime

# How long a condition's setup waits for its numbers. The automation is not
# held up longer than this; the read goes on after, and until it is in the
# condition says it does not know yet.
SETUP_WAITS: Final = 10

DATA_VALUE_HISTORY: HassKey[ValueHistoryCache] = HassKey("spook_value_history")

type EntryKey = tuple[str, tuple[str, Any], str | None]


def entry_key(
    entity_id: str, window: dict[str, Any], compared_to: str | None
) -> EntryKey:
    """Return what makes two conditions ask the same thing."""
    if WINDOW_IN_THE_LAST in window:
        return (
            entity_id,
            (WINDOW_IN_THE_LAST, window[WINDOW_IN_THE_LAST].total_seconds()),
            compared_to,
        )
    return entity_id, (WINDOW_PERIOD, window[WINDOW_PERIOD]), compared_to


@dataclass(slots=True, eq=False)
class ValueHistoryEntry:  # pylint: disable=too-many-instance-attributes
    """The numbers of one sensor, for one window and comparison."""

    hass: HomeAssistant
    entity_id: str
    window: dict[str, Any]
    compared_to: str | None
    users: set[object] = field(default_factory=set)
    # The windows the answer is about, and the answer: the numbers, or why
    # they are not known. `None` until a read is in.
    windows: Windows | None = None
    answer: EntityValues | HistoryNotKnownError | None = None
    # Where the recorder's statistics ended at the read of that answer.
    compiled_until: datetime | None = None
    # The read going on, and the windows it is for.
    loading: asyncio.Task[None] | None = None
    loading_for: Windows | None = None
    # Asked to read again while a read was going on.
    read_again: bool = False

    def expected_windows(
        self, now: datetime, compiled_until: datetime | None = None
    ) -> Windows:
        """Return the windows the answer has to be about, now."""
        return value_windows(
            self.window,
            self.compared_to,
            now,
            keep_days=get_instance(self.hass).keep_days,
            compiled_until=compiled_until,
        )

    def _recorder_done_until(self, now: datetime) -> datetime | None:
        """Return where the statistics end, when only the last 5 minutes are missing.

        Those the recorder works out a few seconds after they end. Further
        behind, the recorder is stuck or stopped, and the window of now is
        asked for: that one is not known.
        """
        if self.compiled_until is None:
            return None
        if self.compiled_until < floor_to(now, STATISTICS_STEP) - STATISTICS_STEP:
            return None
        return self.compiled_until

    @callback
    def async_answer(self, now: datetime) -> EntityValues:
        """Return the numbers for the window of now, or raise why not.

        Never from another window: then a read starts, and the numbers are
        not known yet.
        """
        expected = self.expected_windows(now, self._recorder_done_until(now))
        # Right after midnight nothing of today is worked out: the read
        # starts once the recorder has the first 5 minutes.
        if expected.empty:
            raise HistoryNotKnownError(
                translation_domain=DOMAIN, translation_key="value_history_not_yet"
            )

        if self.windows == expected and self.answer is not None:
            if isinstance(self.answer, HistoryNotKnownError):
                raise self.answer
            return self.answer

        if self.loading_for != expected:
            self.async_refresh()
        raise HistoryNotKnownError(
            translation_domain=DOMAIN, translation_key="value_history_not_yet"
        )

    @callback
    def async_refresh(self) -> None:
        """Read the numbers again, in the background.

        A read for the same windows already going on is enough, unless it
        comes back short or empty. One for windows that are gone makes way.
        """
        expected = self.expected_windows(dt_util.utcnow())
        if expected.empty:
            return

        if self.loading is not None and not self.loading.done():
            if self.loading_for == expected:
                self.read_again = True
                return
            self.loading.cancel()

        self.loading_for = expected
        self.loading = self.hass.async_create_background_task(
            self._async_read(expected),
            f"Spook reads the value history of {self.entity_id}",
            eager_start=True,
        )

    async def _async_read(self, windows: Windows) -> None:
        """Read the numbers for the windows, and keep them."""
        while True:
            self.read_again = False
            try:
                read, values = await async_read_values(
                    self.hass, self.entity_id, windows
                )
            except HistoryNotKnownError as err:
                # Nothing there yet can be a read that came too early as well.
                if self.read_again:
                    continue
                LOGGER.debug(
                    "Could not read the value history of %s: %s", self.entity_id, err
                )
                self._async_keep(windows, err)
                return

            if read.compiled_until is not None and read.compiled_until >= windows.end:
                self._async_keep(windows, values, read.compiled_until)
                return

            # Right after a whole 5 minutes the recorder is still working out
            # the last of them. Kept, that answer would be short of its end:
            # the recorder says when it is done, and that reads again. Did it
            # say so during this read? Then this read may just have missed it.
            if not self.read_again:
                return

    @callback
    def _async_keep(
        self,
        windows: Windows,
        answer: EntityValues | HistoryNotKnownError,
        compiled_until: datetime | None = None,
    ) -> None:
        """Keep an answer, unless a read for newer windows started meanwhile."""
        if self.loading_for != windows:
            return
        self.windows = windows
        self.answer = answer
        self.compiled_until = compiled_until

    @callback
    def async_stop(self) -> None:
        """Stop reading."""
        if self.loading is not None and not self.loading.done():
            self.loading.cancel()
        self.loading = None
        self.loading_for = None


@dataclass(slots=True, eq=False)
class ValueHistoryCache:
    """Every entry in use, and what tells them to read again."""

    hass: HomeAssistant
    entries: dict[EntryKey, ValueHistoryEntry] = field(default_factory=dict)
    unsubscribers: list[CALLBACK_TYPE] = field(default_factory=list)
    stop_with_home_assistant: CALLBACK_TYPE | None = None

    @callback
    def async_start(self) -> None:
        """Read again whenever the recorder has new statistics, and at midnight."""
        self.unsubscribers = [
            self.hass.bus.async_listen(
                EVENT_RECORDER_5MIN_STATISTICS_GENERATED, self._async_statistics_ready
            ),
            # Every period starts at midnight: a day, a week, a month, a year.
            async_track_time_change(
                self.hass, self._async_midnight, hour=0, minute=0, second=0
            ),
        ]
        # Automations let go of their conditions when Home Assistant stops,
        # but not necessarily before the clock stops ticking.
        self.stop_with_home_assistant = self.hass.bus.async_listen_once(
            EVENT_HOMEASSISTANT_STOP, self._async_home_assistant_stops
        )

    @callback
    def async_stop(self) -> None:
        """Stop listening."""
        for unsubscribe in self.unsubscribers:
            unsubscribe()
        self.unsubscribers = []
        if self.stop_with_home_assistant is not None:
            self.stop_with_home_assistant()
            self.stop_with_home_assistant = None

    @callback
    def _async_home_assistant_stops(self, _event: Event) -> None:
        """Stop listening, and stop every read."""
        # Heard once, so it is not there to stop listening to any more.
        self.stop_with_home_assistant = None
        self.async_stop()
        for entry in self.entries.values():
            entry.async_stop()

    @callback
    def _async_statistics_ready(self, _event: Event) -> None:
        """Read every entry again: the window moved, or more is known."""
        for entry in self.entries.values():
            entry.async_refresh()

    @callback
    def _async_midnight(self, _now: datetime) -> None:
        """Read the entries about a period again: a new one started."""
        for entry in self.entries.values():
            if WINDOW_PERIOD in entry.window:
                entry.async_refresh()


async def async_use_value_history(
    hass: HomeAssistant,
    entity_id: str,
    window: dict[str, Any],
    compared_to: str | None,
) -> tuple[ValueHistoryEntry, CALLBACK_TYPE]:
    """Get the shared entry for a sensor, window and comparison.

    Waits a while for its first read. Returns the entry and what to call
    to let it go. Raises `HistoryNotKnownError` when the recorder cannot
    tell anything about this sensor: then there is nothing to keep.
    """
    # Busy or switched off may pass; not kept at all does not.
    async_check_recorded(hass, entity_id)

    if (cache := hass.data.get(DATA_VALUE_HISTORY)) is None:
        cache = hass.data[DATA_VALUE_HISTORY] = ValueHistoryCache(hass)
        cache.async_start()

    key = entry_key(entity_id, window, compared_to)
    user = object()
    if (entry := cache.entries.get(key)) is None:
        entry = cache.entries[key] = ValueHistoryEntry(
            hass, entity_id, window, compared_to
        )
        entry.async_refresh()
    entry.users.add(user)

    @callback
    def _async_release() -> None:
        entry.users.discard(user)
        if entry.users:
            return
        entry.async_stop()
        if cache.entries.get(key) is entry:
            del cache.entries[key]
        if not cache.entries:
            cache.async_stop()
            if hass.data.get(DATA_VALUE_HISTORY) is cache:
                del hass.data[DATA_VALUE_HISTORY]

    if (loading := entry.loading) is not None and not loading.done():
        # Waited for rather than awaited: a read that makes way for a newer
        # one is cancelled, and that is not this setup being cancelled.
        try:
            await asyncio.wait({loading}, timeout=SETUP_WAITS)
        except asyncio.CancelledError:
            # Cancelled while waiting: nobody gets the release, so let go
            # here, or the entry outlives its real users.
            _async_release()
            raise

    return entry, _async_release
