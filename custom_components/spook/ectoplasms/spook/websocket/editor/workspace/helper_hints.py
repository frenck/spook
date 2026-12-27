"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from ......writing.helper_hints import KINDS, async_helper_hints
from ......writing.template_checking import MAX_TEXT_LENGTH
from ....editor.capabilities import HELPER_HINTS
from ....editor.session import EditorCommand
from ...template_check import places_in_utf16

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(EditorCommand):
    """Say which templates of a draft are a helper of Spook, written by hand."""

    command = HELPER_HINTS
    admin_only = True
    schema = {
        vol.Required("text"): vol.All(str, vol.Length(max=MAX_TEXT_LENGTH)),
        vol.Required("kind"): vol.In(KINDS),
    }

    @override
    async def async_answer(self, hass: HomeAssistant, msg: dict[str, Any]) -> Any:
        """Answer with each template, the helper it is and what that reads."""
        text = msg["text"]
        hints = await async_helper_hints(hass, text, msg["kind"])
        # The editor counts in UTF-16, see `template_check.py`.
        at = places_in_utf16(
            text, {side for hint in hints for side in (hint.start, hint.end)}
        )
        return {
            "hints": [
                {
                    "from": at[hint.start],
                    "to": at[hint.end],
                    "helper": hint.helper,
                    "sources": list(hint.sources),
                }
                for hint in hints
            ]
        }
