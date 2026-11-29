"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from ....exclusions import async_carriers, async_label_id
from ....websocket import AbstractSpookWebSocketCommand
from ..rules import async_set_up_rules

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """List what carries Spook's label, and so is kept out of its repairs."""

    command = "spook/exclusions/list"
    admin_only = True

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Answer with Spook's label, and what carries it itself.

        Only what carries the label itself: what is in a labelled area, or
        belongs to a labelled device, is excluded too, and not listed. The
        label is `None` while it does not exist, like after somebody removed
        it, and then nothing carries it.
        """
        if async_set_up_rules(hass, connection, msg) is None:
            return

        if (label_id := async_label_id(hass)) is None:
            connection.send_result(
                msg["id"],
                {"label_id": None, "entities": [], "devices": [], "areas": []},
            )
            return

        carriers = async_carriers(hass, label_id)
        connection.send_result(
            msg["id"],
            {
                "label_id": label_id,
                "entities": sorted(carriers.entity_ids),
                "devices": sorted(carriers.device_ids),
                "areas": sorted(carriers.area_ids),
            },
        )
