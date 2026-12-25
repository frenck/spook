"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from ......base.websocket import AbstractSpookWebSocketCommand
from ......writing.blueprint_writing import KINDS
from ....editor.blueprints import BlueprintError, async_fill_in
from ....editor.capabilities import FILL_IN_BLUEPRINT
from ....editor.session import editor_request

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Write out what an automation or script of a blueprint does, saving nothing."""

    command = FILL_IN_BLUEPRINT
    admin_only = True
    schema = {
        vol.Required("kind"): vol.In(KINDS),
        vol.Required("config"): dict,
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Answer with the whole of it, and what a save does not keep of that.

        Or with what is wrong with the blueprint or its inputs, which is an
        answer too.
        """
        with editor_request(hass, connection, msg["id"]) as check:
            check()
            try:
                config, not_kept = await async_fill_in(hass, msg["kind"], msg["config"])
            except BlueprintError as err:
                connection.send_result(msg["id"], {"problem": str(err)})
                return
            check()
            connection.send_result(msg["id"], {"config": config, "not_kept": not_kept})
