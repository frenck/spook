"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

from ....base.websocket import AbstractSpookWebSocketCommand
from ....issues.exclusions import async_label_id, async_make_the_label
from ..rules import async_set_up_rules

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant

# The error code of a label Spook has no name for: its strings did not load.
ERR_NO_LABEL_NAME: Final = "no_label_name"


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Make Spook's label again, for somebody who removed it and wants it back.

    Spook does not do that by itself. Removing it was somebody's choice, and
    asking for it back is one too.
    """

    command = "spook/exclusions/make_label"
    admin_only = True

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Answer with the ID of Spook's label, made again if it was gone.

        A label that is there is left as it is. A gone one is made the way
        Spook makes it at setup: in the language of the house, or a label by
        that name is taken as Spook's.

        Home Assistant makes a label's ID from its name, so made again under
        the same name, it gets the old ID back if no other label took it. In
        another language it gets a new one, and Spook goes by that from now
        on. Either way, the old label went off everything that carried it
        when it was removed. Nothing carries the new one, so nothing is
        excluded until somebody puts it on something. Unless the label was
        adopted: that one carries what it carried.
        """
        if async_set_up_rules(hass, connection, msg) is None:
            return

        if (label_id := async_label_id(hass)) is not None:
            connection.send_result(msg["id"], {"label_id": label_id})
            return

        if (label_id := await async_make_the_label(hass, again=True)) is None:
            connection.send_error(
                msg["id"],
                ERR_NO_LABEL_NAME,
                "Spook found no name for its label, so it made none.",
            )
            return

        connection.send_result(msg["id"], {"label_id": label_id})
