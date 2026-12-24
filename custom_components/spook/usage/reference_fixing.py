"""Spook - Your homie. What the tools that fix a reference share.

`spook__replace_reference` swaps an old ID for a new one, and
`spook__remove_reference` takes a dead member out of a group, scene or
helper. Both find the places with the same usage finding as
`spook__find_usages`, and both change a place only through what Home
Assistant writes it with itself:

- An automation, script or scene made in the UI: the editor's own view,
  under its own lock, validated the way the editor validates, then reloaded.
- A dashboard Home Assistant stores: `async_save`, the dashboard editor's.
- A helper made in the UI: its config entry, then reloaded.

What is written by hand in YAML is listed with where it is, and left alone.

Each change is worked out by a `Change`: given what a place holds now, it
returns what the place holds after, or why it stays as it is. It is asked
right before the write, so it can check again what it depends on. The dry run
asks it once, on what is there. The real one asks it again, on what is
there right then, read under the lock it is written under. Somebody
editing in between is never written over.

What a change depends on outside the place itself, like the proof an
entity was removed, is a `Precondition`. Asked last, after the final read
and with nothing awaited between it and the write: the world can move on
while a change is worked out.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable, Sized
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, Final, Literal

from homeassistant.components.group import DOMAIN as GROUP_DOMAIN
from homeassistant.config_entries import SOURCE_IGNORE, ConfigEntry, ConfigEntryState
from homeassistant.const import CONF_ENTITIES, CONF_ID
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.llm import ToolResult

from ..dashboards import writing as dashboard_writing
from ..dashboards.tools import fingerprint
from ..dashboards.writing import Edit, async_save, async_writable
from ..ui_helpers import writing as helper_writing
from ..writing import config_writing
from ..writing.config_writing import (
    Kind,
    async_read,
    async_reload,
    async_validate,
    async_where_written,
    async_write,
    kind_of,
    loaded,
    mutation_lock,
    note_config_write,
    put,
    stored,
)
from .group_members import async_write_members

if TYPE_CHECKING:
    from homeassistant.core import Context, HomeAssistant
    from homeassistant.util.json import JsonObjectType

    from .finding import Usage

type Status = Literal["would_change", "changed", "left_alone", "failed"]
#: A place by its kind and ID.
type PlaceKey = tuple[str, str]

STATUSES: Final[tuple[Status, ...]] = (
    "would_change",
    "changed",
    "left_alone",
    "failed",
)

_EDITOR_KINDS: Final = frozenset(config_writing.KINDS)


@dataclass(frozen=True, slots=True)
class Changed:
    """What one place holds after the change, or why it stays as it is."""

    #: What the place holds after. None when it stays as it is.
    config: Any = None
    #: How many times the reference was swapped or taken out.
    count: int = 0
    #: Why it stays as it is.
    refusal: str | None = None
    #: Something worth a look after the change, said along with it.
    check: str | None = None


type Change = Callable[[Any], Awaitable[Changed]]

#: Why a place may not be written after all, asked right before the write.
#: None when it may. Never awaits, so nothing can happen in between.
type Precondition = Callable[[], str | None]

_CHANGED_MEANWHILE: Final = (
    "It changed while Spook was working on it. Nothing in it was changed: look again."
)

#: Why a confirm is refused, when the list it hands back is not the one now.
NOT_THE_LIST_SHOWN: Final = (
    "The places are not what the list with this confirm token showed: "
    "something was added, changed or removed since, or the token is of "
    "another list. Nothing was changed. List again without confirm, show the "
    "person that list, and confirm with its token."
)

#: Why a place found by a confirm is not written: the person never saw it.
NOT_SHOWN: Final = (
    "It was not in the list the person saw, so nothing in it was changed. "
    "List again, and show it to the person."
)

_SAME_AS_ANOTHER: Final = (
    "Changed, it would have the settings of another helper. Home Assistant "
    "refuses a helper the same as another, so this one is left alone."
)

#: Helpers whose options flow refuses settings another helper of theirs has
#: already, with `already_configured`.
_SETTINGS_ARE_UNIQUE: Final = frozenset(
    {"filter", "history_stats", "mold_indicator", "statistics", "worldclock"}
)


@dataclass(slots=True)
# One row of the answer, with everything a model needs to word it.
# pylint: disable-next=too-many-instance-attributes
class Place:
    """One place a reference is in, and what happened to it."""

    kind: str
    id: str
    name: str
    status: Status = "would_change"
    count: int = 0
    why: str | None = None
    edit_url: str | None = None
    extra: dict[str, Any] = field(default_factory=dict)

    @classmethod
    def of(cls, usage: Usage) -> Place:
        """Return the place a usage was found in."""
        return cls(usage.kind, usage.id, usage.name, edit_url=usage.edit_url)

    def leave(self, why: str) -> Place:
        """Leave it as it is, saying why."""
        return self._unchanged("left_alone", why)

    def fail(self, why: str) -> Place:
        """Say it could not be changed, and why."""
        return self._unchanged("failed", why)

    def _unchanged(self, status: Status, why: str) -> Place:
        """Say nothing in it changed: a change worked out first is not counted."""
        self.status = status
        self.why = why
        self.count = 0
        self.extra.pop("check", None)
        return self

    def take(self, changed: Changed, *, act: bool) -> bool:
        """Take what the change worked out, and return whether to write it."""
        if changed.refusal is not None or changed.config is None:
            self.leave(changed.refusal or "Nothing in it to change.")
            return False

        self.count = changed.count
        if changed.check is not None:
            self.extra["check"] = changed.check
        self.status = "changed" if act else "would_change"
        return act

    def as_dict(self) -> JsonObjectType:
        """Return the place the way a tool hands it over."""
        row: JsonObjectType = {
            "kind": self.kind,
            "id": self.id,
            "name": self.name,
            "status": self.status,
        }
        if self.count:
            row["count"] = self.count
        if self.why is not None:
            row["why"] = self.why
        if self.edit_url is not None:
            row["edit_url"] = self.edit_url
        row.update(self.extra)
        return row


def places_data(places: list[Place], limit: int) -> JsonObjectType:
    """Return the places the way a tool hands them over, cut at the limit.

    The ones that need somebody first: what failed, then what was left
    alone, then what changes. The totals count them all.
    """
    order = {"failed": 0, "left_alone": 1, "changed": 2, "would_change": 2}
    ordered = sorted(places, key=lambda place: order[place.status])
    totals = dict.fromkeys(STATUSES, 0)
    for place in places:
        totals[place.status] += 1
    return {
        "totals": {status: total for status, total in totals.items() if total},
        "places": [place.as_dict() for place in ordered[:limit]],
    }


def confirm_token(places: list[Place], *what: str) -> str:
    """Return the token a confirm hands back: the list that was shown, in short.

    Every place with what would happen to it, and what is replaced by what.
    A place that turns up, goes, or would change otherwise since gives
    another token, so the confirm is refused rather than change what the
    person never saw.
    """
    rows = sorted([place.kind, place.id, place.status, place.count] for place in places)
    return fingerprint([list(what), rows])


def to_change(places: list[Place]) -> frozenset[PlaceKey]:
    """Return the places a list said would change: all a confirm may write."""
    return frozenset(
        (place.kind, place.id) for place in places if place.status == "would_change"
    )


def may_write(only: frozenset[PlaceKey] | None, kind: str, place_id: str) -> bool:
    """Return whether a place may be written: shown as changing, if that is known."""
    return only is None or (kind, place_id) in only


def unwritten(place: Place) -> Place:
    """Return a place worked out but not written by a confirm, saying why.

    One left alone keeps its own reason. One that would change now was not
    shown as changing, so the person never agreed to it.
    """
    if place.status == "would_change":
        return place.leave(NOT_SHOWN)
    return place


def more_than_listed(places: Sized, limit: int, most: int) -> str | None:
    """Return why a list cut at the limit gets no confirm token, if it is cut.

    A confirm changes only what the person was shown. A list cut at the
    limit did not show them every place.
    """
    if len(places) <= limit:
        return None

    if len(places) > most:
        return (
            f"There are {len(places)} places, more than the {most} one list "
            "can show. A confirm only changes what the person saw, so there "
            "is nothing to confirm. Change some of them by hand first."
        )
    return (
        f"There are {len(places)} places, and a list of {limit} does not show "
        "them all. A confirm only changes what the person saw, so there is no "
        f"confirm token yet: list again with a limit of at least {len(places)}, "
        "show the person all of it, and confirm with the token of that list."
    )


def is_editor_kind(kind: str) -> bool:
    """Return whether a usage is in an automation, script or scene."""
    return kind in _EDITOR_KINDS


def _without_id(config: Any) -> Any:
    """Return a stored configuration without the ID the editor keeps it by."""
    if not isinstance(config, dict):
        return config
    return {key: value for key, value in config.items() if key != CONF_ID}


async def _async_stored(
    hass: HomeAssistant, place: Place, kind: Kind, entity_id: str
) -> tuple[str, Any] | Place:
    """Return the ID it is stored under in the editor's file, and what it holds.

    Or the place left alone, with where it is written by hand instead.
    """
    if isinstance(current := await async_read(hass, kind), ToolResult):
        return place.fail(str(current.data["error"]))  # type: ignore[index]

    entry = er.async_get(hass).async_get(entity_id)
    key = entry.unique_id if entry is not None else None
    if (
        entry is not None
        and key is not None
        and entry.platform == kind.platform
        and (before := stored(hass, kind, current, key)) is not None
    ):
        return key, before

    where = (
        await async_where_written(hass, kind, key)
        if key is not None
        else "in YAML, without an ID"
    )
    place.extra["where"] = where
    return place.leave(
        f"Written by hand, {where}. Spook leaves hand-written YAML alone: "
        "change it there, then reload."
    )


@dataclass(frozen=True, slots=True)
class _Write:
    """One change of the editor's file, worked out and validated."""

    kind: Kind
    key: str
    before: Any
    after: Any
    precondition: Precondition | None = None


