"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from homeassistant.components.websocket_api import ERR_NOT_FOUND

from ....base.websocket import AbstractSpookWebSocketCommand
from ....xray.model import async_get_xray
from ....xray.problems import NotFoundError, async_problems

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Show what wants a look in X-ray: the whole home, a floor, or a room.

    For administrators only, like the overview.
    """

    command = "spook/xray/problems"
    admin_only = True
    schema = {
        vol.Exclusive("floor_id", "scope"): str,
        vol.Exclusive("area_id", "scope"): vol.Any(str, None),
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Answer with the devices that are a problem, and the open repairs.

        Without a `floor_id` or an `area_id`, the whole home: every room, no
        room yet, and the repairs that sit nowhere in the house. An
        `area_id` of null is no room yet. See `xray/problems.py` for what
        counts, and where a repair sits.

        Ask again on a tick of `spook/xray/subscribe` that says `problems`,
        `states` or `usages`, or names a room shown.
        """
        model = await async_get_xray(hass).async_index()
        try:
            answer = await async_problems(
                hass,
                model,
                floor_id=msg.get("floor_id"),
                area_id=msg.get("area_id"),
                whole="floor_id" not in msg and "area_id" not in msg,
            )
        except NotFoundError as error:
            connection.send_error(msg["id"], ERR_NOT_FOUND, str(error))
            return

        connection.send_result(msg["id"], answer)
