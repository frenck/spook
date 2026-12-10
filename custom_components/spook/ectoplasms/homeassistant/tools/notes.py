"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.helpers.llm import ToolResult

from ....house.note_tools import (
    KIND_DESCRIPTION,
    NOTE_THING_KINDS,
    REFERENCE_DESCRIPTION,
    async_find_note_target,
    async_note_row,
    async_user_names,
    note_is_of_kind,
    notes_on_target,
)
from ....house.notes import async_get_notes
from ....house.things import NothingFoundError, ThingNotFoundError
from ....llm_tools.base import (
    DEFAULT_LIMIT,
    MAX_LIMIT,
    READ_ONLY,
    AbstractSpookTool,
    ToolGroup,
    error,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

    from ....house.notes import Note, Notes


def _notes_on(notes: Notes, hass: HomeAssistant, args: dict[str, Any]) -> list[Note]:
    """Return the notes on the thing asked for, or all of them.

    A thing that is gone cannot be found, but its notes can: by what it was
    known as when they were written, or by the ID they are kept under, like
    the URL path of a dashboard. Only when nothing goes by the reference at
    all: more than one thing going by it is for the model to settle. Raises
    `ThingNotFoundError` when neither turns anything up.
    """
    kind = args.get("kind")
    reference = (args.get("reference") or "").strip()
    if not reference:
        return [
            note
            for note in notes.async_all()
            if kind is None or note_is_of_kind(hass, note, kind)
        ]

    try:
        target = async_find_note_target(hass, reference, kind)
    except NothingFoundError:
        as_an_id = reference.strip("/").lower()
        found = [
            note
            for note in notes.async_all()
            if (kind is None or note_is_of_kind(hass, note, kind))
            and (note.was == reference or note.target in (reference, as_an_id))
        ]
        if found:
            return found
        raise

    return notes_on_target(notes, target)


def _next(rows: list[JsonObjectType], after: int, total: int) -> str:
    """Return what to call now, for what this answer left out or found.

    More is had with the same question and an offset past this page.
    """
    steps = []
    if total > after:
        steps.append(
            f"spook__notes with the same reference and kind and an offset of "
            f"{after} for the rest of the {total} notes"
        )
    if any(row["orphaned"] for row in rows):
        steps.append(
            "spook__delete_note for a note on something that is gone, once "
            "the person agrees it is no longer needed"
        )
    if any("possibly_on" in row for row in rows):
        steps.append(
            "spook__add_note with the note_id, its text and the possible "
            "match as reference, once the person confirms it is the same "
            "entity"
        )
    steps.append("spook__add_note to write one down")
    return "; ".join(steps) + "."


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Read the notes on why things are the way they are."""

    domain = DOMAIN
    name = "spook__notes"
    group = ToolGroup.ORGANIZING
    icon = "mdi:note-text-outline"
    title = "Read notes"
    description = (
        "The notes people wrote down on why things in the house are the way "
        "they are, like why an automation waits ten minutes or why a lamp is "
        "not in its room. Use it when someone asks why something is set up "
        "the way it is, and before changing or removing something somebody "
        "set up on purpose. To write one, use spook__add_note. For one thing "
        "(an entity, automation, script, scene, helper, device, area, floor, "
        "label or dashboard), or all of them. Each note says who wrote it and "
        "when. A note on something that is gone is kept and marked orphaned, "
        "with what it was known as."
    )
    prompt_hint = (
        "Before changing something, check spook__notes for why it is the way it is."
    )
    annotations = READ_ONLY
    # Every note says who wrote it.
    about_people = True
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "reference",
                description=(
                    f"{REFERENCE_DESCRIPTION} Also what a thing that is gone "
                    "was known as. Leave out for every note."
                ),
            ): str,
            probatio.Optional("kind", description=KIND_DESCRIPTION): probatio.In(
                NOTE_THING_KINDS
            ),
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of notes to return, the last written or "
                    f"changed first (default: {DEFAULT_LIMIT}, max: {MAX_LIMIT})."
                ),
                default=DEFAULT_LIMIT,
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=1, max=MAX_LIMIT)),
            probatio.Optional(
                "offset",
                description="How many notes to skip, for the next page (default: 0).",
                default=0,
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=0)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """List the notes asked for."""
        notes = await async_get_notes(hass)
        try:
            found = _notes_on(notes, hass, args)
        except ThingNotFoundError as err:
            return error(str(err))

        offset: int = args["offset"]
        page = found[offset : offset + args["limit"]]
        user_names = await async_user_names(hass)
        rows = [async_note_row(hass, note, user_names) for note in page]

        return ToolResult(
            data={
                "total": len(found),
                "notes": rows,
                "next": _next(rows, offset + len(rows), len(found)),
            }
        )
