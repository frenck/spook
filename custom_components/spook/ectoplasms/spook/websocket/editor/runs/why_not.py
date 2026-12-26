"""Tell the editor why an automation did not run, from the records."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import voluptuous as vol

from homeassistant.components.automation import DOMAIN as AUTOMATION_DOMAIN
from homeassistant.helpers import config_validation as cv

from ......runs.editor_why import (
    DEFAULT_HOURS,
    async_editor_why_not,
    moment_argument,
)
from ....editor.capabilities import WHY_NOT
from ....editor.session import EditorCommand

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

# Ten years. The recorder says where its records start.
_MOST_HOURS: Final = 87_600


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(EditorCommand):
    """Report what stopped one automation, in the last hours or around a moment."""

    command = WHY_NOT
    admin_only = True
    schema = {
        vol.Required("entity_id"): cv.entity_domain(AUTOMATION_DOMAIN),
        vol.Exclusive("hours", "window"): vol.All(
            int, vol.Range(min=1, max=_MOST_HOURS)
        ),
        vol.Exclusive("at", "window"): moment_argument,
    }

    @override
    async def async_answer(self, hass: HomeAssistant, msg: dict[str, Any]) -> Any:
        """Read the records."""
        return await async_editor_why_not(
            hass,
            msg["entity_id"],
            hours=msg.get("hours", DEFAULT_HOURS),
            at=msg.get("at"),
        )
