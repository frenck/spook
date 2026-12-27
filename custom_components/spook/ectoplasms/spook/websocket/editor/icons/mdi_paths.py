"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from ......icons.composing import read_mdi_paths
from ....editor.capabilities import MDI_PATHS
from ....editor.session import EditorCommand

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(EditorCommand):
    """Return only the MDI paths needed for the visible editor."""

    command = MDI_PATHS
    admin_only = True
    schema = {
        vol.Required("names"): vol.All(
            [vol.All(str, vol.Match(r"^[a-z0-9-]{1,100}$"))],
            vol.Length(min=1, max=64),
        )
    }

    @override
    async def async_answer(self, hass: HomeAssistant, msg: dict[str, Any]) -> Any:
        """Read the installed frontend's icon chunks off the event loop."""
        return await hass.async_add_executor_job(read_mdi_paths, msg["names"])
