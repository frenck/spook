"""A stand-in for Z-Wave JS, for the X-ray screenshots on spook.boo. Not Z-Wave JS.

It talks to no server and no stick. It holds a Z-Wave network in memory, in
the shape Spook's own Z-Wave reader reads
(`custom_components/spook/xray/links/zwave_js.py`), and Spook's check of
dead nodes too (`happiness/sources/mesh.py`): the client on
`entry.runtime_data`, its driver and controller, and each node with its
status and its statistics, the way the server sends them. The route of a
node's last message is in those statistics. So the routes in the pictures
come from Spook's own reader, the way they do in a real home. The devices
come from `screenshots_home`.
"""

from __future__ import annotations

from datetime import datetime, timedelta
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any

from homeassistant.util import dt as dt_util

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

DOMAIN = "zwave_js"

# The network's home ID.
HOME_ID = 0xE1A2B3C4

# A node's status (`NodeStatus` in Z-Wave JS).
_ALIVE = 4
_DEAD = 3

# What the stick says for a number it does not have (`RssiError`).
_NO_NUMBER = 127


def _listen(_event: str, _callback: Any) -> Any:
    """Listen for an event. This network sends none."""
    return lambda: None


class _Node(SimpleNamespace):  # pylint: disable=too-few-public-methods
    """One node of `zwave-js-server-python`: what Spook reads of it."""

    on = staticmethod(_listen)

    def __init__(self, minutes_ago: int, **held: Any) -> None:
        """Hold these, last heard from this many minutes ago."""
        super().__init__(**held)
        self._minutes_ago = minutes_ago

    @property
    def last_seen(self) -> datetime:
        """Return when Z-Wave JS last heard from it: never stale."""
        return dt_util.utcnow() - timedelta(minutes=self._minutes_ago)


def _route(home: Any, device: Any, node_id: dict[str, int]) -> dict[str, Any]:
    """Return the route of a node's last message, from the stick out.

    Every node on the way answered, with how well it heard the one after it.
    A message to a node that is not reachable broke between the last two
    repeaters, and nobody heard anything back.
    """
    repeaters: list[Any] = []
    hop = device
    while hop.via is not None and hop.via != home.zwave_stick:
        hop = next(other for other in home.zwave if other.name == hop.via)
        repeaters.insert(0, hop)

    if not device.reachable:
        return {
            "repeaters": [node_id[repeater.name] for repeater in repeaters],
            "rssi": _NO_NUMBER,
            "repeaterRSSI": [_NO_NUMBER for _ in repeaters],
            "routeFailedBetween": [
                node_id[repeater.name] for repeater in repeaters[-2:]
            ],
        }

    # The stick heard the first repeater, each repeater the next, the last
    # the node itself.
    heard = [*repeaters[1:], device]
    return {
        "repeaters": [node_id[repeater.name] for repeater in repeaters],
        "rssi": (repeaters[0] if repeaters else device).heard,
        "repeaterRSSI": [hearing.heard for hearing in heard[: len(repeaters)]],
    }


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Hold the network, and make its devices."""
    home = hass.data["screenshots_home"]
    # By its place in the list: the stick is node 1, like in every network.
    node_id = {device.name: index + 1 for index, device in enumerate(home.zwave)}

    def identifier(name: str) -> tuple[str, str]:
        """Return the identifier Z-Wave JS gives the device of a node."""
        return (DOMAIN, f"{HOME_ID}-{node_id[name]}")

    home.add_devices(
        entry,
        (
            (
                device,
                {
                    "identifiers": {identifier(device.name)},
                    "via_device": identifier(home.zwave_stick)
                    if device.via is not None
                    else None,
                },
            )
            for device in home.zwave
        ),
    )

    client = SimpleNamespace(connected=True, driver=None)
    nodes = {}
    for index, device in enumerate(home.zwave):
        is_stick = device.via is None
        statistics: dict[str, Any] = {"commandsTX": 120 + index * 7}
        if not is_stick:
            statistics["lwr"] = _route(home, device, node_id)
            statistics["commandsDroppedTX"] = 0 if device.reachable else 3
            if device.reachable:
                statistics["rssi"] = device.heard
        status = _ALIVE if device.reachable else _DEAD
        nodes[node_id[device.name]] = _Node(
            3 + index * 5 if device.reachable else 70,
            client=client,
            node_id=node_id[device.name],
            is_controller_node=is_stick,
            # A battery device sleeps between messages.
            can_sleep="battery" in device.measures,
            status=status,
            data={"status": status},
            ready=True,
            in_interview=False,
            interview_stage="Complete",
            statistics=SimpleNamespace(data=statistics),
        )

    client.driver = SimpleNamespace(
        controller=SimpleNamespace(
            home_id=HOME_ID,
            own_node_id=node_id[home.zwave_stick],
            nodes=nodes,
            on=_listen,
        )
    )
    entry.runtime_data = SimpleNamespace(client=client)

    await hass.config_entries.async_forward_entry_setups(entry, home.platforms)
    return True


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Let the network go."""
    return await hass.config_entries.async_unload_platforms(
        entry, hass.data["screenshots_home"].platforms
    )
