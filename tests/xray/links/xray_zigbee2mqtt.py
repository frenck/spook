"""A Zigbee2MQTT on the broker, the way it tells Home Assistant of itself.

Home Assistant's MQTT integration is real, with its discovery: what comes
in here are the discovery messages and states Zigbee2MQTT sends, built the
way Zigbee2MQTT builds them (`lib/extension/homeassistant.ts`,
`getDevicePayload`, `getDiscoveryTopic`, and the unique ID of each entity).
Only the broker underneath is pytest-homeassistant's made-up paho client.
"""

from __future__ import annotations

import asyncio
from datetime import timedelta
import json
from typing import TYPE_CHECKING, Any
from unittest.mock import Mock

from pytest_homeassistant.common import async_fire_mqtt_message, async_fire_time_changed

from homeassistant.helpers import device_registry as dr, entity_registry as er
from homeassistant.helpers.dispatcher import async_dispatcher_send
from homeassistant.util import dt as dt_util

if TYPE_CHECKING:
    from pytest_homeassistant.typing import MqttMockPahoClient

    from homeassistant.core import HomeAssistant

    from custom_components.spook.xray.links.zigbee2mqtt_routes import (
        XrayZigbee2MqttRoutes,
    )

DISCOVERY = "homeassistant"
ORIGIN = {"name": "Zigbee2MQTT", "sw": "2.7.1", "url": "https://www.zigbee2mqtt.io"}


