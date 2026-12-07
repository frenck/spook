"""Spook - Your homie. Which access point or switch port a device is on, by UniFi.

Home Assistant's UniFi Network integration keeps what the controller tells
it on the entry (`entry.runtime_data`, `UnifiHub`), up to date over the
controller's websocket: every client it sees (`hub.api.clients`) and every
UniFi device (`hub.api.devices`), as `aiounifi` objects.

What that gives, and what it does not:

- Per client: the access point it is on (`access_point_mac`) and how well
  it hears it (`signal`, in dBm), or the switch and port it is plugged in
  (`switch_mac`, `switch_port`), and when the controller last saw it
  (`last_seen`). That is the client table: a link from the client to its
  access point or switch, never a route through more.
- Per UniFi device: what it hangs on (`raw["uplink"]`), by cable or over
  the air, and on which port. An access point on a switch, a switch on the gateway.
- Never Home Assistant: it is a client on this network itself, not where it
  ends. So no link here is `to_home`. A way in ends at the top of what the
  controller says, like the gateway.
- Clients Home Assistant has no device for are counted per access point or
  switch, and nothing else of them leaves here: not their name, not their
  address.
- A client the controller has not seen for longer than the integration's
  own detection time is gone, the way its trackers say it. One that is
  wireless by UniFi's own word but says it is wired is UniFi's wired bug:
  nobody can tell where it is, so it is left out, unless the integration
  is set to ignore that bug.

Nothing here asks the controller anything. It reads what Home Assistant's
UniFi integration already holds, and hears when it changes. Every touch of
it is fenced: when one moves in an update, this network says it could not
be read, and nothing else breaks.
"""

from __future__ import annotations

from collections import Counter
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any, Final, override

from homeassistant.core import callback
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers.dispatcher import async_dispatcher_connect

from .link import (
    KNOWN_CLIENT_TABLE,
    PROBLEM_COULD_NOT_READ,
    PROBLEM_HUB_UNREACHABLE,
    PROTOCOL_WIFI,
    PROTOCOL_WIRED,
    UNKNOWN,
    CouldNotReadError,
    Found,
    Link,
    LinkReader,
    Measured,
    Unnamed,
)
from .matter import WIFI_RSSI

if TYPE_CHECKING:
    from collections.abc import Callable

UNIFI: Final = "unifi"

# A UniFi device the controller is connected to (`aiounifi`, `DeviceState`).
_CONNECTED: Final = 1
# How an uplink goes (`aiounifi`, `TypedDeviceUplink.type`).
_OVER_THE_AIR: Final = "wireless"


def _attribute(item: Any, name: str) -> Any:
    """Return an attribute of what the integration keeps, or say it moved."""
    try:
        return getattr(item, name)
    except (AttributeError, KeyError, TypeError) as err:
        raise CouldNotReadError(PROBLEM_COULD_NOT_READ) from err


def _held(handler: Any) -> list[Any]:
    """Return every object one of `aiounifi`'s handlers holds."""
    values = getattr(handler, "values", None)
    if not callable(values):
        raise CouldNotReadError(PROBLEM_COULD_NOT_READ)
    try:
        return list(values())
    except (AttributeError, KeyError, TypeError) as err:
        raise CouldNotReadError(PROBLEM_COULD_NOT_READ) from err


def _mac(value: Any) -> str | None:
    """Return a MAC address the way Home Assistant keeps it, None for none."""
    if not isinstance(value, str) or not value:
        return None
    return dr.format_mac(value)


def _number(value: Any) -> float | None:
    """Return a number the controller gave, None for anything else."""
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    return value


def _seen(value: Any) -> Measured:
    """Return when the controller last saw something, from its epoch seconds."""
    if (seconds := _number(value)) is None or seconds <= 0:
        return UNKNOWN
    return Measured(at=datetime.fromtimestamp(seconds, UTC), exact=True)


