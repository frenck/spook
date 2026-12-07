"""Spook - Your homie. The signal between an Overkiz box and its devices.

Overkiz is the cloud and the local API behind Somfy's TaHoma and Connexoon,
Atlantic's Cozytouch and more. The box speaks io-homecontrol, Somfy's own
radio, and some speak Zigbee too. Home Assistant's Overkiz integration
keeps every device of the box on its coordinator (`entry.runtime_data`,
`HomeAssistantOverkizData`), as `pyoverkiz` `Device`s, up to date from the
events the box sends.

What that gives, and what it does not:

- No way: the box says nothing of routes, neighbours or repeaters, and an
  io-homecontrol repeater is a device like any other. So these are
  signals, never links.
- Per device, the box's word for the signal between the two, not who
  hears whom
  (`core:DiscreteRSSILevelState`: good, normal, low, verylow) and a number
  (`core:RSSILevelState`). Strength comes from the word alone: the box
  knows its radio, and the number is a level from 0 to 100 on one box and
  dBm on another. Without a word, no strength. The number travels along.
- Zigbee devices of a TaHoma's own Zigbee network say the same two, so
  they are signals too, under Zigbee.
- RTS devices only listen: the box sends, and nothing comes back. There is
  nothing to hear, so they have no signal. That is how RTS works, never a
  problem: they are named as listening only.
- When: the box says nothing of when it measured. Nobody knows.

A box that cannot be reached keeps serving the last word of its devices,
and nothing in a device says so. Its devices are left out: a stale word is
no signal. The same for a coordinator whose last update failed: it keeps
the last word of every device too, and says nothing about that either.

Nothing here asks the box anything. It reads what Home Assistant's Overkiz
integration already holds, and looks again every so often. Never a
listener of its coordinator: the first one starts its polling.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

from homeassistant.core import callback
from homeassistant.helpers import device_registry as dr

from .link import (
    MEDIUM,
    NONE,
    PROBLEM_COULD_NOT_READ,
    PROBLEM_HUB_UNREACHABLE,
    PROTOCOL_IO_HOMECONTROL,
    PROTOCOL_ZIGBEE,
    STATUS_UNREACHABLE,
    STRONG,
    UNKNOWN,
    WEAK,
    CouldNotReadError,
    Found,
    LinkReader,
    Signal,
)
from .router import look_again

if TYPE_CHECKING:
    from collections.abc import Callable

OVERKIZ: Final = "overkiz"

# The protocol of a device, in its URL, and the network X-ray says it as.
# Only these two say how well they are heard.
_NETWORKS: Final[dict[str, str]] = {
    "io": PROTOCOL_IO_HOMECONTROL,
    "zigbee": PROTOCOL_ZIGBEE,
}
# Devices that only listen: the box sends, nothing comes back.
_RTS: Final = "rts"

# The box's word for how well it hears a device, as X-ray says it. Its own
# four, so no table of numbers: verylow still arrives, but barely, which
# is X-ray's too weak.
_STRENGTHS: Final[dict[str, str]] = {
    "good": STRONG,
    "normal": MEDIUM,
    "low": WEAK,
    "verylow": NONE,
}

_WORD: Final = "core:DiscreteRSSILevelState"
_NUMBER: Final = "core:RSSILevelState"
_STATUS: Final = "core:StatusState"
_AVAILABLE: Final = "available"

# How the entry talks to the box (`components/overkiz/const.py`).
_API_TYPE: Final = "api_type"
_API_LOCAL: Final = "local"
_API_CLOUD: Final = "cloud"


def _state(states: Any, name: str) -> Any:
    """Return the value of one state of a device, None when it has none."""
    get = getattr(states, "get", None)
    if not callable(get):
        raise CouldNotReadError(PROBLEM_COULD_NOT_READ)
    state = get(name)
    return None if state is None else getattr(state, "value", None)


def _number(value: Any) -> float | None:
    """Return a number the box gave, None for anything else."""
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    return value


class OverkizLinks(LinkReader):
    """The signal between one Overkiz box and each of its devices."""

    domain = OVERKIZ
    protocol = PROTOCOL_IO_HOMECONTROL
    gives = (PROTOCOL_IO_HOMECONTROL, PROTOCOL_ZIGBEE)

    _stop_looking: Callable[[], None] | None = None

    def _coordinator(self) -> Any:
        """Return the coordinator that holds every device of the box.

        Kept on the entry while it is loaded (`components/overkiz/__init__.py`,
        `HomeAssistantOverkizData`).
        """
        data = getattr(self.entry, "runtime_data", None)
        if (coordinator := getattr(data, "coordinator", None)) is None:
            raise CouldNotReadError(PROBLEM_COULD_NOT_READ)
        return coordinator

    def _held(self) -> tuple[dict[str, Any], set[str] | frozenset[str]]:
        """Return every device the coordinator holds, and the boxes it cannot reach."""
        coordinator = self._coordinator()
        # Its last update failed: every word it holds is from before.
        if getattr(coordinator, "last_update_success", True) is False:
            raise CouldNotReadError(PROBLEM_HUB_UNREACHABLE)

        devices = getattr(coordinator, "data", None)
        unreachable = getattr(coordinator, "unreachable_gateways", None)
        if not isinstance(devices, dict) or not isinstance(
            unreachable, set | frozenset
        ):
            raise CouldNotReadError(PROBLEM_COULD_NOT_READ)
        return devices, unreachable

    @override
    @callback
    def async_start(self) -> None:
        """Look again every so often: a device may have another word.

        Never a listener of its coordinator: the first one starts its
        polling, and that asks the box. It sends no signal when it polled.
        """
        self._stop_looking = look_again(
            self.hass, self.changed, f"Spook X-ray Overkiz links of {self.entry.title}"
        )

    @override
    @callback
    def async_stop(self) -> None:
        """Stop looking."""
        if self._stop_looking is not None:
            self._stop_looking()
            self._stop_looking = None

    @override
    async def async_read(self) -> Found:  # pylint: disable=too-many-locals
        """Return the signal between the box and each device, as it said last.

        From memory in one go: nothing in here waits or sends.
        """
        devices, unreachable = self._held()
        registry = dr.async_get(self.hass)
        gateways: set[str] = set()
        # One signal per registered device: the parts of one, like the two
        # halves of a thermostat, share it. The box says per part whether it
        # is available: a part it reaches wins, then the one with the word.
        signals: dict[str, tuple[tuple[bool, bool, bool], Signal | None]] = {}
        listen_only: set[str] = set()
        for device in devices.values():
            identifier = getattr(device, "identifier", None)
            gateway = getattr(identifier, "gateway_id", None)
            base_url = getattr(identifier, "base_device_url", None)
            protocol = getattr(identifier, "protocol", None)
            if not isinstance(gateway, str) or not isinstance(base_url, str):
                raise CouldNotReadError(PROBLEM_COULD_NOT_READ)

            gateways.add(gateway)
            network = _NETWORKS.get(protocol) if isinstance(protocol, str) else None
            if protocol != _RTS and network is None:
                continue

            # Registered by the URL of the device its parts share
            # (`components/overkiz/entity.py`), per entry: a cloud and a local
            # entry of the same box each have their own.
            registered = registry.async_get_device_by_identifier(
                (OVERKIZ, base_url), self.entry.entry_id
            )
            if registered is None:
                continue

            if network is None:
                # RTS: nothing comes back to hear. That is how it works, also
                # while its box is down.
                listen_only.add(registered.id)
                continue

            # Its box is down, and says what it heard before.
            if gateway in unreachable:
                continue

            found = self._signal(device, network, base_url, registered.id)
            known = signals.get(base_url)
            if known is None or found[0] > known[0]:
                signals[base_url] = found

        if gateways and gateways <= unreachable:
            raise CouldNotReadError(PROBLEM_HUB_UNREACHABLE)

        return Found(
            signals=tuple(
                signal for _, signal in signals.values() if signal is not None
            ),
            listen_only=tuple(sorted(listen_only)),
        )

    def _unreachable(self, device: Any, states: Any) -> bool:
        """Return whether the box says it cannot reach a device.

        The way Home Assistant's own entities say it (`entity.py`,
        `available`): the local API may say a device is not available
        while it is (Somfy-TaHoma-Developer-Mode#217). There, its status
        has the last word.
        """
        if getattr(device, "available", None) is not False:
            return False
        if self.entry.data.get(_API_TYPE, _API_CLOUD) != _API_LOCAL:
            return True
        return _state(states, _STATUS) != _AVAILABLE

    def _signal(
        self, device: Any, network: str, node: str, device_id: str
    ) -> tuple[tuple[bool, bool, bool], Signal | None]:
        """Return one device's signal, and how much it says.

        Whether the box reaches it first, then its word, then its number.

        A negative number is dBm. Any other is the box's own level, from 0
        to 100: no unit, and no dBm to give. A device the box cannot reach
        has neither: what it said before is not now. No signal for a part
        that says nothing of how it is heard, and is not out of reach either:
        it still keeps its device reachable.
        """
        states = getattr(device, "states", None)
        word = _state(states, _WORD)
        number = _number(_state(states, _NUMBER))
        says = (isinstance(word, str), number is not None)
        unreachable = self._unreachable(device, states)
        if says == (False, False) and not unreachable:
            return (True, *says), None

        if unreachable:
            word = number = None
        dbm = number is not None and number < 0
        return (not unreachable, *says), Signal(
            protocol=network,
            source=OVERKIZ,
            entry_id=self.entry.entry_id,
            node=node,
            device=device_id,
            strength=_STRENGTHS.get(word) if isinstance(word, str) else None,
            value=number,
            unit="dBm" if dbm else None,
            rssi=number if dbm else None,
            # The box says nothing of when it measured.
            measured=UNKNOWN,
            status=STATUS_UNREACHABLE if unreachable else None,
        )
