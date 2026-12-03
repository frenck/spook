"""Spook - Your homie. Notes on why things are the way they are.

Written down by a person, or by an assistant on their behalf, and only
then. This is not a record of what changed: Home Assistant keeps none of
who changed what, and Spook does not make one up.

A note is on one thing, kept under the ID that stays when the thing is
renamed: the entity registry ID of an entity, the ID an automation, script
or scene was made with, the ID of a device, area, floor or label, and the
URL path of a dashboard. When the thing goes, the note stays. Somebody wrote
it for a reason, and deciding it is no longer needed is theirs to do.

An area, floor, label or dashboard made again with the same ID gets the
notes of the one before. That is on purpose: the same ID is, for everything
that points at it, the same thing again.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import asdict, dataclass, replace
from typing import TYPE_CHECKING, Final, Literal, TypedDict

from homeassistant.core import callback, valid_entity_id
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util
from homeassistant.util.hass_dict import HassKey
from homeassistant.util.ulid import ulid_now

from .const import DOMAIN, LOGGER

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

STORAGE_KEY = f"{DOMAIN}.notes"
STORAGE_VERSION = 1
# A field added later, that an older Spook can read past, goes up here. A
# change an older Spook would misread goes up the major version.
STORAGE_MINOR_VERSION = 1

# Notes are written one at a time, by somebody in a conversation. A few
# seconds cost nothing, and Home Assistant writes what is pending on its
# way down anyway.
_SAVE_DELAY = 5

# Long enough to say why, short enough to stay a note. A manual goes in a
# document, not in every answer about the thing it is on.
MAX_NOTE_LENGTH: Final = 2000

type NoteKind = Literal[
    "entity",
    "entity_id",
    "automation",
    "script",
    "scene",
    "device",
    "area",
    "floor",
    "label",
    "dashboard",
]

# `entity_id` is an entity without a registry entry, from YAML without a
# unique ID. Its entity ID is all there is to keep a note under, so a
# rename leaves the note behind on the old one.
NOTE_KINDS: Final[frozenset[NoteKind]] = frozenset(
    {
        "entity",
        "entity_id",
        "automation",
        "script",
        "scene",
        "device",
        "area",
        "floor",
        "label",
        "dashboard",
    }
)

DATA_NOTES: HassKey[Notes] = HassKey("spook_notes")


class _StoredNote(TypedDict):
    """A note the way it goes on disk."""

    note_id: str
    kind: NoteKind
    target: str
    text: str
    was: str
    written_by: str | None
    written_at: str
    changed_by: str | None
    changed_at: str | None
    seen_at: str | None


class _Stored(TypedDict, total=False):
    """Everything on disk.

    `notes` holds what could not be read as a note too, as it was, for a
    Spook that can. `duplicates` holds a second note under an ID already
    taken, which is never read as a note again: deleting the first would
    otherwise bring the second back on the next start.
    """

    notes: list[object]
    duplicates: list[object]


@dataclass(frozen=True, slots=True)
class Note:  # pylint: disable=too-many-instance-attributes
    """One note, on one thing.

    `was` is what the thing was called when the note was last written, the
    only name left for it once it is gone. `seen_at` is, for a note kept by
    entity ID, the last moment Spook saw that entity have a state.
    """

    note_id: str
    kind: NoteKind
    target: str
    text: str
    was: str
    written_by: str | None
    written_at: str
    changed_by: str | None = None
    changed_at: str | None = None
    seen_at: str | None = None


def _read_stored_note(stored: object) -> Note | None:
    """Return a note read back from disk, or None if it makes no sense."""
    if not isinstance(stored, Mapping):
        return None

    note_id = stored.get("note_id")
    kind = stored.get("kind")
    target = stored.get("target")
    text = stored.get("text")
    written_at = stored.get("written_at")
    if not (
        isinstance(note_id, str)
        and note_id
        # Not hashable, a list or a mapping would fail the membership test.
        and isinstance(kind, str)
        and kind in NOTE_KINDS
        and isinstance(target, str)
        and target
        and (kind != "entity_id" or valid_entity_id(target))
        and isinstance(text, str)
        and text
        and isinstance(written_at, str)
    ):
        return None

    def _text_or_none(key: str) -> str | None:
        value = stored.get(key)
        return value if isinstance(value, str) else None

    return Note(
        note_id=note_id,
        kind=kind,
        target=target,
        text=text,
        was=_text_or_none("was") or target,
        written_by=_text_or_none("written_by"),
        written_at=written_at,
        changed_by=_text_or_none("changed_by"),
        changed_at=_text_or_none("changed_at"),
        seen_at=_text_or_none("seen_at"),
    )


def _read_stored(
    stored: object,
) -> tuple[dict[str, Note], list[object], list[object]]:
    """Return the notes read back from disk, what could not be read, and duplicates.

    The file can be edited by hand, come back from an old backup, or be
    written by a newer Spook. What cannot be read is still somebody's note,
    so it is kept as it is and written back with the rest, never dropped.
    A file that is not a list of notes at all is kept the same way, whole.
    """
    if stored is None:
        return {}, [], []

    listed = stored.get("notes") if isinstance(stored, Mapping) else None
    if not isinstance(listed, list):
        LOGGER.warning(
            "Spook could not read its notes, and keeps the file as it is "
            "next to the notes written from now on"
        )
        return {}, [stored], []

    kept_apart = stored.get("duplicates")
    duplicates: list[object] = list(kept_apart) if isinstance(kept_apart, list) else []

    notes: dict[str, Note] = {}
    unreadable: list[object] = []
    for each in listed:
        if (note := _read_stored_note(each)) is None:
            unreadable.append(each)
        elif note.note_id in notes:
            duplicates.append(each)
        else:
            notes[note.note_id] = note

    if unreadable or duplicates:
        LOGGER.warning(
            "Spook could not read %s of its notes, and keeps them as they are",
            len(unreadable) + len(duplicates),
        )

    return notes, unreadable, duplicates


class Notes:
    """The notes, by their ID."""

    def __init__(self, store: Store[_Stored], stored: object) -> None:
        """Hold what was loaded."""
        self._store = store
        self._notes, self._unreadable, self._duplicates = _read_stored(stored)
        self._kept_by_entity_id: set[str] = set()
        self._async_index()

    @callback
    def _async_index(self) -> None:
        """Know which entity IDs notes are kept by.

        Asked on every state change in the house, so it has to be a lookup,
        not a walk over every note.
        """
        self._kept_by_entity_id = {
            note.target for note in self._notes.values() if note.kind == "entity_id"
        }

    @callback
    def async_is_kept_by(self, entity_id: str) -> bool:
        """Return whether a note is kept by this entity ID."""
        return entity_id in self._kept_by_entity_id

    @callback
    def async_all(self) -> list[Note]:
        """Return every note, the last written or changed first."""
        return sorted(
            self._notes.values(),
            key=lambda note: note.changed_at or note.written_at,
            reverse=True,
        )

    @callback
    def async_on(self, kind: NoteKind, target: str) -> list[Note]:
        """Return the notes on one thing, the last written or changed first."""
        return [
            note
            for note in self.async_all()
            if note.kind == kind and note.target == target
        ]

    @callback
    def async_get(self, note_id: str) -> Note | None:
        """Return one note by its ID."""
        return self._notes.get(note_id)

    @callback
    def async_add(
        self,
        kind: NoteKind,
        target: str,
        text: str,
        was: str,
        user_id: str,
    ) -> Note:
        """Write a note down on a thing, and return it."""
        note = Note(
            note_id=ulid_now(),
            kind=kind,
            target=target,
            text=text,
            was=was,
            written_by=user_id,
            written_at=dt_util.utcnow().isoformat(),
        )
        self._notes[note.note_id] = note
        self._async_index()
        self.async_save_soon()
        return note

    @callback
    def async_change(
        self, note_id: str, text: str, was: str, user_id: str
    ) -> Note | None:
        """Write a note over, on the same thing, and return it.

        None when there is no such note. Who wrote it first stays: the one
        who changed it is kept next to that.
        """
        if (note := self._notes.get(note_id)) is None:
            return None

        changed = self._notes[note_id] = replace(
            note,
            text=text,
            was=was,
            changed_by=user_id,
            changed_at=dt_util.utcnow().isoformat(),
        )
        self.async_save_soon()
        return changed

    @callback
    def async_move(self, note_id: str, kind: NoteKind, target: str) -> None:
        """Keep a note under another key, for the same thing.

        For a thing that got a key that stays, like an entity from YAML that
        got a unique ID. Nobody wrote anything, so who wrote it stays.
        """
        if (note := self._notes.get(note_id)) is None:
            return

        self._notes[note_id] = replace(note, kind=kind, target=target)
        self._async_index()
        self.async_save_soon()

    @callback
    def async_seen(self, note_id: str, when: str) -> None:
        """Remember when the entity of a note kept by entity ID had a state.

        Not written down right away: it changes with every state. It goes
        along with the next write, and Spook asks for one on its way down.
        """
        if (note := self._notes.get(note_id)) is not None:
            self._notes[note_id] = replace(note, seen_at=when)

    @callback
    def async_delete(self, note_id: str) -> Note | None:
        """Take a note away, and return what it said. None when there was none."""
        if (note := self._notes.pop(note_id, None)) is None:
            return None

        self._async_index()
        self.async_save_soon()
        return note

    @callback
    def async_save_soon(self) -> None:
        """Write it all down, soon.

        Home Assistant logs a write that fails and forgets it. Every write
        is all of it, so the next one asked for puts it right.
        """
        self._store.async_delay_save(self._data_to_save, _SAVE_DELAY)

    @callback
    def _data_to_save(self) -> _Stored:
        """Return what goes on disk."""
        stored: _Stored = {
            "notes": [
                *(_StoredNote(**asdict(note)) for note in self._notes.values()),
                *self._unreadable,
            ]
        }
        if self._duplicates:
            stored["duplicates"] = self._duplicates
        return stored


async def async_get_notes(hass: HomeAssistant) -> Notes:
    """Return the notes, read from disk the first time they are asked for.

    Kept from then on, reloads of Spook included: a reload inside
    the save delay that read the disk again would start from before the
    latest note, and two copies writing their own idea of it would lose one.
    """
    if (notes := hass.data.get(DATA_NOTES)) is not None:
        return notes

    store: Store[_Stored] = Store(
        hass, STORAGE_VERSION, STORAGE_KEY, minor_version=STORAGE_MINOR_VERSION
    )
    stored = await store.async_load()

    # Two tools asking at once both read the file. The first one back keeps
    # its copy, so there is only ever one that writes.
    if (notes := hass.data.get(DATA_NOTES)) is not None:
        return notes

    notes = hass.data[DATA_NOTES] = Notes(store, stored)
    return notes
