"""Spook - Your homie. Discovery's ears for infrared.

Home Assistant has integrations for remote controls of some makers, and
receivers that hear every button pressed in the room. Nothing puts the two
together. This listener follows the receivers Home Assistant has, as they
come and go, and runs what they hear through the decoders the catalog names,
from the library Home Assistant ships. A match goes to discovery.

It keeps nothing: the timings are decoded in the callback and dropped. What
it holds for a while is which commands of a rule a receiver heard, as
numbers, for a minute or five, and only for the rules that need more than
one. Then it forgets them, also when nothing else is pressed. Never logged,
never stored. What a household watches, and when, is nobody's business.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, Final

from homeassistant.const import EVENT_COMPONENT_LOADED, STATE_UNAVAILABLE
from homeassistant.core import callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.event import (
    TrackStates,
    async_call_later,
    async_track_state_change_filtered,
)

from ...const import LOGGER
from ..infrared import InfraredServiceInfo, read_rule
from ..schema import KIND_ADDRESS, KIND_EXCLUSIVE, KIND_FRAME

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable
    from datetime import datetime

    from homeassistant.components.infrared import InfraredReceivedSignal
    from homeassistant.core import (
        CALLBACK_TYPE,
        Event,
        EventStateChangedData,
        HomeAssistant,
    )
    from homeassistant.setup import EventComponentLoaded

    from ..entries import CatalogEntry
    from ..infrared import ReadRule

INFRARED_DOMAIN: Final = "infrared"

# Fewer timings than any frame a decoder takes: a lone mark, a repeat code,
# noise. Thrown out before a single decoder runs. NEC's repeat code is four,
# the shortest command any rule names is a Sony one of 25.
SHORTEST_FRAME: Final = 20

# How long the commands of a rule are counted, from the first one heard.
# The research behind the rules: two buttons within a minute for an address
# one maker has, three within five minutes when makers share it.
WINDOW_SECONDS: Final = {KIND_ADDRESS: 60, KIND_EXCLUSIVE: 300}


@callback
def _is_infrared(event_data: EventComponentLoaded) -> bool:
    """Return whether the integration just set up is Home Assistant's infrared."""
    return event_data["component"] == INFRARED_DOMAIN


@dataclass(frozen=True, slots=True)
class _Rule:
    """A rule of an entry, read into what the library has."""

    entry: CatalogEntry
    read: ReadRule


@dataclass(slots=True)
class _Window:
    """The distinct commands of one rule a receiver heard, for a while."""

    #: What forgets them before their time is up, once a card went up.
    forget: CALLBACK_TYPE
    heard: set[int] = field(default_factory=set)


