"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from homeassistant.components.websocket_api import ERR_INVALID_FORMAT, ERR_NOT_FOUND

from ....websocket import AbstractSpookWebSocketCommand
from ....xray import async_focus, async_get_xray

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Show one thing in X-ray, and everything it hangs together with.

    For administrators only, like the overview.
    """

    command = "spook/xray/focus"
    admin_only = True
    schema = {
        vol.Exclusive("device_id", "thing"): str,
        vol.Exclusive("entity_id", "thing"): str,
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Answer with one device or entity, and what it hangs together with.

        Takes a `device_id` or an `entity_id`, one of the two. Answers with
        the entity, if asked for one, and its device. Where it is: `area`
        and `floor`. Its `way_home`: the links up to the hub it all ends
        at, through a twin when the device itself hangs on nothing. What
        connects through it in `behind`, by room, its child devices in
        `parts`. Those, and its own twins, come once each in `others`.
        The device and each of those say since when they are not
        reachable in `unavailable_since`: `at` and whether it is `exact`,
        `at` null when nobody knows yet, null itself while reachable. And
        `pages`: where its device and its entities are in Home Assistant.

        It has no subscription of its own: ask again on a tick of
        `spook/xray/subscribe`.
        """
        if "device_id" not in msg and "entity_id" not in msg:
            connection.send_error(
                msg["id"], ERR_INVALID_FORMAT, "Ask for a device_id or an entity_id."
            )
            return

        model = await async_get_xray(hass).async_index()
        focus = async_focus(
            hass, model, device_id=msg.get("device_id"), entity_id=msg.get("entity_id")
        )
        if focus is None:
            what = "device" if "device_id" in msg else "entity"
            thing = msg.get("device_id") or msg.get("entity_id")
            connection.send_error(
                msg["id"], ERR_NOT_FOUND, f"There is no {what} {thing!r}."
            )
            return

        connection.send_result(msg["id"], focus)
