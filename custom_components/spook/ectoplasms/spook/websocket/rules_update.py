"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from ....base.settings import async_get_settings
from ....base.websocket import AbstractSpookWebSocketCommand
from ..rules import ERR_UNKNOWN_RULE, async_describe_rules, async_set_up_rules

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Switch Spook's rules on or off, one or several at once."""

    command = "spook/rules/update"
    admin_only = True
    schema = {
        vol.Required("rules"): vol.All({str: bool}, vol.Length(min=1)),
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Switch the rules, and answer with how they are now.

        All or nothing: one rule Spook does not have, and none is switched.
        Half a change, with an error on top, leaves somebody guessing which
        half.
        """
        if (set_up := async_set_up_rules(hass, connection, msg)) is None:
            return

        _, manager = set_up
        switches: dict[str, bool] = msg["rules"]
        if unknown := sorted(set(switches) - set(manager.rules)):
            connection.send_error(
                msg["id"],
                ERR_UNKNOWN_RULE,
                f"Spook has no rule {', '.join(unknown)}.",
            )
            return

        async_get_settings(hass).async_set_rules_enabled(switches)
        connection.send_result(
            msg["id"],
            {"rules": async_describe_rules(hass, manager, switches)},
        )
