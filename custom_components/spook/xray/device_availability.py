"""Spook - Your homie. Which devices dropped off, and since when.

For the unavailable devices card and badge. A list on a dashboard of what
is broken is a detection with a face, so the rule is written against every
way a device looks unavailable without being gone:

- A device is gone when every enabled entity of its own (the ones of the
  config entry the device belongs to) is `unavailable`. One entity that
  still reports, `unknown` included, is the device talking. A helper or a
  template attached to the device is not its own and does not count.
- Only on a loaded config entry, and never with a restored entity among
  them: that is an integration not there, reloading, or retrying to set up,
  which is one integration with a problem, not a device that went.
- Only a device Spook saw report a value at least once. A device whose
  entities never had one, like Spook's own cloud switches in a home without
  Home Assistant Cloud, never dropped off: it never was on.
- Nothing new is judged until a while after Home Assistant started. At every
  start, entities come up unavailable and not restored, until their device
  says it is there.

When it went is written down, on disk. The state of an unavailable entity
starts over at every restart of Home Assistant, so it cannot tell. Spook
notes the moment it saw a device go, and keeps it over a restart. A device
that went while Home Assistant was off gets the moment Spook first saw it
gone after the start: it may have gone earlier, never later.

What carries Spook's label and who may read what is not decided here: that
is per frontend, see the subscription in `ectoplasms/homeassistant/websocket/`.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any, Final

from homeassistant.config_entries import (
    SIGNAL_CONFIG_ENTRY_CHANGED,
    ConfigEntryState,
)
from homeassistant.const import (
    EVENT_HOMEASSISTANT_STARTED,
    EVENT_STATE_CHANGED,
    STATE_UNAVAILABLE,
    STATE_UNKNOWN,
)
from homeassistant.core import CoreState, callback
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
    label_registry as lr,
)
from homeassistant.helpers.debounce import Debouncer
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.helpers.event import async_call_later
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util
from homeassistant.util.hass_dict import HassKey

from ..base.listeners import async_listen_once_tracked
from ..base.settings import SIGNAL_EXCLUSION_LABEL_CHANGED, SIGNAL_EXCLUSIONS_CHANGED
from ..const import DOMAIN, LOGGER

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import (
        CALLBACK_TYPE,
        Event,
        EventStateChangedData,
        HomeAssistant,
        State,
    )

STORAGE_KEY: Final = f"{DOMAIN}.device_availability"
STORAGE_VERSION: Final = 1

DATA_DEVICE_AVAILABILITY: HassKey[DeviceAvailability] = HassKey(
    f"{DOMAIN}_device_availability"
)
DATA_DEVICE_MEMORY: HassKey[_Memory] = HassKey(f"{DOMAIN}_device_availability_memory")

#: How long after Home Assistant started nothing new is judged. Seen on a
#: real start: every MQTT entity came up unavailable, not restored, for a
#: second, until its availability message arrived. Other integrations take
#: longer to reconnect. Nothing on the card is that quick anyway: it waits a
#: day by default.
SETTLE_AFTER_START: Final = timedelta(minutes=5)

# A reload, or a start, makes entities unavailable for a moment. Looking at
# most this often lets most of those moments pass unseen, and a busy home
# is one look for many changes.
_COOLDOWN: Final = 5

# When a device went is a matter of minutes or days. A few seconds late on
# disk changes nothing.
_SAVE_DELAY: Final = 10

# What takes an entity away from the device it was its own entity of.
_TAKES_IT_AWAY: Final = frozenset({"disabled_by", "device_id", "config_entry_id"})


@dataclass(frozen=True, slots=True)
class GoneDevice:
    """A device that dropped off."""

    device_id: str
    config_entry_id: str
    #: The integration it belongs to, like `mqtt`.
    domain: str
    #: When Spook saw it go. It may have gone earlier, never later.
    since: datetime
    #: Its own entities, which decide who may see it, and the label.
    entity_ids: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class Judged:
    """A device Spook judges, on a loaded config entry: one that reports, or one it saw report."""

    device_id: str
    config_entry_id: str
    entity_ids: tuple[str, ...]


def _read_memory(stored: object) -> tuple[set[str], dict[str, datetime]]:
    """Return what was written down, minus what makes no sense.

    The file can be edited by hand, or come back from an old backup. What is
    dropped here starts over, which only ever shows a device later, never
    sooner.
    """
    if not isinstance(stored, Mapping):
        if stored is not None:
            LOGGER.debug("Spook could not read which devices dropped off")
        return set(), {}

    seen_ids = stored.get("seen")
    seen = (
        {device_id for device_id in seen_ids if isinstance(device_id, str)}
        if isinstance(seen_ids, list)
        else set()
    )

    gone: dict[str, datetime] = {}
    stored_gone = stored.get("gone")
    if isinstance(stored_gone, Mapping):
        for device_id, since in stored_gone.items():
            if not isinstance(device_id, str) or not isinstance(since, str):
                continue

            # Without a zone it is no moment at all. One that looks like a
            # date but is none, like the 30th of February, raises.
            try:
                parsed = dt_util.parse_datetime(since)
            except ValueError:
                continue
            if parsed is None or parsed.tzinfo is None:
                continue

            # Gone, so it was seen. A file that says otherwise is believed
            # on the part that keeps a device off the card.
            if device_id in seen:
                gone[device_id] = parsed

    return seen, gone


class _Memory:
    """Which devices Spook saw report, and when the gone ones went.

    Kept over a reload of Spook, like the lasts of Spook's happiness: a
    reload inside the save delay that read the disk again would start from
    before the latest sighting.
    """

    def __init__(
        self, store: Store[dict[str, Any]] | None, stored: object = None
    ) -> None:
        """Hold what was loaded."""
        self._store = store
        self.seen, self.gone = _read_memory(stored)

        #: When a device that reported last had its own entities change, by
        #: device ID. Not written down: after a restart, the states say the
        #: start, which is later anyway.
        self.reported_at: dict[str, datetime] = {}

        #: When the home is settled after Home Assistant started, in this
        #: run. Not written down: a restart is a new start. Kept here, so a
        #: reload of Spook does not start the wait over, nor skip it.
        self.settles_at: datetime | None = None

    @callback
    def async_seen(self, device_id: str) -> None:
        """Note a device that reported a value."""
        if device_id not in self.seen:
            self.seen.add(device_id)
            self.async_schedule_save()

    @callback
    def async_back(self, device_id: str, *, seen: bool) -> None:
        """Note a device that reports, so it is not gone."""
        if seen:
            self.async_seen(device_id)
        if self.gone.pop(device_id, None) is not None:
            self.async_schedule_save()

    @callback
    def async_gone(self, device_id: str, since: datetime) -> datetime:
        """Note a device that is gone, and return since when.

        The first time counts: one that stays gone keeps the moment it went.
        """
        if (noted := self.gone.get(device_id)) is not None:
            return noted

        # An entity that still reported went away, disabled or removed: the
        # rest were unavailable for longer, but the device was there until
        # then.
        if (reported_at := self.reported_at.pop(device_id, None)) is not None:
            since = max(since, reported_at)

        self.gone[device_id] = since
        self.async_schedule_save()
        return since

    @callback
    def async_forget(self, device_id: str) -> None:
        """Forget a device all the way, so it starts over."""
        if device_id in self.seen or device_id in self.gone:
            self.seen.discard(device_id)
            self.gone.pop(device_id, None)
            self.async_schedule_save()
        self.reported_at.pop(device_id, None)

    @callback
    def async_forget_all_but(
        self, own: Mapping[str, object], device_registry: dr.DeviceRegistry
    ) -> None:
        """Forget the devices that are no longer there to judge.

        Removed or disabled: forgotten all the way, so one that comes back
        starts over. One with no enabled entity of its own left is not gone
        either, whatever it was.
        """
        for device_id in [*self.seen]:
            if device_id in own:
                continue

            device = device_registry.async_get(device_id)
            if device is None or device.disabled_by is not None:
                self.async_forget(device_id)
            elif self.gone.pop(device_id, None) is not None:
                self.async_schedule_save()

    @callback
    def async_schedule_save(self) -> None:
        """Write it down, soon."""
        if self._store is not None:
            self._store.async_delay_save(self._data_to_save, _SAVE_DELAY)

    async def async_remove(self) -> None:
        """Remove what is on disk, for Spook being removed."""
        self.seen = set()
        self.gone = {}
        if self._store is None:
            return

        # A write landing after the remove would put the file back.
        await self._store.async_save(self._data_to_save())
        await self._store.async_remove()

    @callback
    def _data_to_save(self) -> dict[str, Any]:
        """Return what goes on disk."""
        return {
            "seen": sorted(self.seen),
            "gone": {
                device_id: since.isoformat() for device_id, since in self.gone.items()
            },
        }


def _reports_a_value(state: State) -> bool:
    """Return whether a state is a value: not unavailable, not unknown.

    Unknown is an entity that is there with nothing to tell yet. Enough to
    say a device did not drop off, not enough to say it ever was on.
    """
    return state.state not in (STATE_UNAVAILABLE, STATE_UNKNOWN)


@callback
def _may_change_availability(event_data: EventStateChangedData) -> bool:
    """Return whether a state change can make a device go or come back.

    A value that becomes another value cannot. Called for every state change
    in the house, so it reads no registry.
    """
    old_state = event_data["old_state"]
    new_state = event_data["new_state"]
    if old_state is None or new_state is None:
        return True

    return (
        new_state.state == STATE_UNAVAILABLE
        or old_state.state in (STATE_UNAVAILABLE, STATE_UNKNOWN)
        or old_state.attributes.get("restored") is True
    )


class DeviceAvailability:  # pylint: disable=too-many-instance-attributes
    """Follows the devices, and tells who listens when the gone ones change."""

    def __init__(self, hass: HomeAssistant, memory: _Memory) -> None:
        """Follow nothing yet."""
        self._hass = hass
        self._memory = memory
        self._stop_following: list[CALLBACK_TYPE] = []
        self._stopped = False

        #: Whether the home is done starting. Until then, nobody is told of
        #: a gone device: a row that is gone a second later is one that
        #: flashed up.
        self.settled = False

        #: The devices that dropped off, by device ID.
        self.gone: dict[str, GoneDevice] = {}

        #: The devices judged right now, gone or not, by config entry ID.
        #: How a card tells that every device of one integration is gone.
        self.judged: dict[str, list[Judged]] = {}

        #: The device of each own entity, as of the last look.
        self._owners: dict[str, str] = {}

        self._listeners: dict[object, tuple[CALLBACK_TYPE, CALLBACK_TYPE]] = {}
        self._debouncer: Debouncer[None] = Debouncer(
            hass,
            LOGGER,
            cooldown=_COOLDOWN,
            immediate=False,
            function=self._async_look,
        )

    @callback
    def async_start(self) -> None:
        """Start following, and look once the home settled."""
        self._stop_following = [
            self._hass.bus.async_listen(
                EVENT_STATE_CHANGED,
                self._async_state_changed,
                event_filter=_may_change_availability,
            ),
            self._hass.bus.async_listen(
                er.EVENT_ENTITY_REGISTRY_UPDATED, self._async_entity_changed
            ),
            self._hass.bus.async_listen(
                dr.EVENT_DEVICE_REGISTRY_UPDATED, self._async_device_changed
            ),
            # Not for the gone devices, for what a frontend leaves out: the
            # label, on a device or an area, or the label itself. And the
            # list, below.
            self._hass.bus.async_listen(
                ar.EVENT_AREA_REGISTRY_UPDATED, self._async_something_changed
            ),
            self._hass.bus.async_listen(
                lr.EVENT_LABEL_REGISTRY_UPDATED, self._async_something_changed
            ),
            # Every state an entry goes through, and one added or removed.
            async_dispatcher_connect(
                self._hass, SIGNAL_CONFIG_ENTRY_CHANGED, self._async_something_changed
            ),
            # Spook's own list, and which label is Spook's.
            async_dispatcher_connect(
                self._hass, SIGNAL_EXCLUSIONS_CHANGED, self._async_something_changed
            ),
            async_dispatcher_connect(
                self._hass,
                SIGNAL_EXCLUSION_LABEL_CHANGED,
                self._async_something_changed,
            ),
        ]

        # What reports already. Seen on a real start: MQTT devices said they
        # were there before Spook listened, and were never seen.
        self._async_look()

        if self._hass.state is not CoreState.running:
            self._stop_following.append(
                async_listen_once_tracked(
                    self._hass, EVENT_HOMEASSISTANT_STARTED, self._async_started
                )
            )
            return

        # Spook added or enabled in a home that runs: nothing says when Home
        # Assistant started, maybe a minute ago. So the whole wait.
        if self._memory.settles_at is None:
            self._memory.settles_at = dt_util.utcnow() + SETTLE_AFTER_START

        self._async_settle_at(self._memory.settles_at)

    @callback
    def _async_started(self, _: Event) -> None:
        """Wait for the home to settle, from the moment Home Assistant started."""
        self._memory.settles_at = dt_util.utcnow() + SETTLE_AFTER_START
        self._async_settle_at(self._memory.settles_at)

    @callback
    def _async_settle_at(self, settles_at: datetime) -> None:
        """Judge from this moment on: right away once it passed, else then."""
        if (wait := settles_at - dt_util.utcnow()) <= timedelta(0):
            self._async_settled()
            return

        self._stop_following.append(
            async_call_later(self._hass, wait, self._async_settled)
        )

    @callback
    def _async_settled(self, _: datetime | None = None) -> None:
        """Look at which devices dropped off, now the home settled."""
        LOGGER.debug("The home settled, Spook looks at which devices dropped off")
        self.settled = True
        self._async_look()

    @callback
    def async_stop(self) -> None:
        """Stop following, and tell whoever listens."""
        self._stopped = True
        self._debouncer.async_shutdown()
        for stop in self._stop_following:
            stop()
        self._stop_following = []

        for key in list(self._listeners):
            if (listener := self._listeners.pop(key, None)) is not None:
                _changed, stopped = listener
                stopped()

    @callback
    def async_listen(
        self, changed: CALLBACK_TYPE, stopped: CALLBACK_TYPE
    ) -> CALLBACK_TYPE:
        """Call `changed` after every look, `stopped` when this stops.

        After every look and not only when the gone devices change: what a
        frontend shows also depends on the label, which a look follows too.
        Returns what stops listening.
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
    def _async_something_changed(self, *_: Any) -> None:
        """Look again, once things are quiet for a moment."""
        self._debouncer.async_schedule_call()

    @callback
    def _async_entity_changed(
        self, event: Event[er.EventEntityRegistryUpdatedData]
    ) -> None:
        """Note the moment a device loses an entity that reports, and look again.

        Disabled, removed, or moved to another device or integration, it can
        leave the device with only entities that were unavailable for days.
        That device went now, not days ago. A rename, or an entity that was
        unavailable itself, changes nothing.
        """
        data = event.data
        entity_id = data["entity_id"]
        leaves = data["action"] == "remove" or (
            data["action"] == "update"
            and not _TAKES_IT_AWAY.isdisjoint(data["changes"])
        )
        # Whose it was before: a removed entity is gone from the registry,
        # and a moved one is on another device by now.
        device_id = self._owners.get(entity_id)
        state = self._hass.states.get(entity_id)
        if (
            leaves
            and device_id is not None
            and device_id not in self._memory.gone
            and (state is None or state.state != STATE_UNAVAILABLE)
        ):
            self._memory.reported_at[device_id] = dt_util.utcnow()

        self._debouncer.async_schedule_call()

    @callback
    def _async_device_changed(
        self, event: Event[dr.EventDeviceRegistryUpdatedData]
    ) -> None:
        """Forget a device that was disabled or enabled, and look again soon.

        Right away, because one enabled again before the look would still be
        there to judge, and keep the moment it went before. Either way round:
        the two events can come in one go, and the registry says enabled for
        both by then.
        """
        data = event.data
        if data["action"] == "update" and "disabled_by" in data["changes"]:
            self._memory.async_forget(data["device_id"])

        self._debouncer.async_schedule_call()

    @callback
    def _async_state_changed(self, event: Event[EventStateChangedData]) -> None:
        """Note a device that reports, right away, and look again soon.

        Right away, because a device that sends its first value and goes a
        second later would be gone before the look, and never seen. And one
        that comes back and goes again before the look went again: it does
        not keep the moment it went the first time.
        """
        self._debouncer.async_schedule_call()

        # A restored state is unavailable too: a reload is no device back.
        new_state = event.data["new_state"]
        if new_state is None or new_state.state == STATE_UNAVAILABLE:
            return

        entry = er.async_get(self._hass).async_get(event.data["entity_id"])
        device = (
            dr.async_get(self._hass).async_get(entry.device_id)
            if entry is not None and entry.device_id is not None
            else None
        )
        config_entry = (
            self._hass.config_entries.async_get_entry(device.config_entry_id)
            if device is not None
            else None
        )
        # Its own entity, not a helper put on the device, on its integration
        # while that is loaded, and not one of Spook's own devices, which are
        # never judged.
        if (
            config_entry is not None
            and config_entry.domain != DOMAIN
            and config_entry.state is ConfigEntryState.LOADED
            and entry.config_entry_id == config_entry.entry_id
        ):
            self._memory.async_back(device.id, seen=_reports_a_value(new_state))
            # New since the last look, it may leave before the next one.
            self._owners[event.data["entity_id"]] = device.id

    @callback
    def _async_own_entities(self) -> dict[str, list[str]]:
        """Return the enabled entities of each device that are its own.

        Its own: of the config entry the device belongs to. A template or a
        helper put on the device says nothing about whether it is there.
        """
        device_registry = dr.async_get(self._hass)
        own: dict[str, list[str]] = {}
        for entry in er.async_get(self._hass).entities.values():
            if entry.disabled_by is not None or entry.device_id is None:
                continue

            device = device_registry.async_get(entry.device_id)
            if (
                device is None
                or device.disabled_by is not None
                or entry.config_entry_id != device.config_entry_id
            ):
                continue

            own.setdefault(entry.device_id, []).append(entry.entity_id)

        return own

    @callback
    def _async_entry_to_judge(self, device_id: str) -> ConfigEntry | None:
        """Return the config entry of a device that can be judged right now.

        None for Spook's own devices, and for one whose integration is not
        loaded. Whatever was noted about it stays.
        """
        device = dr.async_get(self._hass).async_get(device_id)
        config_entry = (
            self._hass.config_entries.async_get_entry(device.config_entry_id)
            if device is not None
            else None
        )

        # Spook's own devices: Spook knows why they are unavailable.
        if config_entry is None or config_entry.domain == DOMAIN:
            return None

        # Setting up, reloading, retrying or failed: the integration has a
        # problem, or is on its way.
        if config_entry.state is not ConfigEntryState.LOADED:
            return None

        return config_entry

    @callback
    def _async_look(self) -> None:
        """Work out which devices are gone, and tell whoever listens.

        Also while the home settles, for the devices that report: a device
        that says it is there says the truth at any moment. Only one that
        looks gone has to wait for the home to settle before it is noted.
        """
        if self._stopped:
            return

        memory = self._memory
        gone: dict[str, GoneDevice] = {}
        judged: dict[str, list[Judged]] = {}
        own = self._async_own_entities()
        self._owners = {
            entity_id: device_id
            for device_id, entity_ids in own.items()
            for entity_id in entity_ids
        }

        for device_id, entity_ids in own.items():
            if (config_entry := self._async_entry_to_judge(device_id)) is None:
                continue

            maybe_states = [
                self._hass.states.get(entity_id) for entity_id in entity_ids
            ]
            reporting = [
                state
                for state in maybe_states
                if state is not None and state.state != STATE_UNAVAILABLE
            ]
            if reporting:
                memory.async_back(
                    device_id, seen=any(_reports_a_value(state) for state in reporting)
                )

            # An entity with no state yet, or a restored one: whether the
            # device is gone cannot be told yet.
            states = [
                state
                for state in maybe_states
                if state is not None and state.attributes.get("restored") is not True
            ]
            complete = len(states) == len(entity_ids)

            # One that talks counts for its integration, seen or not. One seen
            # before counts too, all its states there or not: not known to be
            # gone, the integration is not known to be gone as a whole.
            if not reporting and device_id not in memory.seen:
                continue

            judged.setdefault(config_entry.entry_id, []).append(
                Judged(device_id, config_entry.entry_id, tuple(entity_ids))
            )
            if reporting or not complete or not self.settled:
                continue

            gone[device_id] = GoneDevice(
                device_id=device_id,
                config_entry_id=config_entry.entry_id,
                domain=config_entry.domain,
                # The last of its entities to go: right now when Spook saw
                # it happen, the start of Home Assistant when it went while
                # Home Assistant was off.
                since=memory.async_gone(
                    device_id, max(state.last_changed for state in states)
                ),
                entity_ids=tuple(entity_ids),
            )

        memory.async_forget_all_but(own, dr.async_get(self._hass))

        if not self.settled:
            return

        self.gone = gone
        self.judged = judged
        for listener_changed, _stopped in list(self._listeners.values()):
            listener_changed()


