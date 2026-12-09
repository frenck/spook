"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from ....base.websocket import AbstractSpookWebSocketCommand
from ....templates.formatting import format_template, parse_error

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant

# Far more than any template written by hand. Formatting takes about a
# second per 100,000 characters, so this keeps one call short.
_MAX_LENGTH = 100_000


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """One template in house style: what the Format button of the code editor asks.

    The same formatter as the spook__format_template tool, so a template
    formatted in the editor and one an AI agent wrote read the same. It
    never changes what the template renders. One Home Assistant cannot
    parse comes back as it was, with why.

    Not for administrators only: it reads and writes nothing, and only
    answers with the text it was handed.
    """

    command = "spook/template/format"
    admin_only = False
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
        """Format the template off the event loop, and answer with it."""
        connection.send_result(
            msg["id"], await hass.async_add_executor_job(_formatted, msg["template"])
        )


def _formatted(template: str) -> dict[str, Any]:
    """Return the template formatted, whether that changed it, or why not."""
    if (why := parse_error(template)) is not None:
        return {"formatted": template, "changed": False, "error": why}

    formatted = format_template(template)
    return {"formatted": formatted, "changed": formatted != template}
