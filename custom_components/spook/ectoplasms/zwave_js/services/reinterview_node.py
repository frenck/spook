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
    """Z-Wave JS service to re-interview devices.

    What Re-interview on a device page does, for any number of devices,
    from an automation. The request goes out without waiting for an answer,
    the way Home Assistant's own repair sends it: the interview runs
    afterwards, and can take minutes, or until a device on a battery wakes
    up. This does not wait for it.

    An admin action: Home Assistant keeps the command behind it to admins.
    """

    domain = ZWAVE_JS_DOMAIN
    service = "reinterview_node"
    schema = TARGET_SCHEMA
    supports_response = SupportsResponse.OPTIONAL

    async def async_handle_service(self, call: ServiceCall) -> ServiceResponse:
        """Handle the service call."""

        async def _reinterview(node: Node) -> None:
            # Sent without waiting for an answer, so the only failure there
            # is to see is the request not getting out.
            await node.async_refresh_info()

        started, failed = await async_one_node_at_a_time(self.hass, call, _reinterview)

        if call.return_response:
            return {"started": started, "failed": failed}

        # Nobody reads a response, so a failure would go unseen. Raised
        # only now, once every device had its turn.
        if failed:
            raise HomeAssistantError(
                translation_domain=DOMAIN,
                translation_key="zwave_js_reinterview_node_failed",
                translation_placeholders={"failures": failures(failed)},
            )

        return None
