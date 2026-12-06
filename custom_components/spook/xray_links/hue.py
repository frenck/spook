"""Spook - Your homie. Whether the devices of a Hue Bridge reach it.

A Hue Bridge runs its own Zigbee network, and tells Home Assistant little
about it. Per device, one word: whether the device reaches the bridge. That
is its `zigbee_connectivity` resource, which Home Assistant's Hue
integration keeps up to date from the bridge's event stream (`aiohue`'s
`ZigbeeConnectivityController`, on `entry.runtime_data.api.sensors`).

What that gives, and what it does not:

- Whether a device reaches the bridge, in the bridge's word. Nothing about
  the way: no parent, no route, no link quality, no signal in dBm. The
  bridge knows those, and does not say. So these are signals, never links,
  and nothing is said to hang behind any device.
- No number, so strength comes from the word alone. Connected says the
  device arrives, not how well: no strength. A device the bridge only hears
  one way is weak. A connectivity issue and disconnected have no strength:
  a bulb switched off at the wall looks like either, and the bridge cannot
  tell that from trouble or from one that is gone. The word itself travels
  along as `status`.
- When: the bridge pushes a change the moment it sees one, and Home
  Assistant keeps the last word. So the word is what the bridge says now,
  while its event stream is connected. While it is not, the word is the
  last one heard, since nobody knows when. The stream going and coming
  back is a change too: an open page learns the word is no longer of now.

A first, round Hue Bridge speaks only the old API, which has none of this.

Nothing here asks the bridge anything. It reads what Home Assistant's Hue
integration already holds, and listens to the changes it already hears.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

from homeassistant.core import callback
from homeassistant.helpers import device_registry as dr
from homeassistant.util import dt as dt_util

from .link import (
    PROBLEM_BRIDGE_TOO_OLD,
    PROBLEM_COULD_NOT_READ,
    PROTOCOL_ZIGBEE,
    STATUS_ISSUE,
    STATUS_ONE_WAY,
    STATUS_REACHED,
    STATUS_UNREACHABLE,
    UNKNOWN,
    WEAK,
    CouldNotReadError,
    Found,
    LinkReader,
    Measured,
    Signal,
)

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable

HUE: Final = "hue"

# The bridge's word for how a device reaches it, as X-ray says it, and how
# strong that is. `pending_discovery` is a device still joining: not there
# yet, so left out.
_STATUSES: Final[dict[str, tuple[str, str | None]]] = {
    # It arrives. How well, the bridge does not say.
    "connected": (STATUS_REACHED, None),
    # Powered off, or trouble on the network: the bridge cannot tell which.
    # A lamp switched off at the wall is the everyday case, so no strength:
    # never a weak way in.
    "connectivity_issue": (STATUS_ISSUE, None),
    # The device talks to the bridge, but does not hear it back. A switch
    # cannot do that: the only one that is weak.
    "unidirectional_incoming": (STATUS_ONE_WAY, WEAK),
    # Gone, or switched off at the wall: the bridge cannot tell which. The
    # everyday case is the switch, so no strength: never a weak way in.
    "disconnected": (STATUS_UNREACHABLE, None),
}
# The old API, of a first Hue Bridge.
_API_V1: Final = 1
# What `aiohue`'s event stream says when it goes or comes back (its
# `EventType` values): not imported, Spook loads without `aiohue`.
_STREAM_WORDS: Final = frozenset({"connected", "disconnected", "reconnected"})


def _text(value: Any) -> str:
    """Return a string the bridge gave, or say it could not be read."""
    if not isinstance(value, str) or not value:
        raise CouldNotReadError(PROBLEM_COULD_NOT_READ)
    return value


class HueLinks(LinkReader):
    """Whether each device of one Hue Bridge reaches it."""

    domain = HUE
    protocol = PROTOCOL_ZIGBEE

    _stop_listening: tuple[Callable[[], None], ...] = ()

    def _connectivity(self) -> Any:
        """Return the bridge's Zigbee connectivity of every device.

        Kept on the entry while it is loaded (`components/hue/bridge.py`,
        `HueBridge`), as `aiohue`'s `ZigbeeConnectivityController`.
        """
        bridge = getattr(self.entry, "runtime_data", None)
        try:
            api_version = getattr(bridge, "api_version", None)
        except KeyError:
            # Read from the entry's data by the bridge itself.
            raise CouldNotReadError(PROBLEM_COULD_NOT_READ) from None
        if api_version == _API_V1:
            raise CouldNotReadError(PROBLEM_BRIDGE_TOO_OLD)

        sensors = getattr(getattr(bridge, "api", None), "sensors", None)
        if (controller := getattr(sensors, "zigbee_connectivity", None)) is None:
            raise CouldNotReadError(PROBLEM_COULD_NOT_READ)
        return controller

    def _bridge_device(self) -> str:
        """Return the bridge's own Hue device ID: it reaches itself."""
        bridge = getattr(self.entry, "runtime_data", None)
        config = getattr(getattr(bridge, "api", None), "config", None)
        # `aiohue` raises AttributeError while it has not found the bridge.
        return _text(getattr(getattr(config, "bridge_device", None), "id", None))

    def _streaming(self) -> bool:
        """Return whether the bridge's event stream is connected right now."""
        bridge = getattr(self.entry, "runtime_data", None)
        events = getattr(getattr(bridge, "api", None), "events", None)
        return getattr(events, "connected", False) is True

    @override
    @callback
    def async_start(self) -> None:
        """Listen to the changes the bridge pushes, and to its stream. Asks for none."""
        stops = [self._connectivity().subscribe(self._async_heard)]
        bridge = getattr(self.entry, "runtime_data", None)
        events = getattr(getattr(bridge, "api", None), "events", None)
        if callable(subscribe := getattr(events, "subscribe", None)):
            stops.append(subscribe(self._async_stream))
        self._stop_listening = tuple(stops)

    @override
    @callback
    def async_stop(self) -> None:
        """Stop listening."""
        stops, self._stop_listening = self._stop_listening, ()
        for stop in stops:
            stop()

    @callback
    def _async_heard(self, _event_type: Any, _resource: Any) -> None:
        """Compare again: a device came, went or got another word."""
        self.changed()

    @callback
    def _async_stream(self, event_type: Any, _data: Any) -> None:
        """Compare again when the stream goes or comes back: no word is of now."""
        if getattr(event_type, "value", None) in _STREAM_WORDS:
            self.changed()

    @override
    async def async_read(self) -> Found:
        """Return whether each device reaches the bridge, as it says now.

        From memory in one go: nothing in here waits or sends.
        """
        controller = self._connectivity()
        bridge_device = self._bridge_device()
        items = getattr(controller, "items", None)
        if not isinstance(items, list):
            raise CouldNotReadError(PROBLEM_COULD_NOT_READ)

        return Found(signals=tuple(self._signals(items, bridge_device)))

    def _signals(self, items: Iterable[Any], bridge_device: str) -> Iterable[Signal]:
        """Return the signal of each device the bridge says something of."""
        devices = dr.async_get(self.hass)
        # The word of all of them comes from the same push stream: known now
        # while it is connected. Without it, the word is the last one heard,
        # and nobody knows since when. The stream reconnects by itself.
        measured = (
            Measured(dt_util.utcnow(), exact=True) if self._streaming() else UNKNOWN
        )
        for item in items:
            hue_device = _text(getattr(getattr(item, "owner", None), "rid", None))
            if hue_device == bridge_device:
                continue

            word = getattr(getattr(item, "status", None), "value", None)
            if not isinstance(word, str):
                raise CouldNotReadError(PROBLEM_COULD_NOT_READ)
            # A device still joining, or a word newer than Spook: nothing to say.
            if (known := _STATUSES.get(word)) is None:
                continue

            # Registered by its Hue device ID (`components/hue/v2/device.py`),
            # per entry: another bridge may know a device by the same ID.
            device = devices.async_get_device_by_identifier(
                (HUE, hue_device), self.entry.entry_id
            )
            if device is None:
                continue

            status, strength = known
            mac_address = getattr(item, "mac_address", None)
            yield Signal(
                protocol=PROTOCOL_ZIGBEE,
                source=HUE,
                entry_id=self.entry.entry_id,
                # Its IEEE address, written the way ZHA writes one.
                node=_text(mac_address) if mac_address else hue_device,
                device=device.id,
                strength=strength,
                value=None,
                unit=None,
                rssi=None,
                measured=measured,
                status=status,
            )
