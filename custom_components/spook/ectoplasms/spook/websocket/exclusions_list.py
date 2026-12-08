"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from ....base.websocket import AbstractSpookWebSocketCommand
from ..exclusions import async_describe_exclusions
from ..rules import async_set_up_rules

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """List what is kept out of Spook's repairs: by its label, and by its list."""

    command = "spook/exclusions/list"
    admin_only = True

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Answer with Spook's label and what carries it, and Spook's own list.

        Only what is excluded itself: what is in an excluded area, or belongs
        to an excluded device, is excluded too, and not listed. The label is
        `None` while it does not exist, like after somebody removed it, and
        then nothing carries it. The list stays as it is either way.
        """
        if async_set_up_rules(hass, connection, msg) is None:
            return

        connection.send_result(msg["id"], async_describe_exclusions(hass))
