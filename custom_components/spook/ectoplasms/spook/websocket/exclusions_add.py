"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from ....base.settings import EXCLUSION_KINDS, async_get_settings
from ....base.websocket import AbstractSpookWebSocketCommand
from ..exclusions import async_describe_exclusions
from ..rules import async_set_up_rules

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Put one thing on Spook's own exclusion list."""

    command = "spook/exclusions/add"
    admin_only = True

    # By kind, and the ID Home Assistant knows it by: an entity ID, a device
    # ID, an area ID, a dashboard's URL path, a config entry ID. For a kind
    # one rule is about, the ID that rule files its issue under. See
    # `ExclusionKind`. Not under `id`, which is the message's own.
    schema = {
        vol.Required("kind"): vol.In(EXCLUSION_KINDS),
        vol.Required("thing_id"): vol.All(str, vol.Length(min=1)),
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Put it on the list, and answer with what is excluded now.

        An ID that nothing has is allowed: an entity can be there only some
        of the time, and the list keeps it out whenever it is. One that is on
        the list already is left as it is.
        """
        if async_set_up_rules(hass, connection, msg) is None:
            return

        async_get_settings(hass).async_add_exclusion(msg["kind"], msg["thing_id"])
        connection.send_result(msg["id"], async_describe_exclusions(hass))