class UnifiLinks(LinkReader):
    """The client table of one UniFi Network site, and its devices' uplinks."""

    domain = UNIFI
    protocol = PROTOCOL_WIFI
    gives = (PROTOCOL_WIFI, PROTOCOL_WIRED)
    router = True

    _stop_listening: list[Callable[[], None]]

    def _hub(self) -> Any:
        """Return the hub the entry keeps while it is loaded.

        `components/unifi/__init__.py`: `UnifiConfigEntry`, `UnifiHub`.
        """
        if (hub := getattr(self.entry, "runtime_data", None)) is None:
            raise CouldNotReadError(PROBLEM_COULD_NOT_READ)
        return hub

    @override
    @callback
    def async_start(self) -> None:
        """Hear when a client or a device changes. Asks the controller nothing.

        And when the controller comes or goes: then its tables stop changing,
        and only the hub says so (`hub.signal_reachable`).
        """
        hub = self._hub()
        api = _attribute(hub, "api")
        # One by one: when one moved, those before it still stop.
        self._stop_listening = []
        for handler in ("clients", "devices"):
            subscribe = _attribute(_attribute(api, handler), "subscribe")
            self._stop_listening.append(subscribe(self._async_heard))
        if not isinstance(reachable := _attribute(hub, "signal_reachable"), str):
            raise CouldNotReadError(PROBLEM_COULD_NOT_READ)
        self._stop_listening.append(
            async_dispatcher_connect(self.hass, reachable, self._async_heard)
        )

    @override
    @callback
    def async_stop(self) -> None:
        """Stop listening."""
        for stop in getattr(self, "_stop_listening", ()):
            stop()
        self._stop_listening = []

    @callback
    def _async_heard(self, *_args: Any) -> None:
        """Compare again: a client may be on another access point now."""
        self.changed()

    @override
    async def async_read(self) -> Found:
        """Return the client table and the uplinks, as the controller said last.

        From memory in one go: nothing in here waits or sends.
        """
        hub = self._hub()
        # The controller cannot be reached: what the hub holds is from before.
        if _attribute(hub, "available") is not True:
            raise CouldNotReadError(PROBLEM_HUB_UNREACHABLE)

        api = _attribute(hub, "api")
        clients = _held(_attribute(api, "clients"))
        unifi_devices = _held(_attribute(api, "devices"))

        device = self._device_finder()

        # What the controller calls its own devices, for one Home Assistant
        # has no device for.
        names: dict[str, str] = {}
        for unifi_device in unifi_devices:
            mac = _mac(_attribute(unifi_device, "mac"))
            name = _attribute(unifi_device, "name")
            if mac is not None and isinstance(name, str) and name:
                names[mac] = name

        links = self._uplinks(unifi_devices, device, names)
        unnamed: Counter[tuple[str, str]] = Counter()
        for client in self._connected(hub, clients):
            found = self._client_link(client, device, names)
            if found is None:
                continue
            if found.from_device is None:
                unnamed[found.protocol, found.to_node] += 1
                continue
            links.append(found)

        return Found(
            links=tuple(links),
            unnamed=tuple(
                Unnamed(
                    protocol=protocol,
                    entry_id=self.entry.entry_id,
                    node=node,
                    device=device(node),
                    count=count,
                )
                for (protocol, node), count in sorted(unnamed.items())
            ),
        )

    def _device_finder(self) -> Callable[[str], str | None]:
        """Return how to find the device Home Assistant has for a MAC address."""
        registry = dr.async_get(self.hass)
        device_of: dict[str, str | None] = {}

        def device(mac: str) -> str | None:
            # UniFi's own device first. Without one, like a client whose
            # tracker is off, the device another integration has for it:
            # an ESPHome plug knows its own MAC address too.
            if mac not in device_of:
                connection = (dr.CONNECTION_NETWORK_MAC, mac)
                found = registry.async_get_device_by_connection(
                    connection, self.entry.entry_id
                ) or next(
                    iter(registry.async_get_devices(connections={connection})), None
                )
                device_of[mac] = found.id if found is not None else None
            return device_of[mac]

        return device

    def _connected(self, hub: Any, clients: list[Any]) -> list[Any]:
        """Return the clients the integration's own trackers say are connected.

        Seen within its detection time, and not caught in UniFi's wired bug
        (`components/unifi/device_tracker.py`, `async_client_is_connected_fn`).
        """
        config = _attribute(hub, "config")
        detection = _attribute(config, "option_detection_time")
        ignore_wired_bug = _attribute(config, "option_ignore_wired_bug")
        wireless = _attribute(_attribute(hub, "entity_loader"), "wireless_clients")
        is_wireless = _attribute(wireless, "is_wireless")
        if not isinstance(detection, timedelta) or not callable(is_wireless):
            raise CouldNotReadError(PROBLEM_COULD_NOT_READ)

        since = datetime.now(UTC) - detection
        connected = []
        for client in clients:
            seen = _seen(_attribute(client, "last_seen"))
            if seen.at is None or seen.at < since:
                continue
            if (
                _attribute(client, "is_wired") is True
                and not ignore_wired_bug
                and is_wireless(client)
            ):
                continue
            connected.append(client)
        return connected

    def _client_link(
        self,
        client: Any,
        device: Callable[[str], str | None],
        names: dict[str, str],
    ) -> Link | None:
        """Return the link from a client to its access point or switch."""
        if (mac := _mac(_attribute(client, "mac"))) is None:
            return None

        wired = _attribute(client, "is_wired") is True
        to = _mac(_attribute(client, "switch_mac" if wired else "access_point_mac"))
        if to is None:
            return None

        to_device = device(to)
        raw = _attribute(client, "raw")
        if not isinstance(raw, dict):
            raise CouldNotReadError(PROBLEM_COULD_NOT_READ)
        signal = None if wired else _number(raw.get("signal"))
        port = _number(_attribute(client, "switch_port")) if wired else None
        return Link(
            protocol=PROTOCOL_WIRED if wired else PROTOCOL_WIFI,
            source=UNIFI,
            entry_id=self.entry.entry_id,
            from_node=mac,
            to_node=to,
            from_device=device(mac),
            to_device=to_device,
            uses=True,
            known_from=KNOWN_CLIENT_TABLE,
            strength=WIFI_RSSI.word(signal),
            value=signal,
            unit=WIFI_RSSI.unit if signal is not None else None,
            # The access point hears the client.
            heard_by="to" if signal is not None else None,
            measured=_seen(_attribute(client, "last_seen")),
            to_name=names.get(to) if to_device is None else None,
            port=int(port) if port is not None else None,
        )

    def _uplinks(
        self,
        unifi_devices: list[Any],
        device: Callable[[str], str | None],
        names: dict[str, str],
    ) -> list[Link]:
        """Return what each connected UniFi device hangs on."""
        links = []
        for unifi_device in unifi_devices:
            if _attribute(unifi_device, "state") != _CONNECTED:
                continue
            mac = _mac(_attribute(unifi_device, "mac"))
            raw = _attribute(unifi_device, "raw")
            if not isinstance(raw, dict):
                raise CouldNotReadError(PROBLEM_COULD_NOT_READ)
            # Read the way Home Assistant's own uplink sensor does: a device
            # without the telemetry, like the gateway, hangs on nothing here.
            uplink = raw.get("uplink")
            if not isinstance(uplink, dict) or mac is None:
                continue
            if (to := _mac(uplink.get("uplink_mac"))) is None or uplink.get(
                "up"
            ) is False:
                continue

            to_device = device(to)
            port = _number(uplink.get("uplink_remote_port"))
            over_the_air = uplink.get("type") == _OVER_THE_AIR
            links.append(
                Link(
                    protocol=PROTOCOL_WIFI if over_the_air else PROTOCOL_WIRED,
                    source=UNIFI,
                    entry_id=self.entry.entry_id,
                    from_node=mac,
                    to_node=to,
                    from_device=device(mac),
                    to_device=to_device,
                    uses=True,
                    known_from=KNOWN_CLIENT_TABLE,
                    # The uplink says how fast, never how well it is heard.
                    strength=None,
                    value=None,
                    unit=None,
                    heard_by=None,
                    measured=_seen(_attribute(unifi_device, "last_seen")),
                    from_name=names.get(mac) if device(mac) is None else None,
                    to_name=names.get(to) if to_device is None else None,
                    port=int(port) if port is not None and not over_the_air else None,
                )
            )
        return links
