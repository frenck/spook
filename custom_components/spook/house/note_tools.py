"""Spook - Your homie. What the tools about notes share.

Which thing a model means, and the ID its notes are kept under. And a note
as a row: on what, said by whom, and whether that thing is still there.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Final, Literal

from homeassistant.core import callback, split_entity_id, valid_entity_id
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
    floor_registry as fr,
    label_registry as lr,
)

from .dashboard_tools import dashboards, title_of, url_path_of
from .thing_tools import (
    THING_KINDS,
    NothingFoundError,
    ThingNotFoundError,
    async_find_thing,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.util.json import JsonObjectType

    from .ectoplasms.lovelace.dashboards import Dashboard
    from .notes import Note, NoteKind, Notes
    from .thing_tools import Thing

type NoteThingKind = Literal[
    "entity",
    "automation",
    "script",
    "scene",
    "device",
    "area",
    "floor",
    "label",
    "dashboard",
]

# What a note row calls the thing it is on, so a model can ask with that.
# An automation, script or scene is an entity, called what it is.
NOTE_THING_KINDS: Final[tuple[NoteThingKind, ...]] = (
    *THING_KINDS,
    "automation",
    "script",
    "scene",
    "dashboard",
)

REFERENCE_DESCRIPTION: Final = (
    "The thing: an entity ID like 'light.kitchen' (automations, scripts, "
    "scenes and helpers are entities too), a device ID, the ID of an area, "
    "floor or label, the URL path of a dashboard, or the name of a device, "
    "area, floor or label."
)
KIND_DESCRIPTION: Final = (
    "What the thing is, if known. Needed when two kinds of thing share an ID."
)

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

# The kinds kept for a registered entity.
REGISTERED_ENTITY_KINDS: Final = frozenset({"entity", *MADE_IN_AN_EDITOR})

# The kinds kept for an entity, which a person knows by its entity ID.
_ENTITY_KINDS: Final = frozenset({"entity", "entity_id", *MADE_IN_AN_EDITOR})

# A user that was removed since the note was written.
_REMOVED_USER: Final = "a removed user"


@dataclass(frozen=True, slots=True)
class NoteTarget:
    """What a note is kept under, and what a person knows the thing by now.

    That is the entity ID of an entity, and the name of anything else.
    """

    kind: NoteKind
    target: str
    known_as: str


class _CouldNotLookError(Exception):
    """Whether the thing is still there is not something Spook can see now."""


class _PossibleMatchError(Exception):
    """Another entity has the entity ID a note is kept by, maybe the same one."""


@callback
def _dashboard(hass: HomeAssistant, url_path: str) -> Dashboard | None:
    """Return the dashboard by its URL path, None when there is none.

    The Overview can be kept under no name at all, where Home Assistant did
    not make it a dashboard of its own yet.
    """
    if (found := dashboards(hass)) is None:
        return None

    wanted = url_path.strip().strip("/").lower()
    if (dashboard := found.get(wanted)) is not None:
        return dashboard
    if wanted == "lovelace":
        return found.get(None)
    return None


@callback
def entity_note_key(entry: er.RegistryEntry) -> tuple[NoteKind, str]:
    """Return what the notes on a registered entity are kept under."""
    domain = split_entity_id(entry.entity_id)[0]
    if MADE_IN_AN_EDITOR.get(domain) == entry.platform and entry.unique_id:
        return domain, entry.unique_id  # type: ignore[return-value]
    return "entity", entry.id


@callback
def note_target_of_thing(hass: HomeAssistant, thing: Thing) -> NoteTarget:
    """Return what the notes on a thing are kept under.

    An entity by its registry ID, which a rename leaves alone, and one
    without a registry entry by the only ID it has.
    """
    if thing.kind != "entity":
        return NoteTarget(thing.kind, thing.id, _name_of(hass, thing.kind, thing.id))

    entity_id = thing.id
    if (entry := er.async_get(hass).async_get(entity_id)) is None:
        return NoteTarget("entity_id", entity_id, entity_id)

    kind, target = entity_note_key(entry)
    return NoteTarget(kind, target, entity_id)


@callback
def async_find_note_target(
    hass: HomeAssistant, reference: str, kind: NoteThingKind | None
) -> NoteTarget:
    """Return what the notes on the thing a reference points at are kept under.

    The way spook__describe finds a thing, with dashboards on top. A
    dashboard and another thing sharing an ID is for the model to settle,
    not for Spook to pick.

    Raises `ThingNotFoundError`, saying why, when no thing or more than one
    goes by it.
    """
    reference = reference.strip()
    if kind in MADE_IN_AN_EDITOR:
        return _editor_made_target(hass, reference, kind)

    dashboard = _dashboard(hass, reference) if kind in (None, "dashboard") else None
    if kind == "dashboard":
        if dashboard is None:
            msg = (
                f"There is no dashboard {reference!r}. Use "
                "spook__list_dashboards to find the one meant."
            )
            raise NothingFoundError(msg)
        return _dashboard_target(dashboard)

    # Only when nothing else goes by it. More than one other thing going by
    # it is for the model to settle, dashboard or not.
    try:
        thing = async_find_thing(hass, reference, kind)
    except NothingFoundError:
        if dashboard is None:
            raise
        return _dashboard_target(dashboard)

    if dashboard is not None:
        msg = (
            f"{reference!r} is a dashboard and a {thing.kind}. Ask again "
            "with the kind of thing that is meant."
        )
        raise ThingNotFoundError(msg)

    return note_target_of_thing(hass, thing)


def _editor_made_target(hass: HomeAssistant, reference: str, kind: str) -> NoteTarget:
    """Return what the notes on an automation, script or scene are kept under."""
    thing = async_find_thing(hass, reference, "entity")
    if split_entity_id(thing.id)[0] != kind:
        msg = f"{reference!r} is not a {kind}."
        raise NothingFoundError(msg)
    return note_target_of_thing(hass, thing)


def _dashboard_target(dashboard: Dashboard) -> NoteTarget:
    """Return what the notes on a dashboard are kept under."""
    url_path = url_path_of(dashboard)
    return NoteTarget("dashboard", url_path, title_of(dashboard, None))


@callback
def _entity_name(hass: HomeAssistant, entity_id: str) -> str:
    """Return the name an entity shows, or its ID when it has none."""
    if (state := hass.states.get(entity_id)) is not None:
        return state.name

    entry = er.async_get(hass).async_get(entity_id)
    if entry is not None and (name := entry.name or entry.original_name):
        return name
    return entity_id


@callback
def _name_of(hass: HomeAssistant, kind: str, target: str) -> str:
    """Return the name of a device, area, floor or label, or its ID."""
    if kind == "device" and (device := dr.async_get(hass).async_get(target)):
        return device.name_by_user or device.name or target
    if kind == "area" and (area := ar.async_get(hass).async_get_area(target)):
        return area.name
    if kind == "floor" and (floor := fr.async_get(hass).async_get_floor(target)):
        return floor.name
    if kind == "label" and (label := lr.async_get(hass).async_get_label(target)):
        return label.name
    return target


@callback
def async_known_as(hass: HomeAssistant, note: Note) -> str:
    """Return what a person knows the thing of a note by now.

    What it was known by when the note was written, when it is gone or
    that cannot be told.
    """
    try:
        now = _now(hass, note)
    except _CouldNotLookError, _PossibleMatchError:
        return note.was

    if now is None:
        return note.was
    if note.kind in _ENTITY_KINDS:
        return now[0]
    return now[1]


@callback
def _entity_id_now(hass: HomeAssistant, note: Note) -> str | None:
    """Return the entity ID the entity of a note goes by now, None when gone."""
    entity_registry = er.async_get(hass)

    if note.kind == "entity":
        entry = entity_registry.entities.get_entry(note.target)
        return None if entry is None else entry.entity_id

    if note.kind == "entity_id":
        # Registered under that entity ID now. The same entity given a
        # unique ID, or another one that took the ID: only a person can
        # tell, so it is never moved along without them.
        if entity_registry.async_get(note.target) is not None:
            raise _PossibleMatchError
        if hass.states.get(note.target) is not None:
            return note.target

        # Without a registry entry, a state is all that says it is there.
        # No state is no answer: it can be a platform that did not load,
        # or one that is not up yet, as much as an entity that is gone.
        raise _CouldNotLookError

    return entity_registry.async_get_entity_id(
        note.kind, MADE_IN_AN_EDITOR[note.kind], note.target
    )


@callback
def _now(hass: HomeAssistant, note: Note) -> tuple[str, str] | None:
    """Return the ID the thing of a note goes by now and its name.

    None when it is gone. Raises `_CouldNotLookError` when that cannot be
    told, like for a dashboard while the dashboards are not loaded.
    """
    if note.kind in _ENTITY_KINDS:
        if (entity_id := _entity_id_now(hass, note)) is None:
            return None
        return entity_id, _entity_name(hass, entity_id)

    if note.kind == "dashboard":
        if dashboards(hass) is None:
            raise _CouldNotLookError
        if (dashboard := _dashboard(hass, note.target)) is None:
            return None
        return note.target, title_of(dashboard, None)

    if not _exists(hass, note.kind, note.target):
        return None
    return note.target, _name_of(hass, note.kind, note.target)


@callback
def _exists(hass: HomeAssistant, kind: str, target: str) -> bool:
    """Return whether the device, area, floor or label is there."""
    if kind == "device":
        return dr.async_get(hass).async_get(target) is not None
    if kind == "area":
        return ar.async_get(hass).async_get_area(target) is not None
    if kind == "floor":
        return fr.async_get(hass).async_get_floor(target) is not None
    return lr.async_get(hass).async_get_label(target) is not None


async def async_user_names(hass: HomeAssistant) -> dict[str, str]:
    """Return the name of every user, by ID, to say who wrote a note."""
    return {user.id: user.name or user.id for user in await hass.auth.async_get_users()}


@callback
def async_note_row(
    hass: HomeAssistant, note: Note, user_names: dict[str, str]
) -> JsonObjectType:
    """Return a note as a row: what it is on, what it says, and who said it.

    The thing it is on by the ID it goes by now. Once that is gone, the note
    is orphaned, and what it was called is all that is left to show.
    """
    row: JsonObjectType = {"note_id": note.note_id, "kind": _shown_kind(note)}

    try:
        now = _now(hass, note)
    except _CouldNotLookError:
        row.update({"on": note.target, "name": note.was, "orphaned": None})
    except _PossibleMatchError:
        row.update(
            {
                "on": None,
                "possibly_on": note.target,
                "was": note.was,
                "orphaned": None,
            }
        )
    else:
        if now is None:
            row.update({"on": None, "was": note.was, "orphaned": True})
        else:
            row.update({"on": now[0], "name": now[1], "orphaned": False})

    row["text"] = note.text
    row["written_by"] = _user_name(note.written_by, user_names)
    row["written_at"] = note.written_at
    if note.changed_at is not None:
        row["changed_by"] = _user_name(note.changed_by, user_names)
        row["changed_at"] = note.changed_at

    return row


def _shown_kind(note: Note) -> str:
    """Return the kind of thing as a model can ask for it again.

    An entity without a registry entry is still an entity, or the
    automation, script or scene it is.
    """
    if note.kind != "entity_id":
        return note.kind

    domain = split_entity_id(note.target)[0]
    return domain if domain in MADE_IN_AN_EDITOR else "entity"


def _user_name(user_id: str | None, user_names: dict[str, str]) -> str:
    """Return who wrote something, also when that user is no longer there."""
    if user_id is None:
        return _REMOVED_USER
    return user_names.get(user_id, _REMOVED_USER)


@callback
def notes_on_target(notes: Notes, target: NoteTarget) -> list[Note]:
    """Return the notes on a thing, and the ones that may be on it.

    A note kept by the entity ID this registered entity has now may be about
    it, or about another entity that had the ID before. Shown with it,
    marked as a possible match, for a person to confirm.
    """
    found = notes.async_on(target.kind, target.target)
    if target.kind in _ENTITY_KINDS and target.kind != "entity_id":
        found += notes.async_on("entity_id", target.known_as)

    # One list, newest first, the way every list of notes is, so a page of
    # it is the newest of both.
    return sorted(
        found, key=lambda note: note.changed_at or note.written_at, reverse=True
    )


@callback
def note_is_of_kind(hass: HomeAssistant, note: Note, kind: NoteThingKind) -> bool:
    """Return whether a note is on a thing of the kind a model asks for.

    An automation, script or scene by its domain, also one from another
    integration, like a scene of a Hue bridge, which is kept as an entity.
    """
    if kind == "entity":
        return note.kind in _ENTITY_KINDS
    if kind not in MADE_IN_AN_EDITOR or note.kind != "entity":
        return _shown_kind(note) == kind

    # By the entity ID it has now, or had when the note was last written.
    entry = er.async_get(hass).entities.get_entry(note.target)
    entity_id = entry.entity_id if entry is not None else note.was
    return valid_entity_id(entity_id) and split_entity_id(entity_id)[0] == kind
