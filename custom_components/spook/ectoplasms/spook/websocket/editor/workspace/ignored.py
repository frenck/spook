"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import voluptuous as vol

from ......base.websocket import AbstractSpookWebSocketCommand
from ....editor.capabilities import IGNORED
from ....editor.ignored import KINDS, async_ignored
from ....editor.session import editor_request
from ....rules import async_set_up_rules

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant

# More than any home has, and few enough to answer without holding up the rest.
_MOST_ITEMS: Final = 10_000


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Tell what is ignored of what the editor has open."""

    command = IGNORED
    admin_only = True
    schema = {
        vol.Required("items"): vol.All(
            [
                {
                    vol.Required("kind"): vol.In(KINDS),
                    vol.Required("key"): vol.All(str, vol.Length(min=1)),
                }
            ],
            vol.Length(max=_MOST_ITEMS),
        ),
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Answer with what the panel shows right now.

        Whoever wants to stay up to date follows Home Assistant's own event
        about its issues: an ignore, a snooze that ends, a rule switched off
        and an item left out all change them.
        """
        with editor_request(hass, connection, msg["id"]) as check:
            check()
            if (rules := async_set_up_rules(hass, connection, msg)) is None:
                return
            _entry, manager = rules
            connection.send_result(
                msg["id"], async_ignored(hass, manager.rules, msg["items"])
            )
