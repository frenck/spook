"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import voluptuous as vol

from ....base.websocket import ERR_NOT_LOADED, AbstractSpookWebSocketCommand
from ....xray.links.zigbee2mqtt_routes import (
    REFUSED_NO_TOPIC,
    REFUSED_NOT_CONNECTED,
    REFUSED_NOT_FOUND,
    REFUSED_OFFLINE,
    RefusedError,
    async_get_zigbee2mqtt_routes,
)

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant

# What each refusal says, in English: the page says it in the person's own
# language, by the code.
_REFUSED: Final = {
    REFUSED_NOT_FOUND: "There is no Zigbee2MQTT bridge {bridge}.",
    REFUSED_NOT_CONNECTED: "Home Assistant is not connected to the MQTT broker.",
    REFUSED_OFFLINE: "Zigbee2MQTT is offline.",
    REFUSED_NO_TOPIC: "The MQTT topic of this Zigbee2MQTT cannot be found.",
}


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Ask a Zigbee2MQTT for its routes, because a person said so.

    For administrators only, like the rest of X-ray. The only thing X-ray
    sends to a network, and only on this command.
    """

    command = "spook/xray/zigbee2mqtt_routes_ask"
    admin_only = True
    schema = {vol.Required("bridge"): str}

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Ask Zigbee2MQTT for its network map, and answer right away.

        `bridge` is the device of a Zigbee2MQTT bridge. Answers with that
        network the way `spook/xray/zigbee2mqtt_routes` says it, its
        `asking_since` set. Asked while a request of that network runs,
        it sends nothing, and answers that one. The answer of Zigbee2MQTT
        comes minutes later, as a tick of `spook/xray/subscribe`.

        Refused before anything is sent, with the code of why:
        `not_found` for no such bridge, `not_connected` while Home
        Assistant cannot reach the broker, `offline` while the bridge says
        Zigbee2MQTT is, and `no_topic` when its base topic cannot be told.
        """
        if (routes := async_get_zigbee2mqtt_routes(hass)) is None:
            connection.send_error(
                msg["id"], ERR_NOT_LOADED, "Spook is not loaded right now."
            )
            return

        try:
            network = await routes.async_ask(msg["bridge"])
        except RefusedError as err:
            connection.send_error(
                msg["id"],
                err.reason,
                _REFUSED[err.reason].format(bridge=msg["bridge"]),
            )
            return

        connection.send_result(msg["id"], network)
