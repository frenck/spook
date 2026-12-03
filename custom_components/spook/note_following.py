"""Spook - Your homie. Notes following an entity that got a key that stays.

An entity from YAML without a unique ID has nothing but its entity ID to
keep a note under. Given a unique ID later, or an automation given an `id:`,
it gets registered, and its notes move along to that registry ID or that
`id`, so a rename from then on keeps them.

Only with evidence that the registered entity is the one the note was
written on. Another entity can take a free entity ID, and a note moved to it
would explain something it never was. The evidence is time: the registry
entry was made soon after Spook last saw the entity from YAML have a state.
Without that, the note stays where it is, and shows the registered entity as
a possible match for a person to confirm.
"""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Final

from homeassistant.const import EVENT_HOMEASSISTANT_STOP, EVENT_STATE_CHANGED
from homeassistant.core import callback, split_entity_id
from homeassistant.helpers import entity_registry as er
from homeassistant.util import dt as dt_util

from .notes import async_get_notes

if TYPE_CHECKING:
    from homeassistant.core import (
        CALLBACK_TYPE,
        Event,
        EventStateChangedData,
        HomeAssistant,
    )

    from .notes import Note, NoteKind, Notes

# The ones made in an editor of their own, kept under the ID they were made
# with. That ID is what the editor saves them by, so the note stays through
# a rename of the entity and even through its registry entry being removed.
# By the platform their entities are registered under: a scene from the
# editor is one of Home Assistant's own, not of `scene`.
MADE_IN_AN_EDITOR: Final = {
    "automation": "automation",
    "script": "script",
    "scene": "homeassistant",
}

# How long after the entity from YAML was last seen its registered self may
# have been made. A reload takes it away a moment before it comes back
# registered, a restart a few minutes. Another entity taking the same entity
# ID that soon is far less likely than the same one coming back.
_SAME_ENTITY_WITHIN: Final = timedelta(minutes=10)


@callback
def entity_note_key(entry: er.RegistryEntry) -> tuple[NoteKind, str]:
    """Return what the notes on a registered entity are kept under."""
    domain = split_entity_id(entry.entity_id)[0]
    if MADE_IN_AN_EDITOR.get(domain) == entry.platform and entry.unique_id:
        return domain, entry.unique_id  # type: ignore[return-value]
    return "entity", entry.id


def _last_seen(note: Note) -> datetime | None:
    """Return the last moment the entity of a note was known to be there.

    It was there when the note was written or changed, too.
    """
    moments = [
        when
        for each in (note.seen_at, note.changed_at, note.written_at)
        if each is not None and (when := dt_util.parse_datetime(each)) is not None
    ]
    return max(moments, default=None)


@callback
def is_same_entity(note: Note, entry: er.RegistryEntry) -> bool:
    """Return whether a registered entity is, by the evidence, the one of a note."""
    if (seen := _last_seen(note)) is None:
        return False
    return entry.created_at <= seen + _SAME_ENTITY_WITHIN


@callback
def _async_adopt_by(notes: Notes, entity_id: str, entry: er.RegistryEntry) -> None:
    """Move the notes kept by this entity ID to this entry, if it is the same."""
    for note in notes.async_all():
        if note.kind != "entity_id" or note.target != entity_id:
            continue
        if not is_same_entity(note, entry):
            continue

        kind, target = entity_note_key(entry)
        notes.async_move(note.note_id, kind, target)


@callback
def async_adopt(hass: HomeAssistant, notes: Notes) -> None:
    """Move every note kept by entity ID whose entity is registered now."""
    entity_registry = er.async_get(hass)
    for entity_id in {
        note.target for note in notes.async_all() if note.kind == "entity_id"
    }:
        if (entry := entity_registry.async_get(entity_id)) is not None:
            _async_adopt_by(notes, entity_id, entry)


