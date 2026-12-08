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
    """Take one thing off Spook's own exclusion list."""

    command = "spook/exclusions/remove"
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
        """Take it off the list, and answer with what is excluded now.

        Only off the list. Something that carries Spook's label stays
        excluded until the label comes off it too. One that is not on the
        list is no error: it is off, as asked.
        """
        if async_set_up_rules(hass, connection, msg) is None:
            return

        async_get_settings(hass).async_remove_exclusion(msg["kind"], msg["thing_id"])
        connection.send_result(msg["id"], async_describe_exclusions(hass))
