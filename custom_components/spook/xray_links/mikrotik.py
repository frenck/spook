"""Spook - Your homie. Which devices are on a Mikrotik router's Wi-Fi.

Home Assistant's Mikrotik integration keeps what the router tells it on the
entry (`entry.runtime_data`, `MikrotikDataUpdateCoordinator`), polled: every
client it follows (`api.devices`), with what the router's Wi-Fi
registration table said of it when it was last on it.

What that gives, and what it does not:

- Per Wi-Fi client: that it is on the router's Wi-Fi, and how well it is
  heard (`signal-strength`, `signal` or `rx-signal`, in dBm, by the
  router's Wi-Fi package). That is the client table: a link from the client
  to the router.
- Which end heard it, not quite: with CAPsMAN, the router manages access
  points of its own, and says what they hear. Those are not drawn: the link
  ends at the router, and says nobody knows which end measured.
- Not the clients on a cable: a DHCP lease says the router gave it an
  address, not where it is plugged in.
- A client that left the Wi-Fi is no longer seen, and drops off after the
  detection time. Unless the integration is set to scan by DHCP as well
  (`force_dhcp`): then its lease keeps it connected, with what the
  registration table said of it last, and nothing says when that was. So
  its strength is not said to be of any moment. A client that moved to a
  cable is drawn on the Wi-Fi until Home Assistant restarts.
- Never Home Assistant: it is a client on this network itself. So no link
  here is `to_home`. A way in ends at the router.
- Clients Home Assistant has no device for are counted on the router, and
  nothing else of them leaves here: not their name, not their address.

Nothing here asks the router anything. It reads what Home Assistant's
Mikrotik integration already holds, and hears when it changes. Every touch
of it is fenced: when one moves in an update, this network says it could
not be read, and nothing else breaks.
"""

from __future__ import annotations

from datetime import datetime
import re
from typing import TYPE_CHECKING, Any, Final, override

from homeassistant.core import callback
from homeassistant.helpers import device_registry as dr

from .link import (
    KNOWN_CLIENT_TABLE,
    PROBLEM_COULD_NOT_READ,
    PROBLEM_HUB_UNREACHABLE,
    PROTOCOL_WIFI,
    UNKNOWN,
    CouldNotReadError,
    Found,
    Link,
    LinkReader,
    Measured,
)
from .matter import WIFI_RSSI
from .router import attribute, client_table, device_finder, mac_address, number

if TYPE_CHECKING:
    from collections.abc import Callable

MIKROTIK: Final = "mikrotik"

# The router itself: the one node every client here is on.
ROUTER_NODE: Final = "router"

# How strong, by the router's Wi-Fi package: `wireless`, `wifi` and
# `wifiwave2`, and CAPsMAN's own table.
_SIGNAL_KEYS: Final = ("signal-strength", "signal", "rx-signal")
# The legacy `wireless` package says the rate with it, like `-62@HT20-7`.
_LEADING_NUMBER: Final = re.compile(r"^\s*(-?\d+)")


def _signal(wireless: dict[str, Any]) -> float | None:
    """Return how well a client is heard, in dBm, from its registration."""
    for key in _SIGNAL_KEYS:
        value = wireless.get(key)
        if (found := number(value)) is not None:
            return found
        if isinstance(value, str) and (match := _LEADING_NUMBER.match(value)):
            return int(match.group(1))
    return None


class MikrotikLinks(LinkReader):
    """The Wi-Fi clients of one Mikrotik router."""

    domain = MIKROTIK
    protocol = PROTOCOL_WIFI
    router = True

    _stop_listening: Callable[[], None] | None = None

    def _coordinator(self) -> Any:
        """Return the coordinator the entry keeps while it is loaded.

        `components/mikrotik/coordinator.py`: `MikrotikConfigEntry`.
        """
        if (coordinator := getattr(self.entry, "runtime_data", None)) is None:
            raise CouldNotReadError(PROBLEM_COULD_NOT_READ)
        return coordinator

    @override
    @callback
    def async_start(self) -> None:
        """Hear when the router is polled. Asks the router nothing."""
        add_listener = attribute(self._coordinator(), "async_add_listener")
        self._stop_listening = add_listener(self._async_heard)

    @override
    @callback
    def async_stop(self) -> None:
        """Stop listening."""
        if self._stop_listening is not None:
            self._stop_listening()
            self._stop_listening = None

    @callback
    def _async_heard(self) -> None:
        """Compare again: a client may have left the Wi-Fi."""
        self.changed()

    def _router(self, coordinator: Any) -> tuple[str | None, str | None]:
        """Return the router's device, or its name when it has none.

        Its device the way Home Assistant registers it, by its serial
        (`components/mikrotik/__init__.py`).
        """
        serial = attribute(coordinator, "serial_num")
        router = dr.async_get(self.hass).async_get_device_by_identifier(
            (MIKROTIK, str(serial)), self.entry.entry_id
        )
        if router is not None:
            return router.id, None

        name = attribute(coordinator, "hostname")
        return None, name if isinstance(name, str) else None

    @override
    async def async_read(self) -> Found:
        """Return the Wi-Fi clients, as the router said last.

        From memory in one go: nothing in here waits or sends.
        """
        coordinator = self._coordinator()
        # The last poll failed: what it holds is from before.
        if attribute(coordinator, "last_update_success") is not True:
            raise CouldNotReadError(PROBLEM_HUB_UNREACHABLE)

        api = attribute(coordinator, "api")
        followed = attribute(api, "devices")
        is_connected = attribute(coordinator, "is_client_connected")
        if not isinstance(followed, dict) or not callable(is_connected):
            raise CouldNotReadError(PROBLEM_COULD_NOT_READ)

        router_device, router_name = self._router(coordinator)

        # Scanning by DHCP as well, a lease alone moves `last_seen` on: it
        # no longer says when the Wi-Fi last heard a client.
        heard_at_last_seen = attribute(api, "force_dhcp") is not True

        device = device_finder(self.hass, self.entry.entry_id)
        clients = []
        for client in list(followed.values()):
            # Seen within its detection time, the way its trackers say.
            if not is_connected(client):
                continue
            # Only what the Wi-Fi registration table said of it, never the
            # DHCP lease: `Device._wireless_params`.
            wireless = attribute(client, "_wireless_params")
            if not isinstance(wireless, dict):
                raise CouldNotReadError(PROBLEM_COULD_NOT_READ)
            if not wireless:
                continue
            if (mac := mac_address(attribute(client, "mac"))) is None:
                continue

            last_seen = attribute(client, "last_seen")
            signal = _signal(wireless)
            clients.append(
                Link(
                    protocol=PROTOCOL_WIFI,
                    source=MIKROTIK,
                    entry_id=self.entry.entry_id,
                    from_node=mac,
                    to_node=ROUTER_NODE,
                    from_device=device(mac),
                    to_device=router_device,
                    uses=True,
                    known_from=KNOWN_CLIENT_TABLE,
                    strength=WIFI_RSSI.word(signal),
                    value=signal,
                    unit=WIFI_RSSI.unit if signal is not None else None,
                    # The router or an access point it manages: not sure which.
                    heard_by=None,
                    measured=(
                        Measured(at=last_seen, exact=True)
                        if heard_at_last_seen and isinstance(last_seen, datetime)
                        else UNKNOWN
                    ),
                    to_name=router_name,
                )
            )

        return client_table(self.entry.entry_id, clients)