async def _async_load_memory(hass: HomeAssistant) -> _Memory:
    """Return the memory, loaded from disk once per run of Home Assistant."""
    if (memory := hass.data.get(DATA_DEVICE_MEMORY)) is not None:
        return memory

    store: Store[dict[str, Any]] = Store(hass, STORAGE_VERSION, STORAGE_KEY)
    memory = hass.data[DATA_DEVICE_MEMORY] = _Memory(store, await store.async_load())
    return memory


async def async_setup_device_availability(hass: HomeAssistant) -> CALLBACK_TYPE:
    """Start following which devices dropped off, and return how to stop."""
    availability = hass.data[DATA_DEVICE_AVAILABILITY] = DeviceAvailability(
        hass, await _async_load_memory(hass)
    )
    availability.async_start()

    @callback
    def _async_stop() -> None:
        """Stop, and take it along: a stopped one answers nobody."""
        availability.async_stop()
        if hass.data.get(DATA_DEVICE_AVAILABILITY) is availability:
            del hass.data[DATA_DEVICE_AVAILABILITY]

    return _async_stop


@callback
def async_get_device_availability(hass: HomeAssistant) -> DeviceAvailability | None:
    """Return what follows the devices, or None while Spook is not loaded."""
    return hass.data.get(DATA_DEVICE_AVAILABILITY)


async def async_remove_device_availability(hass: HomeAssistant) -> None:
    """Remove what Spook wrote down about devices, for Spook being removed."""
    if (memory := hass.data.pop(DATA_DEVICE_MEMORY, None)) is not None:
        await memory.async_remove()
        return

    # Not loaded in this run, like Spook disabled before the restart.
    await Store(hass, STORAGE_VERSION, STORAGE_KEY).async_remove()
