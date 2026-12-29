"""Hand a template from Home Assistant to the same user's editor."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import voluptuous as vol

from ......base.websocket import AbstractSpookWebSocketCommand
from ....editor.access import ERR_VSCODE_NOWHERE, nowhere, refuse
from ....editor.capabilities import HANDOFF_TEMPLATE
from ....editor.handoff import issue_template
from ....editor.web_handoff import ticket_answer

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant

# Far more than any template written by hand, and what the Format button of
# the same editor takes. A ticket nobody uses keeps the text in memory.
_MAX_LENGTH: Final = 100_000


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Issue a ticket for the text of the template tool.

    A command of its own: unlike a saved document it has no key, and there is
    nothing in Home Assistant to look up.
    """

    command = HANDOFF_TEMPLATE
    admin_only = True
    schema = {
        vol.Required("template"): vol.All(str, vol.Length(max=_MAX_LENGTH)),
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Return only an opaque ticket, never the text."""
        # A page cannot know where VS Code connects from, only that it never
        # does: a ticket no VS Code can redeem.
        if nowhere(hass):
            refuse(connection, msg["id"], ERR_VSCODE_NOWHERE)
            return

        token = issue_template(hass, connection.user.id, msg["template"])
        connection.send_result(
            msg["id"], ticket_answer(hass, connection.user.id, token)
        )
