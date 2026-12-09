"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from homeassistant.helpers import config_validation as cv

from ....base.websocket import AbstractSpookWebSocketCommand
from ....writing.template_checking import (
    KINDS,
    MAX_TEXT_LENGTH,
    MODES,
    ROLES,
    Context,
    async_check_text,
)

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Check the templates in Home Assistant's code editor, while they are typed.

    For every user, like Home Assistant's own `render_template`, which the
    same editor renders a template with: it says no more about the house
    than rendering one does.
    """

    command = "spook/template/check"
    admin_only = False
    schema = {
        vol.Required("text"): vol.All(str, vol.Length(max=MAX_TEXT_LENGTH)),
        vol.Required("mode"): vol.In(MODES),
        vol.Optional("context", default={}): {
            vol.Optional("kind"): vol.In(KINDS),
            vol.Optional("role"): vol.In(list(ROLES)),
            vol.Optional("variables", default=[]): [cv.string],
        },
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Answer with `findings`: what the template repairs would say, and where.

        Each has `from` and `to`, in characters of the text, `severity`,
        `kind`, and `key` and `placeholders` for the string under
        `component.spook.config_panel.code_editor.check` that says it.
        """
        context = msg["context"]
        found = await async_check_text(
            hass,
            msg["text"],
            msg["mode"],
            Context(
                kind=context.get("kind"),
                role=context.get("role"),
                variables=frozenset(context["variables"]),
            ),
        )
        connection.send_result(
            msg["id"], {"findings": [placed.as_dict() for placed in found]}
        )
