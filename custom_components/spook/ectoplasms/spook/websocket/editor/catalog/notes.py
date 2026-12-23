"""Show in the editor what somebody wrote down about a thing in the house."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import voluptuous as vol

from homeassistant.core import callback

from ......base.websocket import AbstractSpookWebSocketCommand
from ......house.note_tools import (
    async_user_names,
    note_target_of_thing,
    notes_on_target,
)
from ......house.notes import async_get_notes
from ......house.things import THING_KINDS, Thing
from ....editor.session import NOTES, editor_request

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant
    from homeassistant.util.json import JsonObjectType

    from ......house.note_tools import NoteTarget
    from ......house.notes import Note, Notes

# A hover asks about one thing. The room is for an editor that asks ahead.
_MAX_THINGS: Final = 20

# What a hover has room for. All of a note is for the tools to tell.
_MAX_NOTES: Final = 2
_MAX_TEXT: Final = 600


def _shortened(text: str) -> str:
    """Return the text of a note, cut where it is too long for a hover."""
    if len(text) <= _MAX_TEXT:
        return text
    return f"{text[:_MAX_TEXT].rstrip()}…"


def _shown_note(
    note: Note, target: NoteTarget, user_names: dict[str, str]
) -> JsonObjectType:
    """Return a note with who wrote it, None for a user that is gone.

    A note kept by the entity ID that this registered entity has now may be
    about another entity, which had that ID before. Only a person can tell.
    """
    return {
        "text": _shortened(note.text),
        "written_by": user_names.get(note.written_by or ""),
        "written_at": note.written_at,
        "changed_by": user_names.get(note.changed_by or ""),
        "changed_at": note.changed_at,
        "possible": note.kind != target.kind,
    }


@callback
def _notes_of_thing(
    hass: HomeAssistant, notes: Notes, thing: Thing, user_names: dict[str, str]
) -> JsonObjectType:
    """Return the newest notes on a thing, and how many there are."""
    target = note_target_of_thing(hass, thing)
    found = notes_on_target(notes, target)

    return {
        "kind": thing.kind,
        "id": thing.id,
        "total": len(found),
        "notes": [_shown_note(note, target, user_names) for note in found[:_MAX_NOTES]],
    }


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Read the notes on a few things for a negotiated administrator session."""

    command = NOTES
    admin_only = True
    schema = {
        vol.Required("things"): vol.All(
            [
                {
                    vol.Required("kind"): vol.In(THING_KINDS),
                    vol.Required("id"): vol.All(str, vol.Length(min=1, max=255)),
                }
            ],
            vol.Length(min=1, max=_MAX_THINGS),
        )
    }

    @override
    async def async_handle(
        self, hass: HomeAssistant, connection: ActiveConnection, msg: dict[str, Any]
    ) -> None:
        """Check access before reading the notes and before returning them."""
        with editor_request(hass, connection, msg["id"]) as check:
            check()
            notes = await async_get_notes(hass)
            user_names = await async_user_names(hass)
            check()
            connection.send_result(
                msg["id"],
                {
                    "things": [
                        _notes_of_thing(
                            hass, notes, Thing(thing["kind"], thing["id"]), user_names
                        )
                        for thing in msg["things"]
                    ]
                },
            )
