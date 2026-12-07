"""Spook - Your homie. Which FRITZ! a device is on, by the FRITZ!Box mesh.

Home Assistant's FRITZ!Box Tools integration keeps what the box tells it on
the entry (`entry.runtime_data`, `AvmWrapper`), scanned every so often:
every client it follows (`devices`), with what the box's mesh said of it.

What that gives, and what it does not:

- Per client: the FRITZ! it is on, by the name the mesh gives it
  (`connected_to`), like the box itself or a FRITZ!Repeater, whether on
  Wi-Fi or a cable (`connection_type`), and how well a Wi-Fi client is
  heard (`link_info.signal_strength`, in dBm). That is the client table: a
  link from the client to that FRITZ!, never a route through more.
- The FRITZ! by its name only: the mesh says no more of it, and a node is
  never mapped to a device by name. So the FRITZ! is a node with the name
  the mesh gives it, next to the device Home Assistant has for the box.
- Not what a repeater hangs on: the integration does not keep it.
- Nothing without the mesh: a box without it, or set to the old way of
  finding devices, says nobody is on anything. Nor a box that is a
  repeater in a mesh: the box that leads it says where each client is.
- Never Home Assistant: it is a client on this network itself. So no link
  here is `to_home`.
- Clients Home Assistant has no device for are counted per FRITZ!, and
  nothing else of them leaves here: not their name, not their address.

Nothing here asks the box anything. It reads what Home Assistant's FRITZ!
integration already holds, hears when it scans, and looks again every so
often. Every touch of it is fenced: when one moves in an update, this
network says it could not be read, and nothing else breaks.
"""

from __future__ import annotations

from datetime import datetime
from typing import TYPE_CHECKING, Any, Final, override

from homeassistant.core import callback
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
)
from .matter import WIFI_RSSI
from .router import (
    attribute,
    client_table,
    device_finder,
    look_again,
    mac_address,
    number,
)

if TYPE_CHECKING:
    from collections.abc import Callable

FRITZ: Final = "fritz"

# How a client is on its FRITZ! (`components/fritz/const.py`).
_WIFI: Final = "WLAN"
_CABLE: Final = "LAN"
# Its role in the mesh when it is a repeater (`MeshRoles`, a `StrEnum`).
_REPEATER: Final = "slave"


class FritzLinks(LinkReader):
    """The clients of one FRITZ!Box mesh, on the FRITZ! they are on."""

    domain = FRITZ
    protocol = PROTOCOL_WIFI
    gives = (PROTOCOL_WIFI, PROTOCOL_WIRED)
    router = True

    _stop_listening: list[Callable[[], None]]

    def _wrapper(self) -> Any:
        """Return what the entry keeps while it is loaded.

        `components/fritz/coordinator.py`: `FritzConfigEntry`, `AvmWrapper`.
        """
        if (wrapper := getattr(self.entry, "runtime_data", None)) is None:
            raise CouldNotReadError(PROBLEM_COULD_NOT_READ)
        return wrapper

    @override
    @callback
    def async_start(self) -> None:
        """Hear when the clients are scanned, and look again. Asks nothing.

        Each poll scans the clients, and the box says so after
        (`signal_device_update`). A box that became a repeater, or a poll
        that failed, says nothing: so it looks again every so often too.
        Never a listener of its coordinator: the first one starts its
        polling, and that asks the box.
        """
        wrapper = self._wrapper()
        if not isinstance(scanned := attribute(wrapper, "signal_device_update"), str):
            raise CouldNotReadError(PROBLEM_COULD_NOT_READ)
        self._stop_listening = [
            async_dispatcher_connect(self.hass, scanned, self._async_heard),
            look_again(
                self.hass,
                self.changed,
                f"Spook X-ray FRITZ!Box links of {self.entry.title}",
            ),
        ]

    @override
    @callback
    def async_stop(self) -> None:
        """Stop listening."""
        for stop in getattr(self, "_stop_listening", ()):
            stop()
        self._stop_listening = []

    @callback
    def _async_heard(self, *_args: Any) -> None:
        """Compare again: a client may be on another FRITZ! now."""
        self.changed()

    @override
    async def async_read(self) -> Found:
        """Return the clients on each FRITZ!, as the box said last.

        From memory in one go: nothing in here waits or sends.
        """
        wrapper = self._wrapper()
        # The last poll failed: what it holds is from before.
        if attribute(wrapper, "last_update_success") is not True:
            raise CouldNotReadError(PROBLEM_HUB_UNREACHABLE)

        # A repeater cannot read the mesh: its scan stops before it updates
        # a client, so what it holds is from when it led. The box that
        # leads the mesh says where each client is.
        if attribute(wrapper, "mesh_role") == _REPEATER:
            return Found()

        followed = attribute(wrapper, "devices")
        if not isinstance(followed, dict):
            raise CouldNotReadError(PROBLEM_COULD_NOT_READ)

        device = device_finder(self.hass, self.entry.entry_id)
        return client_table(
            self.entry.entry_id,
            (
                found
                for client in list(followed.values())
                if (found := self._client_link(client, device)) is not None
            ),
        )

    def _client_link(
        self,
        client: Any,
        device: Callable[[str], str | None],
    ) -> Link | None:
        """Return the link from a client to the FRITZ! it is on."""
        if attribute(client, "is_connected") is not True:
            return None
        if (mac := mac_address(attribute(client, "mac_address"))) is None:
            return None
        to = attribute(client, "connected_to")
        kind = attribute(client, "connection_type")
        # Without the mesh, nobody says where it is.
        if not isinstance(to, str) or not to or kind not in (_WIFI, _CABLE):
            return None

        wifi = kind == _WIFI
        link_info = attribute(client, "link_info")
        signal = (
            number(attribute(link_info, "signal_strength"))
            if wifi and link_info is not None
            else None
        )
        # The box says it in dBm: anything else is no reading.
        if signal is not None and signal >= 0:
            signal = None

        last_activity = attribute(client, "last_activity")
        return Link(
            protocol=PROTOCOL_WIFI if wifi else PROTOCOL_WIRED,
            source=FRITZ,
            entry_id=self.entry.entry_id,
            from_node=mac,
            to_node=to,
            from_device=device(mac),
            to_device=None,
            uses=True,
            known_from=KNOWN_CLIENT_TABLE,
            strength=WIFI_RSSI.word(signal),
            value=signal,
            unit=WIFI_RSSI.unit if signal is not None else None,
            # The FRITZ! hears the client.
            heard_by="to" if signal is not None else None,
            measured=(
                Measured(at=last_activity, exact=True)
                if isinstance(last_activity, datetime)
                else UNKNOWN
            ),
            to_name=to,
        )