def _put_only(
    hass: HomeAssistant, kind: Kind, current: Any, key: str, after: Any
) -> None:
    """Put one place in the editor's file, and change nothing else in it.

    The automation editor hands every automation in the file without an ID
    a new one on any save. The person approved a change of one place, so
    those IDs are taken out again before the file is written.
    """
    without_id = (
        [row for row in current if isinstance(row, dict) and CONF_ID not in row]
        if isinstance(current, list)
        else []
    )
    put(hass, kind, current, key, after)
    for row in without_id:
        row.pop(CONF_ID, None)


async def _async_write(hass: HomeAssistant, place: Place, write: _Write) -> bool:
    """Write the change to the editor's file, unless it changed since it was read.

    Under the editor's own lock, so a save in the editor cannot land between
    this read and the write.
    """
    kind, key = write.kind, write.key
    async with mutation_lock(hass, kind):
        if isinstance(current := await async_read(hass, kind), ToolResult):
            place.fail(str(current.data["error"]))  # type: ignore[index]
            return False
        if stored(hass, kind, current, key) != write.before:
            place.fail(_CHANGED_MEANWHILE)
            return False

        if write.precondition is not None and (why := write.precondition()):
            place.leave(why)
            return False

        _put_only(hass, kind, current, key, write.after)
        try:
            await async_write(hass, kind, current)
        except (HomeAssistantError, OSError) as err:
            place.fail(
                f"Could not write {kind.file}: {err}. Nothing in it was changed."
            )
            return False
        note_config_write(hass, kind, key, write.before, current)
    return True


