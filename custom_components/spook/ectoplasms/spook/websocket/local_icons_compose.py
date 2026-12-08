"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from ....base.websocket import AbstractSpookWebSocketCommand
from ....icons.composing import (
    DRAWINGS_SCHEMA,
    RECIPE_SCHEMA,
    IconComposingError,
    async_compose,
    describe_composed,
    describe_refusal,
)

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Compose an icon from others, and show what came out. Writes nothing.

    For Compose on the Icons tab of the panel: an icon to start from and
    the steps, like off or a badge, in; the paths it makes out, never an
    SVG file. A recipe that makes no icon answers with why, not with an
    error: the panel shows it next to the steps, while you change them.

    `my:` and `mdi:` icons Spook draws from what it has itself. An icon of
    any other set comes along in `drawings`, the way the browser draws it.
    """

    command = "spook/local_icons/compose"
    admin_only = True
    schema = {
        vol.Required("recipe"): RECIPE_SCHEMA,
        vol.Optional("drawings"): DRAWINGS_SCHEMA,
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Compose it in the executor, and answer with what came out."""
        try:
            composed = await async_compose(hass, msg["recipe"], msg.get("drawings"))
        except IconComposingError as err:
            connection.send_result(msg["id"], {"refused": describe_refusal(err)})
            return

        connection.send_result(msg["id"], {"icon": describe_composed(composed)})
