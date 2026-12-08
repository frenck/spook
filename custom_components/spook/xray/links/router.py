"""Spook - Your homie. What the readers of a router share.

A router knows who is on which of its access points or ports: its client
table. The readers of UniFi, Omada, Mikrotik and FRITZ!Box read that table
from what Home Assistant's integration already holds, the same way:

- A client is found by its MAC address: the device its router's
  integration has for it first, else the device another integration has
  with the same address, like an ESPHome plug.
- A client Home Assistant has no device for is only counted on the access
  point or switch it is on. Its name and address never leave the reader.
- Every touch of what the integration keeps is fenced: an attribute that
  moved in an update says this network could not be read, and nothing
  else breaks.
- Never a listener of an integration's coordinator: the first listener
  starts its polling, and that asks the router. A reader hears a signal
  the integration sends anyway, or looks again on a timer of its own.
"""

from __future__ import annotations

from collections import Counter
from datetime import timedelta
from typing import TYPE_CHECKING, Any, Final

from homeassistant.core import callback
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers.event import async_track_time_interval

from .link import PROBLEM_COULD_NOT_READ, CouldNotReadError, Found, Unnamed

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable
    from datetime import datetime

    from homeassistant.core import HomeAssistant

    from .link import Link


# How often a reader without a signal to hear looks again. It reads memory:
# what the integration polled meanwhile, if anyone made it poll.
LOOK_AGAIN: Final = timedelta(minutes=1)


@callback
def look_again(
    hass: HomeAssistant, changed: Callable[[], None], name: str
) -> Callable[[], None]:
    """Say what a router said may have changed, every so often: return how to stop."""

    @callback
    def _async_look_again(_now: datetime) -> None:
        """Say so. A callback: without, Home Assistant runs it in a thread."""
        changed()

    return async_track_time_interval(hass, _async_look_again, LOOK_AGAIN, name=name)


def attribute(item: Any, name: str) -> Any:
    """Return an attribute of what the integration keeps, or say it moved."""
    try:
        return getattr(item, name)
    except (AttributeError, KeyError, TypeError) as err:
        raise CouldNotReadError(PROBLEM_COULD_NOT_READ) from err


def given(item: Any, name: str) -> Any:
    """Return what the router gave of one client, None when it gave nothing.

    A property over the router's own answer raises `KeyError` when that
    answer lacks the field: that is this client, not an update. One that is
    gone from the class altogether is an update: that still says it moved.
    """
    try:
        return getattr(item, name)
    except KeyError:
        return None
    except (AttributeError, TypeError) as err:
        raise CouldNotReadError(PROBLEM_COULD_NOT_READ) from err


def mac_address(value: Any) -> str | None:
    """Return a MAC address the way Home Assistant keeps it, None for none."""
    if not isinstance(value, str) or not value:
        return None
    return dr.format_mac(value)


def number(value: Any) -> float | None:
    """Return a number the router gave, None for anything else."""
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    return value


def device_finder(hass: HomeAssistant, entry_id: str) -> Callable[[str], str | None]:
    """Return how to find the device Home Assistant has for a MAC address."""
    registry = dr.async_get(hass)
    device_of: dict[str, str | None] = {}

    def device(address: str) -> str | None:
        # The router's own device first. Without one, like a client whose
        # tracker is off, the device another integration has for it: an
        # ESPHome plug knows its own MAC address too.
        if address not in device_of:
            connection = (dr.CONNECTION_NETWORK_MAC, address)
            found = registry.async_get_device_by_connection(
                connection, entry_id
            ) or next(iter(registry.async_get_devices(connections={connection})), None)
            device_of[address] = found.id if found is not None else None
        return device_of[address]

    return device


def client_table(
    entry_id: str, clients: Iterable[Link], *, links: Iterable[Link] = ()
) -> Found:
    """Return what a router says: its clients, and how it hangs together.

    A client Home Assistant has no device for is only counted on the node it
    is on. `links` are the router's own, like an access point on a switch:
    those stay, with or without a device.
    """
    found = list(links)
    unnamed: Counter[tuple[str, str]] = Counter()
    node_device: dict[str, str | None] = {}
    for link in clients:
        if link.from_device is None:
            unnamed[link.protocol, link.to_node] += 1
            node_device[link.to_node] = link.to_device
            continue
        found.append(link)

    return Found(
        links=tuple(found),
        unnamed=tuple(
            Unnamed(
                protocol=protocol,
                entry_id=entry_id,
                node=node,
                device=node_device[node],
                count=count,
            )
            for (protocol, node), count in sorted(unnamed.items())
        ),
    )
