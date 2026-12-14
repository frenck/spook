"""Spook - Your homie. The Bluetooth links Home Assistant's Bluetooth knows of.

Bluetooth has no mesh and no route. A device advertises, and every scanner
in range hears it: a local adapter, or a proxy like an ESPHome or Shelly
device. Home Assistant picks one of those copies as the one it uses. So
the links here are "heard by": one per scanner that hears a device, and
the scanner Home Assistant picks is the one the device `uses`.

Every scanner has a config entry of its own in Home Assistant's Bluetooth,
with the scanner's address as its unique ID: a local adapter, and every
proxy too (`components/bluetooth/__init__.py`, `async_setup_entry`). One
reader per loaded entry is one reader per scanner, and each says only the
links to its own scanner, so no link is found twice. A proxy of an
integration that registers its scanner without its own config entry gets
no entry of Home Assistant's Bluetooth, and Spook does not read it.

What Home Assistant's Bluetooth knows, and what it does not:

- Each scanner keeps the last advertisement of every address it heard,
  with its strength and the moment it arrived, until it goes stale. That
  moment is exact. A local adapter answers what it hears from the list
  BlueZ keeps, through bleak, which holds an address until BlueZ lets go
  of it, not until Home Assistant does. Only an address Home Assistant's
  Bluetooth still has a moment for is heard here, for an adapter and a
  proxy alike.
- Which copy Home Assistant uses is its own pick, with a margin so a
  signal that wobbles does not switch it back and forth. That is the pick
  for hearing a device. Which scanner a connection goes through is
  decided when connecting, and is not said here.
- Only devices Home Assistant has a device for are links: by their
  Bluetooth address in the registry's connections. A home hears the
  phones, watches and beacons of every neighbour and passer-by, and
  devices that change their address every few minutes. Those match no
  device, and are left out.
- What happens after the scanner, like a proxy's own Wi-Fi, is X-ray's
  way home, not a link of Bluetooth.

How strong a link is in words depends on what this reader said before.
The signal of a device wobbles a few dB from one advertisement to the
next, and a home of a few proxies and dozens of devices always has some
link near a line: said plainly, practically every look would be a change.
So a link keeps its last word until its signal is past the line by
`WORD_MARGIN`. The number in `value` is always the real one: a link can
say -72 dBm and strong for a while. A link heard for the first time gets
the plain word. One this scanner no longer hears forgets its word, and so
does every link of a scanner that is not listening, and of a reader that
starts again.

All of it is read from memory, through the Bluetooth integration's public
calls. Nothing here starts a scan, asks for an active one, or connects to
a device. Advertisements are not followed one by one: a busy home hears
thousands a minute. A reader looks again every few minutes instead.
"""

from __future__ import annotations

from datetime import timedelta
import re
import time
from typing import TYPE_CHECKING, Final, override

from homeassistant.core import callback
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers.event import async_track_time_interval
from homeassistant.util import dt as dt_util

from ...base.core_compat import async_get_device_entries
from .link import (
    KNOWN_HEARING,
    MEDIUM,
    NONE,
    PROBLEM_NOT_LISTENING,
    PROTOCOL_BLUETOOTH,
    STRONG,
    WEAK,
    CouldNotReadError,
    Found,
    Link,
    LinkReader,
    Measured,
    NothingHereError,
    Strengths,
    identifiers_of,
    same_connection,
)

if TYPE_CHECKING:
    from collections.abc import Callable
    from datetime import datetime

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import CALLBACK_TYPE, HomeAssistant

BLUETOOTH: Final = "bluetooth"

#: Bluetooth's signal strength, in dBm, in words.
BLUETOOTH_RSSI: Final = Strengths(
    unit="dBm",
    strong_above=-70,
    medium_above=-80,
    weak_above=-100,
    source=(
        "Above -70 and above -80: the lines of Home Assistant's own Bluetooth "
        "map (frontend, `bluetooth-network-visualization.ts`, "
        "`RSSI_COLOR_THRESHOLDS`), where -70 is the last of excellent and "
        "-80 the last of okay. -100 is Spook's own: about where a Bluetooth "
        "radio stops hearing, so below it is as good as not heard."
    ),
)

# How far past a line the signal goes before a link says another word.
# Measured with 5 proxies hearing 60 devices, 300 links, every link heard
# again with a random wobble before each of 36 looks. Ticks in 36 looks,
# and the words that changed:
#
#   margin   near -70, +-3 dB    spread, +-3 dB     spread, +-6 dB
#   0 dB     35 (5,300 words)    35 (1,146 words)   35 (2,015 words)
#   3 dB     20 (140 words)      11 (26 words)      35 (631 words)
#   5 dB     0                   5 (4 words)        34 (127 words)
#   6 dB     0                   3 (0 words)        18 (33 words)
#
# "Near -70" has every link on a line: the worst there is. "Spread" has
# each somewhere from -100 to -40, like a real home. A margin holds only a
# wobble no wider than itself: at 5 dB, a wobble of 6 still flips a word at
# almost every look. At 6, the words that change are links settling from
# their first plain word, and what ticks after is Home Assistant switching
# scanners, which is a real change. The price: a device has to move 6 dB
# past a line to change its word, 11 dB from the middle of a word.
WORD_MARGIN: Final = 6

