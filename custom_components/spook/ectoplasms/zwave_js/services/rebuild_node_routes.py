"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.core import SupportsResponse
from homeassistant.exceptions import HomeAssistantError

from ....const import DOMAIN
from ....services import AbstractSpookAdminService
from ..nodes import (
    TARGET_SCHEMA,
    ZWAVE_JS_DOMAIN,
    async_one_node_at_a_time,
    failures,
)

if TYPE_CHECKING:
    from zwave_js_server.model.node import Node

    from homeassistant.core import ServiceCall, ServiceResponse


class SpookService(AbstractSpookAdminService):
    """Z-Wave JS service to rebuild the routes of devices.

    What Rebuild routes on a device page does, for any number of devices,
    from an automation. Each rebuild is done before the next one starts: a
    rebuild keeps the radio busy, and two would fight over it.

    An admin action: Home Assistant keeps the command behind it to admins.
    """

    domain = ZWAVE_JS_DOMAIN
    service = "rebuild_node_routes"
    schema = TARGET_SCHEMA
    supports_response = SupportsResponse.OPTIONAL

    async def async_handle_service(self, call: ServiceCall) -> ServiceResponse:
        """Handle the service call."""

        async def _rebuild(node: Node) -> None:
            # The node's own client has the controller of its network: with
            # two networks, each node is rebuilt by its own. A rebuild takes
            # a while, and the connection can drop before this one's turn.
            if (driver := node.client.driver) is None:
                msg = "The Z-Wave JS driver is not ready"
                raise HomeAssistantError(msg)

            # Answered once the rebuild is done, with whether it worked.
            if not await driver.controller.async_rebuild_node_routes(node):
                msg = "Z-Wave JS could not rebuild its routes"
                raise HomeAssistantError(msg)

        rebuilt, failed = await async_one_node_at_a_time(self.hass, call, _rebuild)

        if call.return_response:
            return {"rebuilt": rebuilt, "failed": failed}

        # Nobody reads a response, so a failure would go unseen. Raised
        # only now, once every device had its turn.
        if failed:
            raise HomeAssistantError(
                translation_domain=DOMAIN,
                translation_key="zwave_js_rebuild_node_routes_failed",
                translation_placeholders={"failures": failures(failed)},
            )

        return None
