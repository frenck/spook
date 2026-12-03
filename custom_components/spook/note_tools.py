"""Spook - Your homie. What the tools about notes share.

Which thing a model means, and the ID its notes are kept under. And a note
as a row: on what, said by whom, and whether that thing is still there.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Final, Literal

from homeassistant.core import callback, split_entity_id
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
    floor_registry as fr,
    label_registry as lr,
)

from .dashboard_tools import dashboards, title_of, url_path_of
from .notes import async_get_notes
from .thing_tools import (
    THING_KINDS,
    NothingFoundError,
    Thing,
    ThingNotFoundError,
    async_find_thing,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.util.json import JsonObjectType

    from .ectoplasms.lovelace.dashboards import Dashboard
    from .notes import Note, NoteKind, Notes

type NoteThingKind = Literal["entity", "device", "area", "floor", "label", "dashboard"]

NOTE_THING_KINDS: Final[tuple[NoteThingKind, ...]] = (*THING_KINDS, "dashboard")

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
_MADE_IN_AN_EDITOR: Final = {
    "automation": "automation",
    "script": "script",
    "scene": "homeassistant",
}

# The kinds kept for an entity, which a person knows by its entity ID.
_ENTITY_KINDS: Final = frozenset({"entity", "entity_id", *_MADE_IN_AN_EDITOR})

# The kinds a model asks for, and the kinds of note that are on such a thing.
_NOTE_KINDS_OF: Final[dict[str, frozenset[str]]] = {
    "entity": _ENTITY_KINDS,
    "device": frozenset({"device"}),
    "area": frozenset({"area"}),
    "floor": frozenset({"floor"}),
    "label": frozenset({"label"}),
    "dashboard": frozenset({"dashboard"}),
}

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

    domain = split_entity_id(entity_id)[0]
    if _MADE_IN_AN_EDITOR.get(domain) == entry.platform:
        return NoteTarget(domain, entry.unique_id, entity_id)

    return NoteTarget("entity", entry.id, entity_id)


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
    dashboard = _dashboard(hass, reference) if kind in (None, "dashboard") else None
    if kind == "dashboard":
        if dashboard is None:
            msg = (
                f"There is no dashboard {reference!r}. Use "
                "spook__list_dashboards to find the one meant."
            )
            raise NothingFoundError(msg)
        return _dashboard_target(dashboard)

    try:
        thing = async_find_thing(hass, reference, kind)
    except ThingNotFoundError:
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
    except _CouldNotLookError:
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
        if (
            hass.states.get(note.target) is not None
            or entity_registry.async_get(note.target) is not None
        ):
            return note.target

        # Without a registry entry, a state is all that says it is there.
        # Before Home Assistant is up, or with its integration not loaded,
        # no state is no answer.
        domain = split_entity_id(note.target)[0]
        if not hass.is_running or domain not in hass.config.components:
            raise _CouldNotLookError
        return None

    return entity_registry.async_get_entity_id(
        note.kind, _MADE_IN_AN_EDITOR[note.kind], note.target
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
    row: JsonObjectType = {"note_id": note.note_id, "kind": _shown_kind(note.kind)}

    try:
        now = _now(hass, note)
    except _CouldNotLookError:
        row.update({"on": note.target, "name": note.was, "orphaned": None})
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


def _shown_kind(kind: NoteKind) -> str:
    """Return the kind of thing as a model knows it.

    An entity without a registry entry is still an entity.
    """
    return "entity" if kind == "entity_id" else kind


def _user_name(user_id: str | None, user_names: dict[str, str]) -> str:
    """Return who wrote something, also when that user is no longer there."""
    if user_id is None:
        return _REMOVED_USER
    return user_names.get(user_id, _REMOVED_USER)


@callback
def note_kinds_of(kind: NoteThingKind) -> frozenset[str]:
    """Return the kinds of note that are on a thing of this kind."""
    return _NOTE_KINDS_OF[kind]


@callback
def async_adopt_strays(hass: HomeAssistant, notes: Notes) -> None:
    """Move notes kept by entity ID to the key that stays, once there is one.

    An entity from YAML without a unique ID has nothing but its entity ID to
    keep a note under. Given a unique ID later, or an automation given an
    `id:`, it is registered, and its notes move along to that registry ID or
    that `id`, so a rename from then on keeps them.
    """
    entity_registry = er.async_get(hass)
    for note in notes.async_all():
        if note.kind != "entity_id" or entity_registry.async_get(note.target) is None:
            continue

        target = note_target_of_thing(hass, Thing("entity", note.target))
        notes.async_move(note.note_id, target.kind, target.target)


async def async_get_house_notes(hass: HomeAssistant) -> Notes:
    """Return the notes, the ones kept by entity ID moved where they belong."""
    notes = await async_get_notes(hass)
    async_adopt_strays(hass, notes)
    return notes