class Zigbee2Mqtt:
    """One Zigbee2MQTT, by its base topic and its coordinator."""

    def __init__(
        self,
        hass: HomeAssistant,
        *,
        base_topic: str = "zigbee2mqtt",
        coordinator: str = "0x00124b0000000001",
    ) -> None:
        """Get ready, without sending anything yet."""
        self.hass = hass
        self.base_topic = base_topic
        self.coordinator = coordinator
        self.bridge_identifier = f"zigbee2mqtt_bridge_{coordinator}"
        # Zigbee2MQTT encodes its base topic into the topic of a group's or
        # the bridge's discovery: each character as its code.
        self._encoded = "".join(str(ord(character)) for character in base_topic)

    def _availability(self) -> list[dict[str, str]]:
        """Return the availability Zigbee2MQTT gives every entity."""
        return [
            {
                "topic": f"{self.base_topic}/bridge/state",
                "value_template": "{{ value_json.state }}",
            }
        ]

    def _discover(self, kind: str, key: str, object_id: str, payload: Any) -> None:
        """Send one discovery message, the way Zigbee2MQTT does."""
        async_fire_mqtt_message(
            self.hass,
            f"{DISCOVERY}/{kind}/{key}/{object_id}/config",
            json.dumps(payload),
        )

    async def async_bridge(self) -> str:
        """Announce the bridge and say it is online. Return its device ID."""
        self._discover(
            "binary_sensor",
            f"{self._encoded}_bridge_{self.coordinator}",
            "connection_state",
            {
                "device": {
                    "identifiers": [self.bridge_identifier],
                    "name": "Zigbee2MQTT Bridge",
                    "model": "Bridge",
                    "manufacturer": "Zigbee2MQTT",
                    "hw_version": "EmberZNet 8.0.2",
                    "sw_version": ORIGIN["sw"],
                },
                "origin": ORIGIN,
                "name": "Connection state",
                "device_class": "connectivity",
                "entity_category": "diagnostic",
                "state_topic": f"{self.base_topic}/bridge/state",
                "value_template": "{{ value_json.state }}",
                "payload_on": "online",
                "payload_off": "offline",
                "unique_id": (
                    f"bridge_{self.coordinator}_connection_state_{self.base_topic}"
                ),
                "object_id": "zigbee2mqtt_bridge_connection_state",
            },
        )
        await self.hass.async_block_till_done()
        self._online()
        await self.hass.async_block_till_done()
        return self.device_id(self.bridge_identifier)

    async def async_device(
        self,
        ieee: str,
        name: str,
        *,
        link_quality: bool = True,
        last_seen: str | None = None,
        on_bridge: bool = True,
    ) -> str:
        """Announce a device, with its link quality and last seen.

        Both are off by default in Zigbee2MQTT's discovery. Turned on means
        a person turned them on before: the registry kept them on. Last
        seen is only there when Zigbee2MQTT is told how to say it
        (`advanced.last_seen`), and only a timestamp with the ISO ways.
        Not on the bridge is what no Zigbee2MQTT sends: something else
        that only names itself the same. Return its device ID.
        """
        device = {
            "identifiers": [f"zigbee2mqtt_{ieee}"],
            "name": name,
            "model": "Aqara temperature and humidity sensor",
            "model_id": "WSDCGQ11LM",
            "manufacturer": "Aqara",
        }
        if on_bridge:
            device["via_device"] = self.bridge_identifier
        object_ids = ["temperature", "linkquality"]
        if last_seen is not None:
            object_ids.append("last_seen")

        for object_id in object_ids:
            unique_id = f"{ieee}_{object_id}_{self.base_topic}"
            if (object_id == "linkquality" and link_quality) or (
                object_id == "last_seen"
            ):
                # Turned on by the person, before.
                er.async_get(self.hass).async_get_or_create(
                    "sensor",
                    "mqtt",
                    unique_id,
                    suggested_object_id=f"{name}_{object_id}".lower().replace(" ", "_"),
                )

            payload: dict[str, Any] = {
                "availability": self._availability(),
                "device": device,
                "origin": ORIGIN,
                "state_topic": f"{self.base_topic}/{name}",
                "unique_id": unique_id,
                "object_id": f"{name}_{object_id}".lower().replace(" ", "_"),
                "value_template": f"{{{{ value_json.{object_id} }}}}",
            }
            if object_id == "temperature":
                payload |= {
                    "name": "Temperature",
                    "device_class": "temperature",
                    "state_class": "measurement",
                    "unit_of_measurement": "°C",
                }
            elif object_id == "linkquality":
                payload |= {
                    "name": "Linkquality",
                    "enabled_by_default": False,
                    "entity_category": "diagnostic",
                    "icon": "mdi:signal",
                    "state_class": "measurement",
                    "unit_of_measurement": "lqi",
                }
            else:
                payload |= {
                    "name": "Last seen",
                    "enabled_by_default": False,
                    "entity_category": "diagnostic",
                    "icon": "mdi:clock",
                }
                if last_seen.startswith("ISO_8601"):
                    payload["device_class"] = "timestamp"
            self._discover("sensor", ieee, object_id, payload)

        await self.hass.async_block_till_done()
        self._online()
        await self.hass.async_block_till_done()
        return self.device_id(f"zigbee2mqtt_{ieee}")

    def _online(self) -> None:
        """Say the bridge is online.

        Zigbee2MQTT keeps that retained, so a broker hands it to every new
        subscriber. The made-up one keeps nothing: sent again instead.
        """
        async_fire_mqtt_message(
            self.hass, f"{self.base_topic}/bridge/state", '{"state":"online"}'
        )

    async def async_group(self, group_id: int, name: str) -> None:
        """Announce a group: a device in Home Assistant, none of the network."""
        self._discover(
            "light",
            f"{self._encoded}_{group_id}",
            "light",
            {
                "availability": self._availability(),
                "device": {
                    "identifiers": [f"zigbee2mqtt_{self._encoded}_{group_id}"],
                    "name": name,
                    "model": "Group",
                    "manufacturer": "Zigbee2MQTT",
                    "via_device": self.bridge_identifier,
                },
                "origin": ORIGIN,
                "name": None,
                "schema": "json",
                "command_topic": f"{self.base_topic}/{name}/set",
                "state_topic": f"{self.base_topic}/{name}",
                "unique_id": f"{group_id}_light_{self.base_topic}",
            },
        )
        await self.hass.async_block_till_done()

    async def async_state(self, name: str, **state: Any) -> None:
        """Send a device's state, the way Zigbee2MQTT sends one per message."""
        async_fire_mqtt_message(
            self.hass, f"{self.base_topic}/{name}", json.dumps(state)
        )
        await self.hass.async_block_till_done()

    def device_id(self, identifier: str) -> str:
        """Return the ID of the device Home Assistant registered for an identifier."""
        (entry,) = self.hass.config_entries.async_entries("mqtt")
        device = dr.async_get(self.hass).async_get_device_by_identifier(
            ("mqtt", identifier), entry.entry_id
        )
        assert device is not None
        return device.id