# pylint: disable-next=too-many-instance-attributes
class InfraredListener:
    """Follow the receivers, and report the remote controls of the catalog."""

    def __init__(
        self,
        hass: HomeAssistant,
        catalog: Iterable[CatalogEntry],
        found: Callable[[CatalogEntry, InfraredServiceInfo], None],
        gone: Callable[[str], None],
    ) -> None:
        """Set up the listener, without listening yet.

        `found` hears of every remote control that matches an entry, with
        the entry. `gone` hears the entity ID of every receiver that left.
        """
        self._hass = hass
        self._catalog = tuple(entry for entry in catalog if entry.infrared)
        self._found = found
        self._gone = gone

        self._following = False
        self._rules: list[_Rule] = []

        # Counts the stops, so a start still reading its rules knows it was
        # stopped in the meantime.
        self._stops = 0

        # Receivers listened to, with what stops listening to each.
        self._receivers: dict[str, CALLBACK_TYPE] = {}
        self._unsubscribe: list[CALLBACK_TYPE] = []

        # The counting per receiver and rule, and the shared-address rules a
        # receiver heard a command outside the table for: those stay silent
        # there, until discovery stops. Also when the receiver drops off the
        # network for a moment: the other maker's remote is still in the room.
        self._windows: dict[tuple[str, int], _Window] = {}
        self._vetoed: set[tuple[str, int]] = set()

    @property
    def receivers(self) -> set[str]:
        """Return the receivers listened to right now."""
        return set(self._receivers)

    async def async_start(self) -> None:
        """Start following the receivers, once Home Assistant's infrared is there."""
        if not self._catalog:
            return

        if INFRARED_DOMAIN not in self._hass.config.components:
            LOGGER.debug("Discovery waits for Home Assistant to set up infrared")
            self._unsubscribe.append(
                self._hass.bus.async_listen(
                    EVENT_COMPONENT_LOADED,
                    self._async_infrared_loaded,
                    event_filter=_is_infrared,
                )
            )
            return

        await self._async_follow()

    async def async_stop(self) -> None:
        """Stop listening to every receiver, and forget what was counted."""
        for unsubscribe in self._unsubscribe:
            unsubscribe()
        self._unsubscribe.clear()

        for unsubscribe in self._receivers.values():
            unsubscribe()
        self._receivers.clear()

        for window in self._windows.values():
            window.forget()
        self._windows.clear()
        self._vetoed.clear()
        self._rules.clear()
        self._following = False
        self._stops += 1

    async def _async_infrared_loaded(self, _event: Event[EventComponentLoaded]) -> None:
        """Start following the receivers, now that Home Assistant has infrared."""
        await self._async_follow()

    def _read_rules(self) -> list[_Rule]:
        """Return the rules the library can hear. Imports, so not in the loop."""
        return [
            _Rule(entry=entry, read=read)
            for entry in self._catalog
            for rule in entry.infrared
            if (read := read_rule(rule)) is not None
        ]

    async def _async_follow(self) -> None:
        """Read the rules, and follow the receivers there are and will be."""
        if self._following:
            return

        self._following = True
        stops = self._stops

        # Read now, not with the catalog: the library comes along with Home
        # Assistant's infrared integration. A rule it cannot hear stays off.
        try:
            rules = await self._hass.async_add_executor_job(self._read_rules)
        # pylint: disable-next=broad-exception-caught
        except Exception:  # noqa: BLE001
            LOGGER.exception("Discovery could not read its infrared rules")
            rules = []

        # Stopped while the rules were read: what was read is old news.
        if stops != self._stops:
            return
        if not rules:
            self._following = False
            return
        self._rules = rules

        # Imported here, for the same reason.
        # pylint: disable-next=import-outside-toplevel
        from homeassistant.components.infrared import (  # noqa: PLC0415
            async_get_receivers,
        )

        # Followed the way Home Assistant's own integrations follow a receiver:
        # listened to while it is there and available. Removed or reloaded,
        # a receiver leaves a restored state behind that is unavailable.
        tracker = async_track_state_change_filtered(
            self._hass,
            TrackStates(all_states=False, entities=set(), domains={INFRARED_DOMAIN}),
            self._async_state_changed,
        )
        self._unsubscribe.append(tracker.async_remove)
        for receiver in async_get_receivers(self._hass):
            if self._is_available(receiver):
                self._async_listen_to(receiver)

    @callback
    def _is_available(self, entity_id: str) -> bool:
        """Return whether an infrared entity is there, and available."""
        state = self._hass.states.get(entity_id)
        return state is not None and state.state != STATE_UNAVAILABLE

    @callback
    def _async_state_changed(self, event: Event[EventStateChangedData]) -> None:
        """Listen to a receiver that came or came back, stop for one that left."""
        entity_id = event.data["entity_id"]
        new_state = event.data["new_state"]
        if new_state is None or new_state.state == STATE_UNAVAILABLE:
            self._async_stop_listening_to(entity_id)
            return

        if entity_id in self._receivers:
            return

        # Imported here: the library it brings along is only there when Home
        # Assistant's infrared integration is.
        # pylint: disable-next=import-outside-toplevel
        from homeassistant.components.infrared import (  # noqa: PLC0415
            async_get_receivers,
        )

        if entity_id in async_get_receivers(self._hass):
            self._async_listen_to(entity_id)

    @callback
    def _async_stop_listening_to(self, entity_id: str) -> None:
        """Stop listening to a receiver that left, and take what it heard along."""
        if (unsubscribe := self._receivers.pop(entity_id, None)) is None:
            return

        unsubscribe()
        for key in [key for key in self._windows if key[0] == entity_id]:
            self._windows.pop(key).forget()
        self._gone(entity_id)

    @callback
    def _async_listen_to(self, receiver: str) -> None:
        """Listen to one receiver, once."""
        if receiver in self._receivers:
            return

        # pylint: disable-next=import-outside-toplevel
        from homeassistant.components.infrared import (  # noqa: PLC0415
            async_subscribe_receiver,
        )

        @callback
        def _async_heard(signal: InfraredReceivedSignal) -> None:
            self.async_hear(receiver, signal.timings)

        try:
            self._receivers[receiver] = async_subscribe_receiver(
                self._hass, receiver, _async_heard
            )
        except HomeAssistantError as err:
            LOGGER.debug("Discovery cannot listen to %s: %s", receiver, err)

    @callback
    def async_hear(self, receiver: str, timings: list[int]) -> None:
        """Run what a receiver heard through the rules of the catalog."""
        if len(timings) < SHORTEST_FRAME:
            return

        # Each decoder once per signal, also when more rules name it.
        decoded: dict[Any, Any] = {}

        def _decode(found: Any) -> Any:
            if found not in decoded:
                decoded[found] = _decode_safely(found, timings)
            return decoded[found]

        for index, rule in enumerate(self._rules):
            read = rule.read
            if read.rule.kind == KIND_FRAME:
                if any(_decode(each) is not None for each in read.decoders):
                    self._found(rule.entry, InfraredServiceInfo(receiver))
                continue

            command = _decode(read.decoders[0])
            if command is None or command.address != read.rule.address:
                continue
            self._async_count(receiver, index, rule, command.command)

    @callback
    def _async_count(
        self, receiver: str, index: int, rule: _Rule, command: int
    ) -> None:
        """Count a command on a rule's address, and report once there are enough."""
        key = (receiver, index)
        if key in self._vetoed:
            return

        # A button on this address the maker's table does not have. On an
        # address one maker has, that is the maker's own remote: real ones
        # have more buttons than the library knows. On an address makers
        # share, it is another maker's remote: not this maker, for as long
        # as discovery runs.
        read = rule.read
        if command not in read.commands:
            if read.rule.kind != KIND_EXCLUSIVE:
                return
            if (window := self._windows.pop(key, None)) is not None:
                window.forget()
            self._vetoed.add(key)
            return

        if (window := self._windows.get(key)) is None:
            window = self._windows[key] = self._async_open_window(key, read)

        window.heard.add(command)
        if len(window.heard) < read.rule.commands:
            return
        if read.exclusive and not window.heard & read.exclusive:
            return

        self._windows.pop(key).forget()
        self._found(rule.entry, InfraredServiceInfo(receiver))

    @callback
    def _async_open_window(self, key: tuple[str, int], read: ReadRule) -> _Window:
        """Start counting, and forget what was counted once the time is up."""

        @callback
        def _async_time_is_up(_now: datetime) -> None:
            if self._windows.get(key) is window:
                del self._windows[key]

        window = _Window(
            forget=async_call_later(
                self._hass, WINDOW_SECONDS[read.rule.kind], _async_time_is_up
            )
        )
        return window


def _decode_safely(found_decoder: Any, timings: list[int]) -> Any | None:
    """Return what a decoder makes of timings, None when it takes none.

    The library reads whatever a receiver heard, noise included. A decoder
    that trips over it has not decoded anything.
    """
    try:
        return found_decoder.from_raw_timings(timings)
    # pylint: disable-next=broad-exception-caught
    except Exception:  # noqa: BLE001
        return None