# An identifier that is a Bluetooth address, alone or before a dash and
# more, like `A4:C1:38:00:00:01` or `A4:C1:38:00:00:01-sensor`.
_ADDRESS_IDENTIFIER: Final = re.compile(
    r"^((?:[0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2})(?:-.+)?$"
)

# The words from weakest to strongest.
_ORDER: Final = (NONE, WEAK, MEDIUM, STRONG)

# How often a reader looks again, for a new best scanner or a new word.
# The same pace Home Assistant's Bluetooth checks for devices that went
# quiet (habluetooth, `UNAVAILABLE_TRACK_SECONDS`).
LOOK_AGAIN: Final = timedelta(minutes=5)


def _measured(monotonic: float) -> Measured:
    """Return when an advertisement arrived, by Bluetooth's monotonic clock.

    Exact: Bluetooth notes the moment of every advertisement. Turned into
    a moment on the wall the way Home Assistant's Bluetooth itself stores
    them across a restart (habluetooth, `storage.py`,
    `_get_monotonic_time_diff`). It stamps with a coarse clock, a few
    milliseconds behind at most.
    """
    return Measured(
        dt_util.utc_from_timestamp(time.time() - time.monotonic() + monotonic),
        exact=True,
    )


class BluetoothLinks(LinkReader):
    """The Bluetooth links of one scanner: the devices it hears."""

    domain = BLUETOOTH
    protocol = PROTOCOL_BLUETOOTH

    _stop_looking: CALLBACK_TYPE | None = None

    def __init__(
        self, hass: HomeAssistant, entry: ConfigEntry, changed: Callable[[], None]
    ) -> None:
        """Get ready, without a word said yet."""
        super().__init__(hass, entry, changed)
        # The word each heard device's link said last, by its address. Only
        # devices get in, and only those still heard stay.
        self._words: dict[str, str] = {}

    @override
    @classmethod
    def has_network(cls, hass: HomeAssistant, entry: ConfigEntry) -> bool:
        """Return whether an entry is a scanner's, loaded or not.

        By its unique ID, the scanner's address: every scanner's entry has
        one, a local adapter's and a proxy's alike.
        """
        return entry.unique_id is not None

    @override
    @classmethod
    def has_device(
        cls, hass: HomeAssistant, entry: ConfigEntry, device: dr.DeviceEntry
    ) -> bool:
        """Return whether a device is this entry's scanner itself.

        A device it hears is of its own integration, never of this entry:
        its page finds this network through its links instead.
        """
        if (source := entry.unique_id) is None:
            return False
        return _key(source) in {
            same_connection(kind, value) for kind, value in device.connections
        }

    @override
    @callback
    def async_start(self) -> None:
        """Look again every few minutes. Listens to no advertisement."""
        self._stop_looking = async_track_time_interval(
            self.hass,
            self._async_look_again,
            LOOK_AGAIN,
            name=f"Spook X-ray Bluetooth links of {self.entry.title}",
        )

    @callback
    def _async_look_again(self, _now: datetime) -> None:
        """Say what this scanner hears may have changed.

        A callback: without, Home Assistant runs it in a worker thread.
        """
        self.changed()

    @override
    @callback
    def async_stop(self) -> None:
        """Stop looking."""
        if self._stop_looking is not None:
            self._stop_looking()
            self._stop_looking = None

    @override
    async def async_read(self) -> Found:  # pylint: disable=too-many-locals
        """Return the devices this scanner hears right now, and how well.

        Read from memory in one go: nothing in here waits or sends.
        """
        # Imported here: a home without Bluetooth never loads it for Spook.
        # pylint: disable-next=import-outside-toplevel
        from homeassistant.components import bluetooth  # noqa: PLC0415

        # The entry of a scanner has the scanner's address as its unique ID.
        # One without is no scanner's entry at all.
        if (source := self.entry.unique_id) is None:
            raise NothingHereError
        scanner = bluetooth.async_scanner_by_source(self.hass, source)
        if scanner is None:
            # Set up, but not there: like a proxy that is offline.
            self._words.clear()
            raise CouldNotReadError(PROBLEM_NOT_LISTENING)

        registry = dr.async_get(self.hass)
        to_device = registry.async_get_device_by_connection(
            (dr.CONNECTION_BLUETOOTH, source), self.entry.entry_id
        )
        # Scanners hear each other too. That is no link of a device. Also
        # a proxy that went offline: its entry and device stay, and another
        # scanner still has its last advertisement.
        # Compared the way a device's address is: a scanner's address
        # comes as its integration gives it.
        scanners = {
            _key(other.source) for other in bluetooth.async_current_scanners(self.hass)
        } | {
            _key(entry.unique_id)
            for entry in self.hass.config_entries.async_entries(BLUETOOTH)
            if entry.unique_id is not None
        }

        # Each read once, as a whole: a local adapter builds them anew on
        # every ask, also when asked for a single address. Only what Home
        # Assistant's Bluetooth still has a moment for is heard.
        heard = scanner.discovered_devices_and_advertisement_data
        heard_at = scanner.discovered_device_timestamps

        devices = _devices_by_address(registry)

        links: list[Link] = []
        words: dict[str, str] = {}
        for address, moment in heard_at.items():
            if (key := _key(address)) in scanners:
                continue
            if (heard_now := heard.get(address)) is None:
                continue
            if (device_id := devices.get(key)) is None:
                continue

            words[address] = word = _held_word(
                self._words.get(address), heard_now[1].rssi
            )
            best = bluetooth.async_last_service_info(
                self.hass, address, connectable=False
            )
            links.append(
                Link(
                    protocol=PROTOCOL_BLUETOOTH,
                    source=BLUETOOTH,
                    entry_id=self.entry.entry_id,
                    from_node=address,
                    to_node=source,
                    from_device=device_id,
                    to_device=to_device.id if to_device is not None else None,
                    uses=best is not None and best.source == source,
                    known_from=KNOWN_HEARING,
                    strength=word,
                    value=heard_now[1].rssi,
                    unit=BLUETOOTH_RSSI.unit,
                    heard_by="to",
                    measured=_measured(moment),
                    to_home=True,
                )
            )

        self._words = words
        return Found(links=tuple(links))