# What Home Assistant's MQTT says once the broker confirmed subscriptions.
MQTT_PROCESSED_SUBSCRIPTIONS = "mqtt_processed_subscriptions"


async def async_ask(
    hass: HomeAssistant,
    routes: XrayZigbee2MqttRoutes,
    bridge: str,
    *,
    confirmed: bool = True,
) -> dict[str, Any]:
    """Ask for a network map, the way a press does, and return its answer.

    X-ray asks nothing before the broker confirmed it listens. Home
    Assistant sends subscriptions on a timer that a frozen clock never
    lets go, so the broker's confirmation is given here, the way Home
    Assistant gives it.
    """
    asking = asyncio.ensure_future(routes.async_ask(bridge))
    await async_confirm_subscriptions(hass, asking, confirmed=confirmed)
    return await asking


async def async_confirm_subscriptions(
    hass: HomeAssistant, waiting: asyncio.Future[Any], *, confirmed: bool = True
) -> None:
    """Confirm X-ray listens for a network map, as the broker would.

    Not confirmed, the clock is moved past how long X-ray waits for it.
    """
    client = hass.data["mqtt"].client
    client = getattr(client, "_mock_wraps", None) or client
    listening: list[tuple[str, int]] = []
    # Until X-ray listens, or is done: refused, it never does.
    for _ in range(100):
        await asyncio.sleep(0)
        if waiting.done():
            return
        listening = [
            (subscription.topic, 0)
            for subscription in client.subscriptions
            if subscription.topic.endswith("/bridge/response/networkmap")
        ]
        if listening:
            break
    assert listening, "X-ray never listened for a network map"

    if not confirmed:
        async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=11))
        return

    async_dispatcher_send(hass, MQTT_PROCESSED_SUBSCRIPTIONS, listening)


async def async_unload_mqtt(
    hass: HomeAssistant, mqtt_client_mock: MqttMockPahoClient
) -> None:
    """Unload MQTT again, and close the socket it never really opened.

    The client keeps a timer for its connection until the socket closes,
    which the made-up paho client never does on its own.
    """
    for entry in hass.config_entries.async_entries("mqtt"):
        await hass.config_entries.async_unload(entry.entry_id)
    mqtt_client_mock.on_socket_close(
        mqtt_client_mock, None, Mock(fileno=Mock(return_value=-1))
    )
    await hass.async_block_till_done()


