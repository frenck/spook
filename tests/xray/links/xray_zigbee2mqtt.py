"""A Zigbee2MQTT on the broker, the way it tells Home Assistant of itself.

Home Assistant's MQTT integration is real, with its discovery: what comes
in here are the discovery messages and states Zigbee2MQTT sends, built the
way Zigbee2MQTT builds them (`lib/extension/homeassistant.ts`,
`getDevicePayload`, `getDiscoveryTopic`, and the unique ID of each entity).
Only the broker underneath is pytest-homeassistant's made-up paho client.
"""

from __future__ import annotations

import json
from typing import TYPE_CHECKING, Any
from unittest.mock import Mock

from pytest_homeassistant.common import async_fire_mqtt_message

from homeassistant.helpers import device_registry as dr, entity_registry as er

if TYPE_CHECKING:
    from pytest_homeassistant.typing import MqttMockPahoClient

    from homeassistant.core import HomeAssistant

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
