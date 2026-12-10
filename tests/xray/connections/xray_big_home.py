"""A big made-up home for X-ray's Connections: about two hundred devices.

Every way a device reaches Home Assistant that X-ray reads, in numbers a
real home has: Zigbee routers and end devices, some in no table, Z-Wave
with a try that did not get there, Thread, a Hue Bridge, an io-homecontrol
box, Wi-Fi and cable, Bluetooth, and a hub whose network nobody reads.
Four floors of five rooms. Never anyone's own home.

What `tests/xray/connections/test_reading.py` measures lines, size and time
on, and the pull request quotes.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

MEASURED = {"at": "2026-12-05T10:00:00Z", "exact": True}

FLOORS = 4
ROOMS_PER_FLOOR = 5

# Which of a kind is weak, or only tried: every so many, from the first.
_EVERY_NINTH_ROUTER = 9
_EVERY_FIFTH_BUTTON = 5
_EVERY_TENTH_NODE = 10
_WEAK_CLIENT_OF_TEN = 3
_HUE_STATUSES = ("reached", "reached", "reached", "issue", "unreachable")
_ONE_WAY_BULB = 7


def _device(device_id: str, integration: str, **overrides: Any) -> dict[str, Any]:
    return {
        "id": device_id,
        "name": device_id.replace("_", " ").title(),
        "kind": "device",
        "integration": integration,
        "hub": None,
        "part_of": None,
        "same_as": [],
        "state": "ok",
        "battery": None,
        "domain": "light",
        "integration_name": None,
        "battery_low": False,
        "area_inherited": False,
        "twin_of": None,
    } | overrides


def _link(
    from_device: str | None, to_device: str | None, **overrides: Any
) -> dict[str, Any]:
    return {
        "from": from_device,
        "to": to_device,
        "from_node": from_device,
        "to_node": to_device,
        "protocol": "zigbee",
        "source": "zha",
        "entry_id": "zha-entry",
        "uses": True,
        "known_from": "route_table",
        "strength": "strong",
        "value": 200,
        "unit": "lqi",
        "heard_by": "to",
        "measured": MEASURED,
        "to_home": False,
        "sleeps": False,
        "route_for": None,
        "behind": [],
    } | overrides


def _signal(device: str, **overrides: Any) -> dict[str, Any]:
    return {
        "device": device,
        "node": device,
        "protocol": "zigbee",
        "source": "zha",
        "entry_id": "zha-entry",
        "strength": "strong",
        "value": 200,
        "unit": "lqi",
        "rssi": None,
        "measured": MEASURED,
        "status": None,
    } | overrides


def _source(protocol: str, integration: str, entry_id: str, title: str) -> dict:
    return {
        "protocol": protocol,
        "integration": integration,
        "entry_id": entry_id,
        "title": title,
        "problem": None,
        "listen_only": [],
    }


@dataclass
class _Home:
    """What the big home is made of, added to network by network."""

    devices: list[dict[str, Any]] = field(default_factory=list)
    links: list[dict[str, Any]] = field(default_factory=list)
    signals: list[dict[str, Any]] = field(default_factory=list)

    def add(self, device_id: str, integration: str, **overrides: Any) -> str:
        """Add a device, and return its ID."""
        self.devices.append(_device(device_id, integration, **overrides))
        return device_id

    def zigbee(self) -> None:
        """Add twenty routers, twenty-five children and fifteen in no table.

        Each router hangs on the one before, every fourth on the
        coordinator. The fifteen have only their last hop, a few weak.
        """
        coordinator = self.add("zigbee_coordinator", "zha", kind="hub")
        routers: list[str] = []
        for number in range(20):
            router = self.add(f"zigbee_plug_{number}", "zha", hub=coordinator)
            parent = routers[number - 1] if number % 4 else coordinator
            weak = number % _EVERY_NINTH_ROUTER == _EVERY_NINTH_ROUTER - 1
            self.links.append(
                _link(
                    router,
                    parent,
                    to_home=parent == coordinator,
                    strength="weak" if weak else "strong",
                )
            )
            routers.append(router)

        for number in range(25):
            sensor = self.add(
                f"zigbee_sensor_{number}",
                "zha",
                hub=coordinator,
                domain="binary_sensor",
            )
            self.links.append(
                _link(sensor, routers[number % 20], known_from="child", sleeps=True)
            )

        for number in range(15):
            button = self.add(
                f"zigbee_button_{number}", "zha", hub=coordinator, domain="event"
            )
            weak = number % _EVERY_FIFTH_BUTTON == 0
            self.signals.append(
                _signal(button, strength="weak" if weak else "medium", value=90)
            )

    def zwave(self) -> None:
        """Add thirty nodes, each with its own first hop; three only tried."""
        controller = self.add("zwave_stick", "zwave_js", kind="hub")
        zwave = {"protocol": "zwave", "source": "zwave_js", "entry_id": "zwave-entry"}
        for number in range(30):
            node = self.add(f"zwave_node_{number}", "zwave_js", hub=controller)
            tried = number % _EVERY_TENTH_NODE == _EVERY_TENTH_NODE - 1
            self.links.append(
                _link(node, controller)
                | zwave
                | {"route_for": node, "to_home": True, "unit": "dBm"}
                | (
                    {"uses": False, "known_from": "tried", "strength": "none"}
                    if tried
                    else {}
                )
            )

    def thread(self) -> None:
        """Add ten routers on a border router without a device, a child each."""
        matter = {"protocol": "thread", "source": "matter", "entry_id": "matter-entry"}
        for number in range(10):
            router = self.add(f"thread_plug_{number}", "matter")
            child = self.add(
                f"thread_sensor_{number}", "matter", domain="binary_sensor"
            )
            self.links += [
                _link(router, None)
                | matter
                | {"to_node": "border", "to_name": "Border router", "to_home": True},
                _link(child, router) | matter | {"known_from": "child"},
            ]

    def hue(self) -> None:
        """Add a Hue Bridge with twenty-five bulbs: it says if it reaches them."""
        bridge = self.add("hue_bridge", "hue", kind="hub")
        hue = {
            "protocol": "zigbee",
            "source": "hue",
            "entry_id": "hue-entry",
            "value": None,
            "unit": None,
            "strength": None,
        }
        for number in range(25):
            bulb = self.add(f"hue_bulb_{number}", "hue", hub=bridge)
            word = {"status": _HUE_STATUSES[number % len(_HUE_STATUSES)]}
            if number == _ONE_WAY_BULB:
                word = {"status": "one_way", "strength": "weak"}
            self.signals.append(_signal(bulb) | hue | {"node": f"mac-{bulb}"} | word)

    def io_homecontrol(self) -> None:
        """Add a box with fifteen covers: it says how well it hears each."""
        box = self.add("tahoma", "overkiz", kind="hub")
        for number in range(15):
            cover = self.add(f"cover_{number}", "overkiz", hub=box, domain="cover")
            self.signals.append(
                _signal(
                    cover,
                    protocol="io_homecontrol",
                    source="overkiz",
                    entry_id="tahoma-entry",
                    strength=("strong", "medium", "weak")[number % 3],
                    value=None,
                    unit=None,
                    measured={"at": None, "exact": False},
                )
            )

    def wifi_and_bluetooth(self) -> None:
        """Add a gateway, a switch, two access points and thirty clients.

        The first client is a Bluetooth proxy too, used for ten devices.
        """
        unifi = {"source": "unifi", "entry_id": "unifi-entry", "unit": "dBm"}
        cable = unifi | {"protocol": "wired", "known_from": "client_table"}
        gateway = self.add("gateway", "unifi", kind="hub")
        switch = self.add("switch", "unifi", kind="hub")
        access_points = [
            self.add(f"access_point_{number}", "unifi") for number in range(2)
        ]
        self.links.append(_link(switch, gateway) | cable)
        self.links += [_link(each, switch) | cable for each in access_points]

        clients = []
        for number in range(30):
            client = self.add(f"wifi_thing_{number}", "esphome")
            weak = number % 10 == _WEAK_CLIENT_OF_TEN
            self.links.append(
                _link(client, access_points[number % 2])
                | unifi
                | {
                    "protocol": "wifi",
                    "known_from": "client_table",
                    "strength": "weak" if weak else "strong",
                }
            )
            clients.append(client)

        bluetooth = {
            "protocol": "bluetooth",
            "source": "bluetooth",
            "entry_id": "bluetooth-entry",
            "known_from": "hearing",
            "unit": "dBm",
        }
        self.links += [
            _link(self.add(f"bluetooth_thing_{number}", "switchbot"), clients[0])
            | bluetooth
            for number in range(10)
        ]

    def unread_hub(self) -> None:
        """Add a lock bridge whose own network nobody reads, with ten locks."""
        lock_bridge = self.add("lock_bridge", "nuki", kind="hub")
        for number in range(10):
            self.add(f"lock_{number}", "nuki", hub=lock_bridge, domain="lock")


def big_home() -> tuple[dict[str, Any], dict[str, Any]]:
    """Return the overview and the links answer of the big home."""
    home = _Home()
    home.zigbee()
    home.zwave()
    home.thread()
    home.hue()
    home.io_homecontrol()
    home.wifi_and_bluetooth()
    home.unread_hub()

    # Over four floors of five rooms, round the rooms in turn.
    areas = [
        {
            "id": f"room_{floor}_{room}",
            "name": f"Room {floor}.{room}",
            "floor": f"floor_{floor}",
            "icon": None,
            "devices": [],
        }
        for floor in range(FLOORS)
        for room in range(ROOMS_PER_FLOOR)
    ]
    for index, device in enumerate(home.devices):
        areas[index % len(areas)]["devices"].append(device["id"])

    overview = {
        "floors": [
            {
                "id": f"floor_{floor}",
                "name": f"Floor {floor}",
                "level": floor,
                "icon": None,
                "areas": [f"room_{floor}_{room}" for room in range(ROOMS_PER_FLOOR)],
            }
            for floor in range(FLOORS)
        ],
        "areas": areas,
        "devices": home.devices,
        "no_room": [],
        "services": [],
    }
    answer = {
        "links": home.links,
        "signals": home.signals,
        "sources": [
            _source("zigbee", "zha", "zha-entry", "Zigbee"),
            _source("zwave", "zwave_js", "zwave-entry", "Z-Wave"),
            _source("thread", "matter", "matter-entry", "Matter"),
            _source("zigbee", "hue", "hue-entry", "Hue Bridge"),
            _source("io_homecontrol", "overkiz", "tahoma-entry", "TaHoma"),
            _source("wifi", "unifi", "unifi-entry", "UniFi Network"),
            _source("bluetooth", "bluetooth", "bluetooth-entry", "Bluetooth"),
        ],
    }
    return overview, answer
