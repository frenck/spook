"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....llm_tools import AbstractSpookTool, error
from ....note_following import async_get_followed_notes
from ....note_tools import async_note_row, async_user_names

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Remove one note."""

    domain = DOMAIN
    name = "spook__delete_note"
    title = "Delete a note"
    description = (
        "Remove one note, by its ID from spook__notes. Somebody wrote it "
        "down for a reason, also when what it is on is gone: only when the "
        "person asks for it, or agrees. Returns what the note said."
    )
    # A removed note does not come back.
    annotations = ToolAnnotations(
        read_only=False, destructive=True, idempotent=False, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "note_id", description="The ID of the note, from spook__notes."
            ): probatio.All(str, probatio.Length(min=1)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Remove the note, and say what it said."""
        notes = await async_get_followed_notes(hass)
        if (note := notes.async_get(args["note_id"])) is None:
            return error(
                f"There is no note {args['note_id']!r}. spook__notes lists them."
            )

        # The row before it goes: what it was on is looked up by the note.
        row = async_note_row(hass, note, await async_user_names(hass))
        if notes.async_delete(note.note_id) is None:
            return error(f"The note {note.note_id!r} was removed just now.")

        return ToolResult(data={"action": "deleted", "note": row})
