"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from ....base.websocket import AbstractSpookWebSocketCommand
from ....const import DOMAIN
from ....frontend.star_ask import async_get_star_ask

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Tell the panel what it needs to know to ask for a star, or not.

    For the user asking: when they first opened the panel, and whether they
    answered the ask already. The first call for a user is that first time.
    And since when Spook is installed, the same for everybody.

    Administrators only, like the panel that asks it.
    """

    command = "spook/star_ask/get"
    admin_only = True

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Answer with `first_seen`, `answered` and `installed`."""
        first_seen, answered = async_get_star_ask(hass).async_meet(connection.user.id)
        entries = hass.config_entries.async_entries(DOMAIN)

        connection.send_result(
            msg["id"],
            {
                "first_seen": first_seen.isoformat(),
                "answered": answered,
                "installed": entries[0].created_at.isoformat() if entries else None,
            },
        )
