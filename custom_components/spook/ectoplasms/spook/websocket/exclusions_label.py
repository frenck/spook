"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from ....base.websocket import AbstractSpookWebSocketCommand
from ....issues.exclusions import async_label_id

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Tell which label is Spook's, for a card that leaves out what carries it.

    Open to everybody: a dashboard is for everybody in the house, and what
    carries a label is in every user's frontend already. Only which label is
    Spook's is not. Spook goes by the label's ID, not its name, because the
    name is the user's to change.
    """

    command = "spook/exclusions/label"
    admin_only = False

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Answer with the ID of Spook's label, or `None` while there is none.

        Known from the moment Spook is loaded: it makes its label while it
        sets up, before its repairs and before Home Assistant has started.
        """
        connection.send_result(msg["id"], {"label_id": async_label_id(hass)})
