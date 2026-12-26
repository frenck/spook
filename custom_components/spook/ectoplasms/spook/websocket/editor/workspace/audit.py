"""Provide managed YAML documents for an explicit editor audit."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

from ......writing.editor_snapshot import async_snapshot
from ....editor.capabilities import AUDIT
from ....editor.session import EditorCommand

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

_MAX_FILES: Final = 500
_MAX_BYTES: Final = 4 * 1024 * 1024


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(EditorCommand):
    """Read managed configurations for a negotiated administrator session."""

    command = AUDIT
    admin_only = True
    schema = {}

    @override
    async def async_answer(self, hass: HomeAssistant, msg: dict[str, Any]) -> Any:
        """Read every managed document, up to what one answer can hold."""
        return await async_snapshot(hass, max_files=_MAX_FILES, max_bytes=_MAX_BYTES)
