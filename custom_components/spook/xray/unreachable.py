"""Spook - Your homie. X-ray: since when a device is not reachable.

X-ray marks a device not reachable when none of its enabled entities has a
state that says otherwise. This says since when, by exactly that rule, so
the mark and the moment never disagree.

Home Assistant cannot tell. At every start, each entity without a state gets
`unavailable` with the start as its `last_changed`, and every other state
starts over too. So Spook writes the moment down itself, and keeps it over a
restart.

Not the unavailable devices card of `device_availability.py`: that one only
counts a device's own entities, on a loaded integration, once seen reporting.
Two rules, two moments, so two trackers.

Honest at the edges. A moment is exact only when Spook saw the device report
for a while, then saw it go. Every other moment says "at least since": the
first moment Spook saw it not reachable, like after a start without anything
written down, after Spook was off, or for a device enabled again.

Two known limits. A device that came back and went again while Home
Assistant was off keeps the moment it went the first time: nobody saw it
come back. And a polled entity that stays `unknown` for more than a minute
after a reload can still lose an old moment.

Nothing is noted or forgotten while Home Assistant starts. Every entity is
unavailable for a moment then, which is no device that went. Settling looks
at everything once. Nothing changes while it stops either: that is
integrations letting go, and the final write would keep it.

A device that reports again is back only after it did so for a minute. An
entity added again, by a reload or a start, is `unknown` until its first
update says it is unavailable. That flap does not cost the moment the
device went, nor make up an exact one.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime, timedelta
from enum import Enum, auto
from typing import TYPE_CHECKING, Any, Final

from homeassistant.const import (
    EVENT_HOMEASSISTANT_STARTED,
    EVENT_STATE_CHANGED,
    STATE_UNAVAILABLE,
)
from homeassistant.core import CoreState, callback
from homeassistant.helpers import device_registry as dr, entity_registry as er
from homeassistant.helpers.dispatcher import async_dispatcher_send
from homeassistant.helpers.event import async_call_later
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util
from homeassistant.util.hass_dict import HassKey

from ..const import DOMAIN, LOGGER
from .device_availability import SETTLE_AFTER_START
from .parts import async_parts_of, async_whole_of

if TYPE_CHECKING:
    from homeassistant.core import (
        CALLBACK_TYPE,
        Event,
        EventStateChangedData,
        HomeAssistant,
    )

STORAGE_KEY: Final = f"{DOMAIN}.xray_unreachable"
STORAGE_VERSION: Final = 1

DATA_XRAY_UNREACHABLE: HassKey[UnreachableTracker] = HassKey(
    f"{DOMAIN}_xray_unreachable"
)
DATA_XRAY_UNREACHABLE_MEMORY: HassKey[_Memory] = HassKey(
    f"{DOMAIN}_xray_unreachable_memory"
)

#: How long a device reports before it counts as back. When an integration
#: reloads, or Home Assistant starts, an entity is added as `unknown` before
#: its first update says it is unavailable: the default of every entity
#: that is not told otherwise. That is no device that came back, and should
#: not cost the moment it went.
BACK_AFTER: Final = timedelta(minutes=1)

#: Sent with the IDs of the devices that got a moment without a state that
#: changed, at settling. Every other moment comes with a change X-ray hears.
SIGNAL_XRAY_UNREACHABLE_NOTED: Final = f"{DOMAIN}_xray_unreachable_noted"

# Since when is a matter of minutes or days. A few seconds late on disk
# changes nothing, and a reload that flips a device and back never gets
# there at all.
_SAVE_DELAY: Final = 10


@dataclass(frozen=True, slots=True)
class Unreachable:
    """Since when a device is not reachable."""

    #: The moment, or None when nobody knows yet: while Home Assistant
    #: starts, for a device nothing was written down for.
    at: datetime | None
    #: Whether Spook saw it go. Without, it went at this moment or earlier.
    exact: bool

    def as_dict(self) -> dict[str, Any]:
        """Return it the way an answer of X-ray carries it."""
        return {
            "at": self.at.isoformat() if self.at is not None else None,
            "exact": self.exact,
        }


#: Not reachable, and nobody knows since when.
UNKNOWN: Final = Unreachable(at=None, exact=False)


class _Reach(Enum):
    """What the entities of a device say about it."""

    #: One of its enabled entities has a state that is not unavailable.
    REPORTS = auto()
    #: None of its enabled entities does: X-ray marks it not reachable.
    UNREACHABLE = auto()
    #: Nothing to judge: removed, disabled, or without enabled entities.
    NOTHING = auto()


@callback
def _async_reach(hass: HomeAssistant, device_id: str) -> _Reach:
    """Return what the entities of a device say, by X-ray's rule.

    The same rule as `xray.async_device_state`, read from the registries
    instead of the model: this runs without anybody looking at X-ray. That
    includes a part of the device that reports, which says the device is
    reachable too.
    """
    reach = _async_own_reach(hass, device_id)
    if reach is not _Reach.UNREACHABLE:
        return reach

    if any(
        _async_own_reach(hass, part_id) is _Reach.REPORTS
        for part_id in async_parts_of(hass, device_id)
    ):
        return _Reach.REPORTS
    return _Reach.UNREACHABLE


@callback
def _async_own_reach(hass: HomeAssistant, device_id: str) -> _Reach:
    """Return what the entities of a device itself say, without its parts."""
    device = dr.async_get(hass).async_get(device_id)
    if device is None or device.disabled_by is not None:
        return _Reach.NOTHING

    # A composite device ID, which this would resolve to the devices it was
    # split into, is no device in the registry: it never gets here.
    enabled = [
        entry.entity_id
        for entry in er.async_entries_for_device(er.async_get(hass), device_id)
    ]
    if not enabled:
        return _Reach.NOTHING

    for entity_id in enabled:
        state = hass.states.get(entity_id)
        if state is not None and state.state != STATE_UNAVAILABLE:
            return _Reach.REPORTS
    return _Reach.UNREACHABLE


@callback
def _may_change_reach(event_data: EventStateChangedData) -> bool:
    """Return whether a state change can make a device go or come back.

    Called for every state change in the house, so it reads no registry.
    A value that becomes another value cannot.
    """
    old_state = event_data["old_state"]
    new_state = event_data["new_state"]
    if old_state is None or new_state is None:
        return True
    return (old_state.state == STATE_UNAVAILABLE) != (
        new_state.state == STATE_UNAVAILABLE
    )


def _read_memory(stored: object) -> dict[str, Unreachable]:
    """Return what was written down, minus what makes no sense.

    The file can be edited by hand, or come back from an old backup. What is
    dropped here is not known, which is what it was anyway.
    """
    if not isinstance(stored, Mapping):
        if stored is not None:
            LOGGER.debug("Spook could not read since when devices are not reachable")
        return {}

    devices = stored.get("devices")
    if not isinstance(devices, Mapping):
        return {}

    unreachable: dict[str, Unreachable] = {}
    for device_id, noted in devices.items():
        if not isinstance(device_id, str) or not isinstance(noted, Mapping):
            continue

        at = noted.get("at")
        exact = noted.get("exact")
        if not isinstance(at, str) or not isinstance(exact, bool):
            continue

        # Without a zone it is no moment at all. One that looks like a date
        # but is none, like the 30th of February, raises.
        try:
            parsed = dt_util.parse_datetime(at)
        except ValueError:
            continue
        if parsed is None or parsed.tzinfo is None:
            continue

        unreachable[device_id] = Unreachable(at=parsed, exact=exact)

    return unreachable


class _Memory:
    """Since when each device is not reachable, as written down.

    Kept over a reload of Spook: a reload inside the save delay that read
    the disk again would lose what was noted just before.
    """

    def __init__(
        self,
        hass: HomeAssistant | None,
        store: Store[dict[str, Any]] | None,
        stored: object = None,
    ) -> None:
        """Hold what was loaded."""
        self._hass = hass
        self._store = store
        self.unreachable = _read_memory(stored)

        #: When the home is settled after Home Assistant started, in this
        #: run. Not written down: a restart is a new start. Kept here, so a
        #: reload of Spook does not start the wait over, nor skip it.
        self.settles_at: datetime | None = None

        #: Since when each device reports, without a break, as Spook saw it.
        #: Not written down, and cleared when Spook stops: what a device did
        #: while Spook did not look, nobody saw.
        self.reporting_since: dict[str, datetime] = {}

    @property
    def _frozen(self) -> bool:
        """Return whether nothing may change, because Home Assistant stops.

        Integrations let go of their devices then. That is no device going,
        nor one that is back, and the final write would keep it. Every path
        that notes or forgets ends in `async_note` or `async_forget`: those
        two refuse, so no path can miss it.
        """
        return self._hass is not None and self._hass.is_stopping

    @callback
    def async_back(self, device_id: str, now: datetime) -> bool:
        """Return whether a device reported long enough to count as back."""
        since = self.reporting_since.get(device_id)
        return since is not None and now - since >= BACK_AFTER

    @callback
    def async_next_back(self) -> datetime | None:
        """Return when the first noted device that reports again is back.

        None while Home Assistant stops: nothing is forgotten then, so a
        timer for it would only fire again and again.
        """
        if self._frozen:
            return None

        return min(
            (
                since + BACK_AFTER
                for device_id, since in self.reporting_since.items()
                if device_id in self.unreachable
            ),
            default=None,
        )

    @callback
    def async_drop_the_back(self, now: datetime) -> None:
        """Forget the devices that are back."""
        for device_id in [*self.unreachable]:
            if self.async_back(device_id, now):
                self.async_forget(device_id)

    @callback
    def async_note(
        self, device_id: str, unreachable: Unreachable, *, again: bool = False
    ) -> bool:
        """Note a device that is not reachable, and return whether it was new.

        One that was already keeps its moment, unless it went `again`: it
        was back in between.
        """
        if self._frozen or (not again and device_id in self.unreachable):
            return False

        self.unreachable[device_id] = unreachable
        self.async_schedule_save()
        return True

    @callback
    def async_forget(self, device_id: str) -> None:
        """Forget a device: reachable again, disabled or gone."""
        if self._frozen:
            return

        if self.unreachable.pop(device_id, None) is not None:
            self.async_schedule_save()

    @callback
    def async_schedule_save(self) -> None:
        """Write it down, soon."""
        if self._store is not None:
            self._store.async_delay_save(self._data_to_save, _SAVE_DELAY)

    async def async_remove(self) -> None:
        """Remove what is on disk, for Spook being removed."""
        self.unreachable = {}
        if self._store is None:
            return

        # A write landing after the remove would put the file back.
        await self._store.async_save(self._data_to_save())
        await self._store.async_remove()

    @callback
    def _data_to_save(self) -> dict[str, Any]:
        """Return what goes on disk."""
        return {
            "devices": {
                device_id: {
                    "at": unreachable.at.isoformat(),
                    "exact": unreachable.exact,
                }
                for device_id, unreachable in sorted(self.unreachable.items())
                if unreachable.at is not None
            }
        }


class UnreachableTracker:
    """Follows the devices, and notes since when each is not reachable."""

    def __init__(self, hass: HomeAssistant, memory: _Memory) -> None:
        """Follow nothing yet."""
        self._hass = hass
        self._memory = memory
        self._stop_following: list[CALLBACK_TYPE] = []
        # Apart from the rest: once Home Assistant started, it is gone, and
        # stopping it again is an error.
        self._stop_waiting: CALLBACK_TYPE | None = None
        # One timer for the first noted device to be back, not one each.
        self._stop_dropping: CALLBACK_TYPE | None = None

        #: Whether the home is done starting. Until then nothing is noted.
        self.settled = False

        #: The device of each entity that has one, as of the last change.
        #: A removed entity is gone from the registry by the time it is
        #: heard of, and a moved one is on another device.
        self._owners: dict[str, str] = {}

    @callback
    def async_start(self) -> None:
        """Start following, and look at every device once the home settled."""
        self._owners = {
            entry.entity_id: entry.device_id
            for entry in er.async_get(self._hass).entities.values()
            if entry.device_id is not None
        }
        self._stop_following = [
            self._hass.bus.async_listen(
                EVENT_STATE_CHANGED,
                self._async_state_changed,
                event_filter=_may_change_reach,
            ),
            self._hass.bus.async_listen(
                er.EVENT_ENTITY_REGISTRY_UPDATED, self._async_entity_changed
            ),
            self._hass.bus.async_listen(
                dr.EVENT_DEVICE_REGISTRY_UPDATED, self._async_device_changed
            ),
        ]

        # Spook looks from now on: what reports now, it sees reporting. A
        # reload before settling would otherwise see nothing until then.
        now = dt_util.utcnow()
        for device_id in {*self._memory.unreachable, *self._owners.values()}:
            if _async_reach(self._hass, device_id) is _Reach.REPORTS:
                self._memory.reporting_since.setdefault(device_id, now)

        if self._hass.state is not CoreState.running:
            self._stop_waiting = self._hass.bus.async_listen_once(
                EVENT_HOMEASSISTANT_STARTED, self._async_started
            )
            return

        # Spook added or enabled in a home that runs: nothing says when Home
        # Assistant started, maybe a minute ago. So the whole wait.
        if self._memory.settles_at is None:
            self._memory.settles_at = dt_util.utcnow() + SETTLE_AFTER_START

        self._async_settle_at(self._memory.settles_at)

    @callback
    def async_stop(self) -> None:
        """Stop following, and forget who reports: Spook does not look now."""
        self._memory.reporting_since.clear()
        for stop in self._stop_following:
            stop()
        self._stop_following = []
        if self._stop_waiting is not None:
            self._stop_waiting()
            self._stop_waiting = None
        if self._stop_dropping is not None:
            self._stop_dropping()
            self._stop_dropping = None

    @callback
    def _async_started(self, _: Event) -> None:
        """Wait for the home to settle, from the moment Home Assistant started."""
        self._stop_waiting = None
        self._memory.settles_at = dt_util.utcnow() + SETTLE_AFTER_START
        self._async_settle_at(self._memory.settles_at)

    @callback
    def _async_settle_at(self, settles_at: datetime) -> None:
        """Look from this moment on: right away once it passed, else then."""
        if (wait := settles_at - dt_util.utcnow()) <= timedelta(0):
            self._async_settled()
            return

        self._stop_following.append(
            async_call_later(self._hass, wait, self._async_settled)
        )

    @callback
    def _async_settled(self, _: datetime | None = None) -> None:
        """Look at every device once, now the home settled.

        What was written down and is still not reachable keeps its moment.
        What is not reachable without anything written down went while
        Spook did not look: at least since now. And what was written down
        about a device that is reachable again, disabled, or removed while
        Spook was off, goes: the file does not grow.
        """
        LOGGER.debug("The home settled, Spook notes which devices are not reachable")
        self.settled = True
        memory = self._memory
        now = dt_util.utcnow()
        noted: list[str] = []

        for device_id in {*memory.unreachable, *self._owners.values()}:
            reach = _async_reach(self._hass, device_id)
            if reach is _Reach.REPORTS:
                # Reporting since before Spook listened: from now on.
                memory.reporting_since.setdefault(device_id, now)
                continue

            memory.reporting_since.pop(device_id, None)
            if reach is _Reach.UNREACHABLE:
                if memory.async_note(device_id, Unreachable(at=now, exact=False)):
                    noted.append(device_id)
            else:
                memory.async_forget(device_id)

        memory.async_drop_the_back(now)
        self._async_drop_when_back()

        # Unknown since when until now, without a state that changed: X-ray
        # would not know to ask again.
        if noted:
            async_dispatcher_send(self._hass, SIGNAL_XRAY_UNREACHABLE_NOTED, noted)

    @callback
    def _async_drop_when_back(self) -> None:
        """Forget a noted device once it is back, without waiting for a change.

        Left on disk, a restart that finds it gone again would hand it the
        old moment, while Spook saw it back in between.
        """
        if self._stop_dropping is not None:
            return
        if (back_at := self._memory.async_next_back()) is None:
            return

        self._stop_dropping = async_call_later(
            self._hass,
            max(back_at - dt_util.utcnow(), timedelta(0)),
            self._async_drop_the_back,
        )

    @callback
    def _async_drop_the_back(self, now: datetime) -> None:
        """Forget the noted devices that are back, and wait for the next."""
        self._stop_dropping = None
        self._memory.async_drop_the_back(now)
        self._async_drop_when_back()

    @callback
    def _async_check(self, device_id: str, at: datetime) -> None:
        """Look at a device again, and the device it is a part of, and so on.

        A part that goes or comes back can take the device it is in along.
        """
        seen: set[str] = set()
        current: str | None = device_id
        while current is not None and current not in seen:
            seen.add(current)
            self._async_check_one(current, at)
            current = async_whole_of(self._hass, current)

    @callback
    def _async_check_one(self, device_id: str, at: datetime) -> None:
        """Look at one device again, after something changed for it."""
        memory = self._memory
        reach = _async_reach(self._hass, device_id)
        if reach is _Reach.REPORTS:
            # Not back yet: it may be an entity added as `unknown` that is
            # unavailable a moment later. Forgotten once it is back.
            memory.reporting_since.setdefault(device_id, at)
            if self.settled and device_id in memory.unreachable:
                self._async_drop_when_back()
            return

        back = memory.async_back(device_id, at)
        memory.reporting_since.pop(device_id, None)

        # While Home Assistant starts, every entity is unavailable for a
        # moment, or unknown. Nothing is noted or forgotten: settling looks
        # at everything once it is over.
        if not self.settled:
            return

        if reach is _Reach.NOTHING:
            memory.async_forget(device_id)
            return

        # Exact only for a device that was back: one that reported for a
        # moment and went again keeps what was noted, or is not known.
        memory.async_note(device_id, Unreachable(at=at, exact=back), again=back)

    @callback
    def _async_state_changed(self, event: Event[EventStateChangedData]) -> None:
        """Look at the device of an entity that went or came back."""
        if (device_id := self._owners.get(event.data["entity_id"])) is not None:
            self._async_check(device_id, event.time_fired)

    @callback
    def _async_entity_changed(
        self, event: Event[er.EventEntityRegistryUpdatedData]
    ) -> None:
        """Look at the devices an entity left or joined.

        Disabled, removed, or moved to another device, it can leave the device
        with only entities that are unavailable: that device went now.
        """
        data = event.data
        entity_id = data["entity_id"]
        touched = {self._owners.pop(entity_id, None)}
        if (old_entity_id := data.get("old_entity_id")) is not None:
            touched.add(self._owners.pop(old_entity_id, None))

        if data["action"] != "remove" and (
            entry := er.async_get(self._hass).async_get(entity_id)
        ):
            if entry.device_id is not None:
                self._owners[entity_id] = entry.device_id
            touched.add(entry.device_id)

        for device_id in touched:
            if device_id is not None:
                self._async_check(device_id, event.time_fired)

    @callback
    def _async_device_changed(
        self, event: Event[dr.EventDeviceRegistryUpdatedData]
    ) -> None:
        """Forget a device that was removed, disabled, or enabled.

        Enabled again, it was not reachable for X-ray while it was disabled,
        nor seen reporting: whatever it does now went at least since now.
        While Home Assistant starts, settling decides, like for everything
        else then.
        """
        if not self.settled:
            return

        data = event.data
        device_id = data["device_id"]
        if data["action"] == "remove" or (
            data["action"] == "update" and "disabled_by" in data["changes"]
        ):
            self._memory.async_forget(device_id)
            self._memory.reporting_since.pop(device_id, None)
            self._async_check(device_id, event.time_fired)

    @callback
    def async_since(self, device_id: str) -> Unreachable | None:
        """Return since when a device is not reachable, or None when it is."""
        if _async_reach(self._hass, device_id) is not _Reach.UNREACHABLE:
            return None

        # Not in it: not settled yet, and nothing was written down.
        return self._memory.unreachable.get(device_id, UNKNOWN)


@callback
def async_unreachable_since(hass: HomeAssistant, device_id: str) -> Unreachable | None:
    """Return since when a device is not reachable.

    None when it is reachable by X-ray's rule, disabled, unknown to Home
    Assistant, or when Spook is not loaded.
    """
    if (tracker := hass.data.get(DATA_XRAY_UNREACHABLE)) is None:
        return None
    return tracker.async_since(device_id)


async def _async_load_memory(hass: HomeAssistant) -> _Memory:
    """Return the memory, loaded from disk once per run of Home Assistant."""
    if (memory := hass.data.get(DATA_XRAY_UNREACHABLE_MEMORY)) is not None:
        return memory

    store: Store[dict[str, Any]] = Store(hass, STORAGE_VERSION, STORAGE_KEY)
    memory = hass.data[DATA_XRAY_UNREACHABLE_MEMORY] = _Memory(
        hass, store, await store.async_load()
    )
    return memory


async def async_setup_xray_unreachable(hass: HomeAssistant) -> CALLBACK_TYPE:
    """Start noting since when devices are not reachable, and return how to stop."""
    tracker = hass.data[DATA_XRAY_UNREACHABLE] = UnreachableTracker(
        hass, await _async_load_memory(hass)
    )
    tracker.async_start()

    @callback
    def _async_stop() -> None:
        """Stop, and take it along: a stopped one answers nobody."""
        tracker.async_stop()
        if hass.data.get(DATA_XRAY_UNREACHABLE) is tracker:
            del hass.data[DATA_XRAY_UNREACHABLE]

    return _async_stop


async def async_remove_xray_unreachable(hass: HomeAssistant) -> None:
    """Remove what Spook wrote down, for Spook being removed."""
    if (memory := hass.data.pop(DATA_XRAY_UNREACHABLE_MEMORY, None)) is not None:
        await memory.async_remove()
        return

    # Not loaded in this run, like Spook disabled before the restart.
    await Store(hass, STORAGE_VERSION, STORAGE_KEY).async_remove()