async def _async_reloaded(
    hass: HomeAssistant, place: Place, kind: Kind, key: str, context: Context
) -> Place:
    """Reload what was written, and say whether it runs like this now."""
    try:
        await async_reload(hass, kind, key, context)
    except HomeAssistantError as err:
        place.extra.update(loaded=False, load_error=f"The reload failed: {err}")
        return place

    answer = loaded(hass, kind, key)
    place.extra["loaded"] = answer["loaded"]
    if "load_error" in answer:
        place.extra["load_error"] = answer["load_error"]
    return place


async def async_change_editor_place(  # noqa: PLR0913 # pylint: disable=too-many-arguments
    hass: HomeAssistant,
    usage: Usage,
    change: Change,
    *,
    act: bool,
    context: Context,
    precondition: Precondition | None = None,
) -> Place:
    """Change an automation, script or scene through the editor's own view.

    Read, worked out and validated under the lock the save tools hold, then
    read once more under the editor's lock right before the write: the
    validation waited, and a save in the editor can land meanwhile.
    """
    place = Place.of(usage)
    kind = kind_of(usage.kind)

    async with config_writing.writing(hass):
        if isinstance(found := await _async_stored(hass, place, kind, usage.id), Place):
            return found
        key, before = found

        changed = await change(_without_id(before))
        if not place.take(changed, act=act):
            return place

        after = changed.config
        if (invalid := await async_validate(hass, kind, key, after)) is not None:
            return place.fail(
                f"Home Assistant does not take it like this: {invalid}. "
                "Nothing in it was changed."
            )

        write = _Write(kind, key, before, after, precondition)
        if not await _async_write(hass, place, write):
            return place

    return await _async_reloaded(hass, place, kind, key, context)


