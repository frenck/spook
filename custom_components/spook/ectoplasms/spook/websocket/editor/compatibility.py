"""Spook - Your homie."""

from __future__ import annotations

import json
from typing import TYPE_CHECKING, Any, override

from awesomeversion import AwesomeVersion
import voluptuous as vol

from homeassistant.components import websocket_api
from homeassistant.const import __version__ as ha_version
from homeassistant.loader import async_get_loaded_integration

from .....base.websocket import AbstractSpookWebSocketCommand
from .....const import DOMAIN, SPOOK_ROOT
from ...editor.access import async_look_for_tailscale, origin_of, refusal, refuse
from ...editor.session import negotiate

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant

# Spook imports its commands in Home Assistant's import executor. Keep the
# contract of the running code even if an update replaces the files on disk.
CONTRACT = json.loads(
    (SPOOK_ROOT / "ectoplasms/spook/editor/contract.json").read_text()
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
    # Validate here so even a malformed offer ends the previous session.
    schema = {vol.Extra: object}
    _offer = vol.Schema(
        {
            "id": int,
            "type": command,
            vol.Required("version"): vol.All(str, vol.Length(min=1)),
            vol.Required("protocol_min"): _protocol,
            vol.Required("protocol_max"): _protocol,
        }
    )

    def _validate_offer(self, msg: dict[str, Any]) -> None:
        """Check the message shape and the order of its protocol bounds."""
        self._offer(msg)
        if msg["protocol_min"] > msg["protocol_max"]:
            message = "protocol_min cannot exceed protocol_max"
            raise vol.Invalid(message)

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Choose the newest common protocol independently of release order."""
        try:
            self._validate_offer(msg)
        except vol.Invalid as err:
            negotiate(hass, connection, None)
            connection.send_error(msg["id"], websocket_api.ERR_INVALID_FORMAT, str(err))
            return

        # Before anything about versions: an update fixes none of this. An
        # error, not a reason in the answer: an extension of before this
        # setting stops at an error it does not know, and says to check the
        # logs, where the reason is.
        await async_look_for_tailscale(hass, connection)
        if refused := refusal(hass, origin_of(hass, connection)):
            negotiate(hass, connection, None)
            refuse(connection, msg["id"], refused, log=True)
            return

        reason = None
        if AwesomeVersion(ha_version) < AwesomeVersion(CONTRACT["homeassistant_min"]):
            reason = "home_assistant_too_old"
        elif msg["protocol_max"] < CONTRACT["protocol_min"]:
            reason = "client_too_old"
        elif msg["protocol_min"] > CONTRACT["protocol_max"]:
            reason = "server_too_old"

        protocol = (
            None if reason else min(msg["protocol_max"], CONTRACT["protocol_max"])
        )
        connection.send_result(
            msg["id"],
            {
                **CONTRACT,
                "version": str(async_get_loaded_integration(hass, DOMAIN).version),
                "protocol": protocol,
                "reason": reason,
                "capabilities": negotiate(hass, connection, protocol),
            },
        )