def _held_word(before: str | None, rssi: float) -> str:
    """Return the word of a link, holding the one before until clearly past.

    Stronger only when the signal is still stronger `WORD_MARGIN` lower,
    weaker only when it is still weaker `WORD_MARGIN` higher. A jump of
    more than one word goes as far as that allows.
    """
    plain = BLUETOOTH_RSSI.word(rssi)
    if before is None or plain is None or plain == before:
        return plain or NONE

    rank = _ORDER.index
    if rank(plain) > rank(before):
        held = BLUETOOTH_RSSI.word(rssi - WORD_MARGIN) or NONE
        return held if rank(held) > rank(before) else before

    held = BLUETOOTH_RSSI.word(rssi + WORD_MARGIN) or NONE
    return held if rank(held) < rank(before) else before


def _key(address: str) -> tuple[str, str]:
    """Return how a Bluetooth address is compared: the way twins compare it."""
    return same_connection(dr.CONNECTION_BLUETOOTH, address)


def _devices_by_address(registry: dr.DeviceRegistry) -> dict[tuple[str, str], str]:
    """Return the device Home Assistant has for each Bluetooth address.

    The registry keeps a Bluetooth connection the way the integration gave
    it: most give the address as Bluetooth hears it, in capitals, some in
    lower case, and it looks one up only as it was given. So every device
    is looked at once, and its addresses compared the way X-ray's twins
    compare them. One address on more than one device is one physical
    thing, twins: the lowest ID, the same every time, and X-ray's twins do
    the rest.

    Not every integration gives its device the Bluetooth connection. Some
    keep the address only as its identifier, plain or with a suffix, like
    Home Assistant's own passive Bluetooth devices of a sensor that is more
    than one device (`passive_update_processor.py`: `<address>-<device>`).
    Such a device is found by that identifier, when no device has the
    address as its connection.
    """
    devices: dict[tuple[str, str], str] = {}
    by_identifier: dict[tuple[str, str], str] = {}
    for device in async_get_device_entries(registry):
        for kind, value in device.connections:
            if kind != dr.CONNECTION_BLUETOOTH:
                continue
            key = _key(value)
            if (known := devices.get(key)) is None or device.id < known:
                devices[key] = device.id

        for _domain, identifier in identifiers_of(device.identifiers):
            if (address := _address_in(identifier)) is None:
                continue
            key = _key(address)
            if (known := by_identifier.get(key)) is None or device.id < known:
                by_identifier[key] = device.id

    return by_identifier | devices


def _address_in(identifier: str) -> str | None:
    """Return the Bluetooth address an identifier is, or starts with, if any."""
    if not isinstance(identifier, str):
        return None
    if (match := _ADDRESS_IDENTIFIER.match(identifier)) is None:
        return None
    return match.group(1)
