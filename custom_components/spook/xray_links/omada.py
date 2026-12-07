"""Spook - Your homie. Which access point a device is on, by TP-Link Omada.

Home Assistant's TP-Link Omada integration keeps what the controller tells
it on the entry (`entry.runtime_data`, `OmadaSiteController`), polled by
its coordinators: the site's Wi-Fi clients that are connected now
(`clients_coordinator`), and its Omada devices (`devices_coordinator`),
as `tplink_omada_client` objects.

What that gives, and what it does not:

- Per Wi-Fi client: the access point it is on (`ap_mac`), how well the
  access point hears it (`rssi`, in dBm), and when the controller last saw
  it (`last_seen`). That is the client table: a link from the client to
  its access point, never a route through more.
- Not the clients on a cable: the integration keeps only those on Wi-Fi.
- Not what an access point or switch hangs on: the integration does not
  keep it. A way in ends at the access point.
- Never Home Assistant: it is a client on this network itself, not where it
  ends. So no link here is `to_home`.
- Clients Home Assistant has no device for are counted per access point,
  and nothing else of them leaves here: not their name, not their address.

Nothing here asks the controller anything. It reads what Home Assistant's
Omada integration already holds, and hears when it changes. Every touch of
it is fenced: when one moves in an update, this network says it could not
be read, and nothing else breaks.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any, Final, override

from homeassistant.core import callback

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
from .router import (
    attribute,
    client_table,
    device_finder,
    given,
    mac_address,
    number,
)

if TYPE_CHECKING:
    from collections.abc import Callable

TPLINK_OMADA: Final = "tplink_omada"


def _data(coordinator: Any) -> dict[Any, Any]:
    """Return what one of the integration's coordinators holds."""
    data = attribute(coordinator, "data")
    if not isinstance(data, dict):
        raise CouldNotReadError(PROBLEM_COULD_NOT_READ)
    return data


def _seen(value: Any) -> Measured:
    """Return when the controller last saw a client, from its epoch seconds."""
    if (seconds := number(value)) is None or seconds <= 0:
        return UNKNOWN
    return Measured(at=datetime.fromtimestamp(seconds, UTC), exact=True)


class OmadaLinks(LinkReader):
    """The Wi-Fi clients of one Omada site, on their access points."""

    domain = TPLINK_OMADA
    protocol = PROTOCOL_WIFI
    router = True

    _stop_listening: list[Callable[[], None]]

    def _controller(self) -> Any:
        """Return the controller the entry keeps while it is loaded.

        `components/tplink_omada/__init__.py`: `OmadaConfigEntry`,
        `OmadaSiteController`.
        """
        if (controller := getattr(self.entry, "runtime_data", None)) is None:
            raise CouldNotReadError(PROBLEM_COULD_NOT_READ)
        return controller

    @override
    @callback
    def async_start(self) -> None:
        """Hear when the clients or the devices are polled. Asks nothing."""
        controller = self._controller()
        # One by one: when one moved, those before it still stop.
        self._stop_listening = []
        for coordinator in ("clients_coordinator", "devices_coordinator"):
            add_listener = attribute(
                attribute(controller, coordinator), "async_add_listener"
            )
            self._stop_listening.append(add_listener(self._async_heard))

    @override
    @callback
    def async_stop(self) -> None:
        """Stop listening."""
        for stop in getattr(self, "_stop_listening", ()):
            stop()
        self._stop_listening = []

    @callback
    def _async_heard(self) -> None:
        """Compare again: a client may be on another access point now."""
        self.changed()

    @override
    async def async_read(self) -> Found:
        """Return the client table, as the controller said last.

        From memory in one go: nothing in here waits or sends.
        """
        controller = self._controller()
        clients_coordinator = attribute(controller, "clients_coordinator")
        # The last poll failed: what it holds is from before.
        if attribute(clients_coordinator, "last_update_success") is not True:
            raise CouldNotReadError(PROBLEM_HUB_UNREACHABLE)

        clients = list(_data(clients_coordinator).values())
        omada_devices = list(
            _data(attribute(controller, "devices_coordinator")).values()
        )

        device = device_finder(self.hass, self.entry.entry_id)

        # What the controller calls its access points, for one Home
        # Assistant has no device for.
        names: dict[str, str] = {}
        for omada_device in omada_devices:
            mac = mac_address(attribute(omada_device, "mac"))
            name = given(omada_device, "name")
            if mac is not None and isinstance(name, str) and name:
                names[mac] = name

        return client_table(
            self.entry.entry_id,
            (
                found
                for client in clients
                if (found := self._client_link(client, device, names)) is not None
            ),
        )

    def _client_link(
        self,
        client: Any,
        device: Callable[[str], str | None],
        names: dict[str, str],
    ) -> Link | None:
        """Return the link from a Wi-Fi client to its access point."""
        # Older controllers list the clients that left too.
        if given(client, "is_active") is False:
            return None
        if (mac := mac_address(attribute(client, "mac"))) is None:
            return None
        if (to := mac_address(given(client, "ap_mac"))) is None:
            return None

        to_device = device(to)
        signal = number(given(client, "rssi"))
        return Link(
            protocol=PROTOCOL_WIFI,
            source=TPLINK_OMADA,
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
            measured=_seen(given(client, "last_seen")),
            to_name=names.get(to) if to_device is None else None,
        )
