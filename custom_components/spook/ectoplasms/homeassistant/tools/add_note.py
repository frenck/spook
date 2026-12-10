"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....house.note_tools import (
    KIND_DESCRIPTION,
    NOTE_THING_KINDS,
    REFERENCE_DESCRIPTION,
    REGISTERED_ENTITY_KINDS,
    async_find_note_target,
    async_known_as,
    async_note_row,
    async_user_names,
)
from ....house.notes import MAX_NOTE_LENGTH, async_get_notes
from ....house.things import ThingNotFoundError
from ....llm_tools.base import AbstractSpookTool, ToolGroup, error

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext

    from ....house.note_tools import NoteTarget
    from ....house.notes import Note, Notes


def _target(hass: HomeAssistant, args: dict[str, Any]) -> NoteTarget | ToolResult:
    """Return what the note goes on, or why that cannot be found."""
    try:
        return async_find_note_target(hass, args["reference"], args.get("kind"))
    except ThingNotFoundError as err:
        return error(str(err))


def _is_confirmed_match(note: Note, target: NoteTarget) -> bool:
    """Return whether a person confirmed a possible match for a note.

    A note kept by entity ID, put on the entity registered under that ID
    now. Spook never moves one there itself: only a person can tell the
    same entity given a unique ID from another one that took the ID.
    """
    return (
        note.kind == "entity_id"
        and target.kind in REGISTERED_ENTITY_KINDS
        and target.known_as == note.target
    )


def _same_words(
    notes: Notes, note: Note, kind: str, target: str, text: str
) -> Note | None:
    """Return another note on the thing that says this already."""
    return next(
        (
            other
            for other in notes.async_on(kind, target)
            if other.note_id != note.note_id and other.text == text
        ),
        None,
    )


def _change(
    hass: HomeAssistant, notes: Notes, args: dict[str, Any], user_id: str
) -> Note | ToolResult:
    """Write a note over, and return it, or why it was left alone.

    A note stays on the thing it was written on. One that belongs on
    something else is a new note, and the old one deleted. Except a possible
    match a person confirmed.
    """
    if (note := notes.async_get(args["note_id"])) is None:
        return error(f"There is no note {args['note_id']!r}. spook__notes lists them.")

    kind, target_id = note.kind, note.target
    if args.get("reference"):
        if isinstance(target := _target(hass, args), ToolResult):
            return target
        if (target.kind, target.target) != (note.kind, note.target):
            if not _is_confirmed_match(note, target):
                return error(
                    "A note stays on the thing it was written on. To put it "
                    "on another one, add it there with spook__add_note and "
                    "remove this one with spook__delete_note."
                )
            kind, target_id = target.kind, target.target

    if (other := _same_words(notes, note, kind, target_id, args["text"])) is not None:
        return error(
            f"The note {other.note_id!r} on the same thing says that already. "
            "Delete one of the two with spook__delete_note instead."
        )

    if (kind, target_id) != (note.kind, note.target):
        notes.async_move(note.note_id, kind, target_id)

    changed = notes.async_change(
        note.note_id, args["text"], async_known_as(hass, note), user_id
    )
    if changed is None:
        return error(f"The note {note.note_id!r} was removed just now.")
    return changed


def _checked(args: dict[str, Any]) -> dict[str, Any] | ToolResult:
    """Return the arguments with the text and note ID trimmed, or why not.

    A note ID that is there but empty is a mistake, not a new note.
    """
    if not (text := args["text"].strip()):
        return error("Say what the note says.")
    args = {**args, "text": text}

    if "note_id" in args:
        if not (note_id := args["note_id"].strip()):
            return error(
                "note_id is empty. Leave it out to add a new note, or give "
                "the ID of the note to write over."
            )
        args["note_id"] = note_id

    return args


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Write a note down on one thing, or write one over."""

    domain = DOMAIN
    name = "spook__add_note"
    group = ToolGroup.ORGANIZING
    icon = "mdi:note-text-outline"
    title = "Add a note"
    description = (
        "Write down why something in the house is the way it is, on that "
        "thing: an entity, automation, script, scene, helper, device, area, "
        "floor, label or dashboard. Use it when someone wants to remember, "
        "document or explain why something is set up the way it is, or "
        "leave a comment on it. Like why a lamp is not in its room, or "
        "why an automation waits ten minutes. The note stays through a "
        "rename, and stays when the thing is removed. Only when the person "
        "asks for it, or agrees: this is not a log of changes. Never write a "
        "password, token or other secret in a note. With note_id, it writes "
        "that note over instead of adding one."
    )
    # Writing a note over loses what it said before.
    annotations = ToolAnnotations(
        read_only=False, destructive=True, idempotent=False, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "reference",
                description=(
                    f"{REFERENCE_DESCRIPTION} Needed for a new note. Not "
                    "needed with note_id."
                ),
            ): str,
            probatio.Optional("kind", description=KIND_DESCRIPTION): probatio.In(
                NOTE_THING_KINDS
            ),
            probatio.Required(
                "text",
                description=(
                    "What the note says: why, in a sentence or a few, at most "
                    f"{MAX_NOTE_LENGTH} characters."
                ),
            ): probatio.All(str, probatio.Length(min=1, max=MAX_NOTE_LENGTH)),
            probatio.Optional(
                "note_id",
                description=(
                    "The ID of a note to write over, from spook__notes. Leave "
                    "out to add a new one."
                ),
            ): str,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Write the note down, or write the one asked for over."""
        # The base class refuses a change without a user already. Read here
        # again, because the note says who wrote it.
        user_id = llm_context.context.user_id if llm_context.context else None
        if user_id is None:
            return error(
                "Spook only makes changes for a signed-in administrator, "
                "and this request has no user."
            )

        if isinstance(args := _checked(args), ToolResult):
            return args

        text = args["text"]
        notes = await async_get_notes(hass)
        if "note_id" in args:
            if isinstance(note := _change(hass, notes, args, user_id), ToolResult):
                return note
            action = "changed"
        else:
            if not (args.get("reference") or "").strip():
                return error("Say which thing the note goes on.")
            if isinstance(target := _target(hass, args), ToolResult):
                return target

            # The same words on the same thing twice is a call made twice.
            already = next(
                (
                    note
                    for note in notes.async_on(target.kind, target.target)
                    if note.text == text
                ),
                None,
            )
            if already is not None:
                note, action = already, "already_there"

                # Home Assistant forgets a write that failed. Asked for
                # again, the note gets another go at reaching the disk.
                notes.async_save_soon()
            else:
                note = notes.async_add(
                    target.kind, target.target, text, target.known_as, user_id
                )
                action = "added"

        user_names = await async_user_names(hass)
        return ToolResult(
            data={"action": action, "note": async_note_row(hass, note, user_names)}
        )
