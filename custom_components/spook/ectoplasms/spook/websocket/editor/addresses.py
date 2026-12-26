"""Tell an editor which home this is, and where else it can be reached."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from homeassistant.helpers import instance_id

from ...editor.addresses import async_starts, own_addresses
from ...editor.capabilities import ADDRESSES
from ...editor.session import EditorCommand

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(EditorCommand):
    """Say who this home is to a negotiated administrator session."""

    command = ADDRESSES
    admin_only = True
    schema = {
        # The last start an editor saw of the home it thinks this is.
        vol.Optional("seen"): vol.All(str, vol.Match(r"^[0-9a-f]{32}\Z")),
    }

    @override
    async def async_answer(self, hass: HomeAssistant, msg: dict[str, Any]) -> Any:
        """Only answer about the one start that was asked for."""
        home = await instance_id.async_get(hass)
        starts = await async_starts(hass)

        result: dict[str, Any] = {
            "id": home,
            "start": starts.ids[-1],
            "addresses": own_addresses(hass),
        }
        if "seen" in msg and starts.readable:
            result["knows"] = msg["seen"] in starts.ids
        return result