async def async_change_dashboard_place(
    hass: HomeAssistant, usage: Usage, change: Change, *, act: bool
) -> Place:
    """Change a dashboard Home Assistant stores, the way its editor saves.

    A YAML dashboard, or one drawn by a strategy, is left alone with why.
    `async_save` loads the dashboard once more and saves nothing when it
    changed since it was read.
    """
    place = Place.of(usage)

    async with dashboard_writing.writing(hass):
        if isinstance(writable := await async_writable(hass, usage.id), ToolResult):
            return place.leave(str(writable.data["error"]))  # type: ignore[index]
        dashboard, read = writable

        changed = await change(read)
        if not place.take(changed, act=act):
            return place

        edit = Edit(
            dashboard=dashboard,
            read=read,
            config=changed.config,
            before=read,
            after=changed.config,
        )
        if (failed := await async_save(hass, edit)) is not None:
            return place.fail(str(failed.data["error"]))  # type: ignore[index]

    return place


def config_entry_id_of(hass: HomeAssistant, usage: Usage) -> str | None:
    """Return the config entry of a helper or group made in the UI, if it is one.

    A helper is found with its config entry. A group is found by its entity,
    and is made in the UI when that has one.
    """
    if usage.config_entry_id is not None:
        return usage.config_entry_id

    entry = er.async_get(hass).async_get(usage.id)
    return entry.config_entry_id if entry is not None else None


def _same_as_another(hass: HomeAssistant, entry: ConfigEntry, options: Any) -> bool:
    """Return whether another helper holds every one of these settings.

    The rule their options flow runs, `_async_abort_entries_match` of Home
    Assistant, which is private: a setting counts when the other helper has
    it in its options or its data. An ignored entry does not count.
    """
    if entry.domain not in _SETTINGS_ARE_UNIQUE or not isinstance(options, dict):
        return False

    return any(
        all(
            item in other.options.items() or item in other.data.items()
            for item in options.items()
        )
        for other in hass.config_entries.async_entries(entry.domain)
        if other is not entry and other.source != SOURCE_IGNORE
    )


def _only_members_of_a_group(domain: str, before: Any, after: Any) -> bool:
    """Return whether a change is to the members of a group, and nothing else."""
    if domain != GROUP_DOMAIN or not isinstance(after, dict):
        return False

    def _rest(options: Any) -> Any:
        return {key: value for key, value in options.items() if key != CONF_ENTITIES}

    return _rest(before) == _rest(after) and isinstance(after.get(CONF_ENTITIES), list)


async def async_change_entry_place(
    hass: HomeAssistant,
    usage: Usage,
    change: Change,
    *,
    act: bool,
    precondition: Precondition | None = None,
) -> Place:
    """Change the settings of a helper made in the UI, then reload it.

    The way the repairs about group members and helper sources do: a
    running helper carries on with what it was set up with, until it is
    reloaded. One set up in YAML is left alone.

    Spook's lock keeps Spook's own writers out, not the helper's options
    flow: somebody can save it, or delete it, while the change is worked
    out. So right before the update, it has to be the same entry holding
    the same settings, or nothing is written over.
    """
    place = Place.of(usage)

    async with helper_writing.writing(hass):
        entry_id = config_entry_id_of(hass, usage)
        entry = (
            None if entry_id is None else hass.config_entries.async_get_entry(entry_id)
        )
        if entry is None:
            return place.leave(
                "Set up in YAML. Spook leaves hand-written YAML alone: change "
                "it there, then reload."
            )

        before = dict(entry.options)
        changed = await change(dict(before))
        if changed.refusal is None and _same_as_another(hass, entry, changed.config):
            changed = Changed(refusal=_SAME_AS_ANOTHER)
        if not place.take(changed, act=act):
            return place

        if (
            hass.config_entries.async_get_entry(entry.entry_id) is not entry
            or dict(entry.options) != before
        ):
            return place.fail(_CHANGED_MEANWHILE)
        if precondition is not None and (why := precondition()):
            return place.leave(why)

        if _only_members_of_a_group(entry.domain, before, changed.config):
            # Through the group's own writer: a group that hides its members
            # hides one that joins, like its settings dialog does. It reloads
            # the group itself.
            try:
                await async_write_members(hass, entry, changed.config[CONF_ENTITIES])
            except HomeAssistantError as err:
                place.extra["load_error"] = f"The reload failed: {err}"
            place.extra["loaded"] = entry.state is ConfigEntryState.LOADED
            return place

        hass.config_entries.async_update_entry(entry, options=changed.config)

    if entry.state is ConfigEntryState.LOADED:
        try:
            await hass.config_entries.async_reload(entry.entry_id)
        except HomeAssistantError as err:
            place.extra["load_error"] = f"The reload failed: {err}"
        place.extra["loaded"] = entry.state is ConfigEntryState.LOADED
    return place
