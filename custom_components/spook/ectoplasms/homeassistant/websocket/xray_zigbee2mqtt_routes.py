"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from ....base.websocket import ERR_NOT_LOADED, AbstractSpookWebSocketCommand
from ....xray.links.zigbee2mqtt_routes import async_get_zigbee2mqtt_routes

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Show how the routes X-ray asked Zigbee2MQTT for are.

    For administrators only, like the rest of X-ray.
    """

    command = "spook/xray/zigbee2mqtt_routes"
    admin_only = True

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Answer with each Zigbee2MQTT network, and how its routes are.

        `networks`: one per Zigbee2MQTT bridge on the broker. `bridge` is
        the bridge's device, `entry_id` the broker's config entry, `topic`
        Zigbee2MQTT's base topic, null when it cannot be told. `devices`:
        the devices on that bridge, so a page of one device finds its
        network.
        `asking_since`: when the request that runs now was sent, null when
        none runs. `taken`: when the answer of the routes there are now
        came, null when there are none. Every table in it was read before.
        `unanswered`: how many routers did not answer that request.
        `failure`: why the last request gave no routes, null when it did:
        its `reason` (`timeout`, `error`, `unreadable`), `at`, `error`
        with Zigbee2MQTT's own words for `error`, and `minutes` it was
        waited for, for `timeout`. Routes from before stay until the
        next answer.

        Ask again on a tick of `spook/xray/subscribe` that says
        `zigbee2mqtt_routes`. The routes themselves are links of
        `spook/xray/links`.
        """
        if (routes := async_get_zigbee2mqtt_routes(hass)) is None:
            connection.send_error(
                msg["id"], ERR_NOT_LOADED, "Spook is not loaded right now."
            )
            return

        connection.send_result(msg["id"], {"networks": routes.async_networks()})
