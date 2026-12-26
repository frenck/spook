"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from ......base.websocket import AbstractSpookWebSocketCommand
from ....editor.capabilities import POINT
from ....editor.inspection import PAIR, async_point

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


def _index(value: object) -> int:
    """Reject booleans, which Python considers integers."""
    if not isinstance(value, int) or isinstance(value, bool):
        message = "expected a path index"
        raise vol.Invalid(message)
    return value


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Send a selection to the other side of a paired session."""

    command = POINT
    admin_only = True
    schema = {
        **PAIR,
        vol.Optional("reveal"): bool,
        vol.Required("path"): vol.All(
            list,
            vol.Length(max=64),
            [
                vol.Any(
                    vol.All(str, vol.Length(min=1, max=256)),
                    vol.All(_index, vol.Range(min=0, max=2147483647)),
                )
            ],
        ),
    }

    @override
    async def async_handle(
        self, hass: HomeAssistant, connection: ActiveConnection, msg: dict[str, Any]
    ) -> None:
        """Send a selection to the other side of a paired session."""
        async_point(hass, connection, msg)