class NetworkMap:
    """An answer of Zigbee2MQTT to a request for its network map.

    Written by hand, in the shape Zigbee2MQTT builds it in
    `lib/extension/networkMap.ts` (`networkScan`, `raw`) and answers it in
    `lib/util/utils.ts` (`getResponse`). Not copied from Zigbee2MQTT's own
    tests: those are GPL-3.0.

    Two shapes. From 2.7.0 on (`new`), every row of a routing table is
    there with its status, as `nextHopAddress`, and each link says the
    node's `deviceType` and `rxOnWhenIdle`. Before (`old`, from 1.35.0),
    a route row has `nextHop`, only the active ones are there, and a link
    says neither.
    """

    _TYPES = {"Coordinator": 0, "Router": 1, "EndDevice": 2}
    _RELATIONSHIP = {"parent": 0, "child": 1, "sibling": 2, "none": 3}

    def __init__(self, coordinator: str = "0x00124b0000000001") -> None:
        """Start with the coordinator."""
        self.nodes: list[dict[str, Any]] = []
        self.links: list[dict[str, Any]] = []
        self._nwk: dict[str, int] = {}
        self._types: dict[str, str] = {}
        self.node(coordinator, 0x0000, "Coordinator")

    def stranger(self, ieee: str, nwk: int) -> NetworkMap:
        """Add a router only a router hears: in no `nodes`, like one of another network."""
        self._nwk[ieee] = nwk
        self._types[ieee] = "Router"
        return self

    def node(
        self, ieee: str, nwk: int, kind: str, *, failed: list[str] | None = None
    ) -> NetworkMap:
        """Add a node: `Coordinator`, `Router` or `EndDevice`."""
        self._nwk[ieee] = nwk
        self._types[ieee] = kind
        self.nodes.append(
            {
                "ieeeAddr": ieee,
                "friendlyName": ieee,
                "type": kind,
                "networkAddress": nwk,
                "manufacturerName": "Made up",
                "modelID": "Made up",
                "failed": failed or [],
                "lastSeen": 1765000000000,
            }
        )
        return self

    def hears(  # noqa: PLR0913 # pylint: disable=too-many-arguments
        self,
        router: str,
        ieee: str,
        lqi: int,
        *,
        relationship: str = "sibling",
        sleeps: bool = False,
        routes_home: str | None = None,
    ) -> NetworkMap:
        """Add a row of a router's neighbour table: it hears `ieee`.

        `routes_home` is the status of the router's route to the
        coordinator through `ieee`, like `ACTIVE`.
        """
        self.links.append(
            {
                "router": router,
                "node": ieee,
                "lqi": lqi,
                "relationship": self._RELATIONSHIP[relationship],
                "sleeps": sleeps,
                "routes_home": routes_home,
            }
        )
        return self

    def value(self, shape: str = "new") -> dict[str, Any]:
        """Return the network map, in one of the two shapes."""
        links = []
        for row in self.links:
            nwk = self._nwk[row["node"]]
            link: dict[str, Any] = {
                "source": {"ieeeAddr": row["node"], "networkAddress": nwk},
                "target": {
                    "ieeeAddr": row["router"],
                    "networkAddress": self._nwk[row["router"]],
                },
                "linkquality": row["lqi"],
                "lqi": row["lqi"],
                "depth": 1,
                "relationship": row["relationship"],
                "routes": [],
                "sourceIeeeAddr": row["node"],
                "targetIeeeAddr": row["router"],
                "sourceNwkAddr": nwk,
            }
            status = row["routes_home"]
            if shape == "new":
                link |= {
                    "deviceType": self._TYPES[self._types[row["node"]]],
                    "rxOnWhenIdle": 0 if row["sleeps"] else 1,
                    "permitJoining": 0,
                }
                if status is not None:
                    link["routes"].append(
                        {
                            "destinationAddress": 0x0000,
                            "status": status,
                            "nextHopAddress": nwk,
                            "memoryConstrained": 0,
                            "manyToOne": 1,
                            "routeRecordRequired": 0,
                            "reserved1": 0,
                        }
                    )
            elif status == "ACTIVE":
                link["routes"].append(
                    {"destinationAddress": 0x0000, "status": status, "nextHop": nwk}
                )
            links.append(link)
        return {"nodes": self.nodes, "links": links}

    def answer(self, transaction: str | None, shape: str = "new") -> str:
        """Return Zigbee2MQTT's answer, with the transaction it was asked with."""
        answer: dict[str, Any] = {
            "data": {"type": "raw", "routes": True, "value": self.value(shape)},
            "status": "ok",
        }
        if transaction is not None:
            answer["transaction"] = transaction
        return json.dumps(answer)


def error_answer(transaction: str, error: str) -> str:
    """Return Zigbee2MQTT's answer when it could not make its network map."""
    return json.dumps(
        {"data": {}, "status": "error", "error": error, "transaction": transaction}
    )
