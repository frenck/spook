"""Spook - Your homie."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime
import math
from typing import TYPE_CHECKING, Any

from homeassistant.components.sensor import UNIT_CONVERTERS
from homeassistant.const import (
    ATTR_DEVICE_CLASS,
    ATTR_UNIT_OF_MEASUREMENT,
    EVENT_CORE_CONFIG_UPDATE,
)
from homeassistant.core import CALLBACK_TYPE, Event, callback
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.event import (
    EventStateChangedData,
    async_track_point_in_utc_time,
    async_track_state_change_event,
)
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util
from homeassistant.util.hass_dict import HassKey

from .const import DOMAIN, REPEAT_AFTER_DONE

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant, State

STORAGE_VERSION = 1


@dataclass(slots=True)
class _Kept:
    """What one task knows, kept across reloads.

    In memory, next to the Store that has it on disk. A reload starts from
    what is kept here, not from the disk: a save still on its way does not
    make it count from an older state.
    """

    store: Store[dict[str, Any]]
    data: dict[str, Any] | None = None


_KEPT: HassKey[dict[str, _Kept]] = HassKey(DOMAIN)


def _kept(hass: HomeAssistant, entry_id: str) -> _Kept:
    """Return what one task keeps.

    One Store per task, kept across reloads. A removal of the helper then
    goes through the same Store as a save that is still on its way, and
    waits for it: the file stays gone.
    """
    kept = hass.data.setdefault(_KEPT, {})
    if entry_id not in kept:
        kept[entry_id] = _Kept(Store(hass, STORAGE_VERSION, f"{DOMAIN}.{entry_id}"))
    return kept[entry_id]


async def async_remove_store(hass: HomeAssistant, entry_id: str) -> None:
    """Forget a task that was deleted."""
    await _kept(hass, entry_id).store.async_remove()
    hass.data[_KEPT].pop(entry_id)


def _reached(position: float, target: float) -> bool:
    """Return whether ``position`` reached ``target``.

    Readings with decimals make floats with leftovers: done at 0.14, every
    1, is due at 1.1400000000000001. Rounded the same way as what remains,
    a task is due the moment that reads 0, and not a hair later.
    """
    return round(position - target, 6) >= 0


class RecurringTask:  # pylint: disable=too-many-instance-attributes
    """One task: when it was last done, and when it is due again.

    Counts days on the calendar, or, with a source, whatever the source
    counts, like hours of runtime. Either way, a moment is a position on a
    line that only goes up: a day, or a reading of the source. Due is a
    position on that same line, and the task is due once it is reached.

    A Store keeps it, not the entities: three entities share one task, and a
    press of done is on disk right away, not at the next save of restored
    states. It survives a reload and a change of options the same way.
    """

    def __init__(
        self,
        hass: HomeAssistant,
        entry_id: str,
        *,
        interval: float,
        repeat: str,
        source: str | None,
    ) -> None:
        """Initialize the task."""
        self.hass = hass
        self._kept = _kept(hass, entry_id)
        self._store = self._kept.store

        self.repeat = repeat
        # A source given by its registry ID is followed by its entity ID:
        # that is what the state machine knows it by.
        registry = er.async_get(hass)
        self.source = (
            er.async_resolve_entity_id(registry, source) or source if source else None
        )
        # What the source is kept by: its registry ID, which a rename keeps.
        # A renamed source is the same counter, another source is a
        # different one. Taken now: a save that lands after a rename still
        # says which counter it was.
        self._source_id = self.source
        if self.source and (source_entry := registry.async_get(self.source)):
            self._source_id = source_entry.id
        # Days on the calendar are whole days.
        self.interval: float = interval if source else int(interval)

        self.last_done: datetime | None = None
        # The reading of the source when it was done, to count from again
        # after the interval changes.
        self.done_reading: float | None = None
        # None: due as soon as there is a position to compare it with.
        self.due: float | None = None

        # The unit the task counts in: the one the source had when the task
        # first read it. Readings in another unit are converted to it.
        self.unit: str | None = None

        # What the source says right now. Not kept: a source that is not
        # there after a restart is a task that cannot tell.
        self.reading: float | None = None
        self.device_class: str | None = None

        self._listeners: list[CALLBACK_TYPE] = []
        self._unsubscribes: list[CALLBACK_TYPE] = []
        self._unsubscribe_due_timer: CALLBACK_TYPE | None = None

    @property
    def counts_days(self) -> bool:
        """Return whether this task counts days, rather than a source."""
        return self.source is None

    @property
    def is_due(self) -> bool | None:
        """Return whether the task is due, or None if it cannot tell."""
        if (position := self._position()) is None:
            return None
        if self.due is None:
            return self.last_done is None
        return _reached(position, self.due)

    @property
    def next_due(self) -> datetime | None:
        """Return the moment a task that counts days is due: midnight, local.

        Counting whole days on the calendar and turning only the day into a
        moment is what keeps "every 7 days" at midnight, even across the
        night the clocks change.
        """
        if not self.counts_days or self.due is None:
            return None
        return dt_util.start_of_local_day(date.fromordinal(int(self.due)))

    @property
    def remaining(self) -> float | None:
        """Return how much the source still has to count, below 0 if overdue."""
        if self.counts_days or self.due is None or self.reading is None:
            return None
        # Readings with decimals make floats with leftovers, like 41.99999999.
        return round(self.due - self.reading, 6)

    def _position(self) -> float | None:
        """Return where the task stands now: today, or the reading."""
        if self.counts_days:
            return dt_util.now().date().toordinal()
        return self.reading

    def _done_position(self) -> float | None:
        """Return where the task stood when it was last done."""
        if not self.counts_days:
            return self.done_reading
        if self.last_done is None:
            return None
        return dt_util.as_local(self.last_done).date().toordinal()

    def _basis(self) -> dict[str, Any]:
        """Return what the due position was worked out from."""
        return {
            "interval": self.interval,
            "repeat": self.repeat,
            "source": self._source_id,
        }

    async def async_load(self) -> None:
        """Pick up where the task was left, and work out when it is due."""
        if (data := self._kept.data) is None:
            data = await self._store.async_load() or {}

        if last_done := data.get("last_done"):
            self.last_done = dt_util.parse_datetime(last_done)

        basis = data.get("basis") or {}
        if basis.get("source") == self._basis()["source"]:
            self.done_reading = data.get("done_reading")
            self.unit = data.get("unit")

        if basis == self._basis():
            self.due = data.get("due")
            return

        # New, or the options changed: count from the last time it was done,
        # with the interval as it is now.
        self.due = None
        if self.counts_days:
            today = dt_util.now().date().toordinal()
            if self.last_done is None:
                self.due = today
            else:
                done_on = dt_util.as_local(self.last_done).date().toordinal()
                self.due = done_on + self.interval
        elif self.last_done is not None and self.done_reading is not None:
            self.due = self.done_reading + self.interval
        await self._async_save()

    async def async_done(self) -> None:
        """Mark the task done, now."""
        position = self._position()
        self.due = None if position is None else self._next_due(position)
        self.last_done = dt_util.utcnow()
        self.done_reading = self.reading
        await self._async_save()
        self._async_update()

    async def async_done_on(self, day: date) -> None:
        """Mark the task done on a day gone by: forgot to press done.

        Counts from that day, whatever the repeat. A task with a source
        counts from the reading now: what it said on that day is not known.
        """
        self.last_done = dt_util.start_of_local_day(day)
        if self.counts_days:
            self.due = day.toordinal() + self.interval
        else:
            self.done_reading = self.reading
            self.due = None if self.reading is None else self.reading + self.interval
        await self._async_save()
        self._async_update()

    def _next_due(self, position: float) -> float:
        """Return the next due position, for a task done at ``position``."""
        if (
            self.repeat == REPEAT_AFTER_DONE
            or self.last_done is None
            or self.due is None
        ):
            return position + self.interval

        # Keeping the rhythm. Done again on the same day, or at the same
        # reading: a second press, not the next round done early.
        if self._done_position() == position:
            return self.due

        # Done ahead of a round that is not even close: that round stays.
        if _reached(self.due - self.interval, position):
            return self.due

        # Done for the round that was due, early or late. Rounds missed
        # altogether are skipped, not piled up.
        next_due = self.due + self.interval
        if _reached(position, next_due):
            rounds = math.floor((position - next_due) / self.interval) + 1
            # The division can come out a hair off, either way. The rounded
            # comparison has the last word: the next due is not reached yet,
            # and the one before it is.
            if _reached(position, next_due + rounds * self.interval):
                rounds += 1
            elif not _reached(position, next_due + (rounds - 1) * self.interval):
                rounds -= 1
            next_due += rounds * self.interval
        return next_due

    @callback
    def async_start(self) -> None:
        """Start following the source, and the clock."""
        if self.source:
            self._async_read(self.hass.states.get(self.source))
            self._unsubscribes.append(
                async_track_state_change_event(
                    self.hass, self.source, self._async_source_changed
                )
            )
        else:
            # Midnight moves with the time zone of the home.
            self._unsubscribes.append(
                self.hass.bus.async_listen(
                    EVENT_CORE_CONFIG_UPDATE, self._async_core_config_updated
                )
            )
        self._async_schedule_due()

    @callback
    def async_stop(self) -> None:
        """Stop following anything."""
        while self._unsubscribes:
            self._unsubscribes.pop()()
        if self._unsubscribe_due_timer:
            self._unsubscribe_due_timer()
            self._unsubscribe_due_timer = None

    @callback
    def async_add_listener(self, update: CALLBACK_TYPE) -> CALLBACK_TYPE:
        """Call ``update`` on every change, until the returned call."""
        self._listeners.append(update)

        @callback
        def _remove() -> None:
            self._listeners.remove(update)

        return _remove

    @callback
    def _async_update(self) -> None:
        """Tell the entities, and set the clock for the next due."""
        self._async_schedule_due()
        for update in list(self._listeners):
            update()

    @callback
    def _async_core_config_updated(self, _: Event) -> None:
        """Move midnight along with a new time zone."""
        self._async_update()

    @callback
    def _async_schedule_due(self) -> None:
        """Wake up at the moment a task that counts days becomes due."""
        if self._unsubscribe_due_timer:
            self._unsubscribe_due_timer()
            self._unsubscribe_due_timer = None

        if (next_due := self.next_due) is None or next_due <= dt_util.now():
            return

        @callback
        def _async_became_due(_: datetime) -> None:
            self._unsubscribe_due_timer = None
            self._async_update()

        self._unsubscribe_due_timer = async_track_point_in_utc_time(
            self.hass, _async_became_due, dt_util.as_utc(next_due)
        )

    @callback
    def _async_source_changed(self, event: Event[EventStateChangedData]) -> None:
        """Take in a new reading of the source."""
        self._async_read(event.data["new_state"])
        self._async_update()

    @callback
    def _async_read(self, state: State | None) -> None:
        """Take in what the source says, if it is a number."""
        self.reading = None
        if state is None:
            return

        unit = state.attributes.get(ATTR_UNIT_OF_MEASUREMENT)
        self.device_class = state.attributes.get(ATTR_DEVICE_CLASS)
        try:
            reading = float(state.state)
        except ValueError:
            return
        if not math.isfinite(reading):
            return

        if self.unit is None:
            # A counter without a unit has nothing to keep here.
            if unit is not None:
                self.unit = unit
                self._async_save_soon()
        elif unit != self.unit:
            # Hours shown as minutes now, say. Converted back, the count goes
            # on. A unit without a way back is a task that cannot tell.
            converter = UNIT_CONVERTERS.get(self.device_class)
            if (
                converter is None
                or unit not in converter.VALID_UNITS
                or self.unit not in converter.VALID_UNITS
            ):
                return
            reading = converter.convert(reading, unit, self.unit)
        self.reading = reading

        # Done while the source could not tell, or never done at all: count
        # from the first reading there is.
        if self.due is None:
            self.due = reading + (self.interval if self.last_done else 0)
            self.done_reading = reading if self.last_done else None
            self._async_save_soon()

    async def _async_save(self) -> None:
        """Write what the task knows to disk."""
        self._kept.data = self._data()
        await self._store.async_save(self._kept.data)

    @callback
    def _async_save_soon(self) -> None:
        """Keep what the task knows, and write it to disk a moment later."""
        self._kept.data = self._data()
        self._store.async_delay_save(self._data, 0)

    @callback
    def _data(self) -> dict[str, Any]:
        """Return what the task knows, the way it is kept."""
        return {
            "basis": self._basis(),
            "done_reading": self.done_reading,
            "due": self.due,
            "last_done": self.last_done.isoformat() if self.last_done else None,
            "unit": self.unit,
        }
