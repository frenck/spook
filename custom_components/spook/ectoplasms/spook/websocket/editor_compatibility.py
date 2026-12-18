"""Spook - Your homie."""

from __future__ import annotations

import json
from typing import TYPE_CHECKING, Any, override

from awesomeversion import AwesomeVersion
import voluptuous as vol

from homeassistant.components import websocket_api
from homeassistant.const import __version__ as ha_version
from homeassistant.loader import async_get_loaded_integration

from ....base.websocket import AbstractSpookWebSocketCommand
from ....const import DOMAIN, SPOOK_ROOT

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant

# Spook imports its commands in Home Assistant's import executor. Keep the
# contract of the running code even if an update replaces the files on disk.
CONTRACT = json.loads(
    (SPOOK_ROOT / "ectoplasms/spook/editor_contract.json").read_text()
)


def _protocol(value: object) -> int:
    """Require a positive integer. JSON booleans are integers in Python."""
    if not isinstance(value, int) or isinstance(value, bool) or value < 1:
        message = "expected a positive protocol number"
        raise vol.Invalid(message)
    return value


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Tell the editor which protocol it can use with this home."""

    command = "spook/editor/compatibility"
    admin_only = True
    schema = {
        vol.Required("version"): vol.All(str, vol.Length(min=1)),
        vol.Required("protocol_min"): _protocol,
        vol.Required("protocol_max"): _protocol,
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Choose the newest common protocol independently of release order."""
        if msg["protocol_min"] > msg["protocol_max"]:
            connection.send_error(
                msg["id"],
                websocket_api.ERR_INVALID_FORMAT,
                "protocol_min cannot exceed protocol_max",
            )
            return

        reason = None
        if AwesomeVersion(ha_version) < AwesomeVersion(CONTRACT["homeassistant_min"]):
            reason = "home_assistant_too_old"
        elif msg["protocol_max"] < CONTRACT["protocol_min"]:
            reason = "client_too_old"
        elif msg["protocol_min"] > CONTRACT["protocol_max"]:
            reason = "server_too_old"

        connection.send_result(
            msg["id"],
            {
                **CONTRACT,
                "version": str(async_get_loaded_integration(hass, DOMAIN).version),
                "protocol": None
                if reason
                else min(msg["protocol_max"], CONTRACT["protocol_max"]),
                "reason": reason,
                "capabilities": [],
            },
        )
