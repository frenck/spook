"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from ....base.websocket import AbstractSpookWebSocketCommand
from ..rules import async_describe_rules, async_set_up_rules

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """List Spook's rules, and whether each one is on."""

    command = "spook/rules/list"
    admin_only = True

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Answer with every rule there is."""
        if (set_up := async_set_up_rules(hass, connection, msg)) is None:
            return

        _, manager = set_up
        connection.send_result(
            msg["id"],
            {"rules": async_describe_rules(hass, manager, manager.rules)},
        )
