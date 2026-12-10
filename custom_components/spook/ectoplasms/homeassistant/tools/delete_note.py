"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....house.note_tools import async_note_row, async_user_names
from ....house.notes import async_get_notes
from ....llm_tools.base import AbstractSpookTool, ToolGroup, error

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Remove one note."""

    domain = DOMAIN
    name = "spook__delete_note"
    group = ToolGroup.ORGANIZING
    icon = "mdi:note-text-outline"
    title = "Delete a note"
    description = (
        "Remove one note, by its ID from spook__notes. Use it when someone "
        "wants to delete or clear a note that is outdated or no longer "
        "true. Somebody wrote it "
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
        notes = await async_get_notes(hass)
        user_names = await async_user_names(hass)

        # Nothing awaited from here: the answer is the note that went, as it
        # was the moment it went.
        if (note := notes.async_delete(args["note_id"])) is None:
            return error(
                f"There is no note {args['note_id']!r}. spook__notes lists them."
            )

        row = async_note_row(hass, note, user_names)
        return ToolResult(data={"action": "deleted", "note": row})
