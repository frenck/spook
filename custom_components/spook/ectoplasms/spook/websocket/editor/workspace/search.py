"""Find literal text in managed documents using one read per editor file."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import voluptuous as vol

from ......writing.editor_snapshot import async_snapshot
from ....editor.capabilities import SEARCH
from ....editor.session import EditorCommand

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

_MAX_FILES: Final = 100
_MAX_BYTES: Final = 2 * 1024 * 1024


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(EditorCommand):
    """Search for a negotiated administrator session."""

    command = SEARCH
    admin_only = True
    schema = {
        vol.Required("query"): vol.All(str, str.strip, vol.Length(min=1, max=200)),
        vol.Optional("include_scenes", default=False): bool,
    }

    @override
    async def async_answer(self, hass: HomeAssistant, msg: dict[str, Any]) -> Any:
        """Return the documents that match, up to what one answer can hold."""
        return await async_snapshot(
            hass,
            max_files=_MAX_FILES,
            max_bytes=_MAX_BYTES,
            query=msg["query"],
            include_scenes=msg["include_scenes"],
        )