@callback
def _async_mark_seen(hass: HomeAssistant, notes: Notes, when: datetime) -> None:
    """Remember that the entities of notes kept by entity ID are there now.

    Only one without a registry entry: a registered entity under the same
    ID is a state of that one, which says nothing about the one from YAML.
    """
    entity_registry = er.async_get(hass)
    for note in notes.async_all():
        if (
            note.kind == "entity_id"
            and hass.states.get(note.target) is not None
            and entity_registry.async_get(note.target) is None
        ):
            notes.async_seen(note.note_id, when.isoformat())


async def async_get_followed_notes(hass: HomeAssistant) -> Notes:
    """Return the notes, the ones kept by entity ID moved where they belong."""
    notes = await async_get_notes(hass)
    async_adopt(hass, notes)
    return notes


class _NoteFollower:
    """Follows the entities of notes kept by entity ID, while Spook runs."""

    def __init__(self, hass: HomeAssistant, notes: Notes) -> None:
        """Follow for these notes."""
        self._hass = hass
        self._notes = notes

    @callback
    def async_kept_by(self, entity_id: str) -> bool:
        """Return whether a note is kept by this entity ID.

        Asked for every state change. There are few notes, and fewer kept
        by entity ID.
        """
        return any(
            note.kind == "entity_id" and note.target == entity_id
            for note in self._notes.async_all()
        )

    @callback
    def async_is_kept_state(self, event_data: EventStateChangedData) -> bool:
        """Return whether a state change is one of an entity a note is kept by."""
        return self.async_kept_by(event_data["entity_id"])

    @callback
    def async_state_changed(self, event: Event[EventStateChangedData]) -> None:
        """Remember when the entity from YAML was last there.

        Its state going away counts too: that is the last moment it was. A
        registered entity under the same ID is another story, see
        `_async_mark_seen`.
        """
        entity_id = event.data["entity_id"]
        if er.async_get(self._hass).async_get(entity_id) is not None:
            return

        for note in self._notes.async_all():
            if note.kind == "entity_id" and note.target == entity_id:
                self._notes.async_seen(note.note_id, event.time_fired.isoformat())

    @callback
    def async_registry_updated(
        self, event: Event[er.EventEntityRegistryUpdatedData]
    ) -> None:
        """Move notes along to an entity that got registered, or renamed."""
        data = event.data
        if data["action"] == "create":
            entity_id = data["entity_id"]
        elif data["action"] == "update" and "old_entity_id" in data:
            entity_id = data["old_entity_id"]
        else:
            return

        if not self.async_kept_by(entity_id):
            return

        entry = er.async_get(self._hass).async_get(data["entity_id"])
        if entry is not None:
            _async_adopt_by(self._notes, entity_id, entry)

    @callback
    def async_stopping(self, _: Event) -> None:
        """Write down when the entities were last there, for the next start."""
        _async_mark_seen(self._hass, self._notes, dt_util.utcnow())
        self._notes.async_save_soon()


async def async_setup_note_following(hass: HomeAssistant) -> CALLBACK_TYPE:
    """Follow the entities of notes kept by entity ID, while Spook runs.

    Seen: their states, so there is evidence for when one comes back
    registered. And the registry: a new entry, and a rename, so a note moves
    along before anybody reads it, including when the entity is renamed
    right after it got registered.
    """
    notes = await async_get_followed_notes(hass)
    _async_mark_seen(hass, notes, dt_util.utcnow())

    follower = _NoteFollower(hass, notes)
    unsubscribes = [
        hass.bus.async_listen(
            EVENT_STATE_CHANGED,
            follower.async_state_changed,
            event_filter=follower.async_is_kept_state,
        ),
        hass.bus.async_listen(
            er.EVENT_ENTITY_REGISTRY_UPDATED, follower.async_registry_updated
        ),
        hass.bus.async_listen(EVENT_HOMEASSISTANT_STOP, follower.async_stopping),
    ]

    @callback
    def _async_stop_following() -> None:
        """Stop listening, for a Spook that unloads."""
        for unsubscribe in unsubscribes:
            unsubscribe()

    return _async_stop_following
