"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from homeassistant.components.websocket_api import ERR_NOT_FOUND
from homeassistant.helpers import area_registry as ar, floor_registry as fr

from ....base.settings import OUTSIDE_KINDS, async_get_settings
from ....base.websocket import AbstractSpookWebSocketCommand
from ....house.outside import async_places

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Mark a floor or an area as outside, or not.

    For administrators only: it is a setting for the whole house.
    """

    command = "spook/places/update"
    admin_only = True
    schema = {
        vol.Required("kind"): vol.In(OUTSIDE_KINDS),
        # Not `id`: that is the number of the message itself.
        vol.Required("place_id"): str,
        vol.Required("outside"): bool,
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Mark it, and answer with every floor and area as they are now.

        The answer is the one of `spook/places/list`. A floor or area that
        is not there is refused: there is nothing to mark, and an ID kept
        for it would mark the next one made with that name. Marking what
        already is so changes nothing.
        """
        kind, place_id = msg["kind"], msg["place_id"]
        known = (
            fr.async_get(hass).async_get_floor(place_id)
            if kind == "floor"
            else ar.async_get(hass).async_get_area(place_id)
        )
        if known is None:
            connection.send_error(
                msg["id"], ERR_NOT_FOUND, f"There is no {kind} {place_id}."
            )
            return

        async_get_settings(hass).async_set_outside(
            kind, place_id, outside=msg["outside"]
        )
        connection.send_result(msg["id"], async_places(hass))
