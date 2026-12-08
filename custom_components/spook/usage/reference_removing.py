"""Spook - Your homie. Taking a dead member out of a group, scene or helper.

Only one that Home Assistant removed, with proof: `removal_evidence`. An
entity that is not there looks the same whether it was removed or has not
arrived yet, like one of an integration still setting up. Taking that out
of a group breaks the group the moment it arrives. Absence is not proof.

Only from what holds members: a group, a scene, a min/max helper. A step
of an automation or a card naming it is somebody's to rewrite, and a helper
with it as its only source does not work without it at all.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Final

from homeassistant.const import CONF_ENTITIES
from homeassistant.helpers import entity_registry as er

from ..references.entity_filtering import async_filter_known_entity_ids
from ..references.entity_renames import async_get_entity_renames
from ..references.removal_evidence import async_deleted_entry, async_removed_on_purpose
from ..ui_helpers.sources import MIN_MAX_ENTITY_IDS, MIN_MAX_MINIMUM_MEMBERS
from .finding import async_find_usages
from .group_members import identity_of
from .reference_fixing import (
    Changed,
    Place,
    PlaceKey,
    async_change_editor_place,
    async_change_entry_place,
    config_entry_id_of,
    may_write,
    unwritten,
)

if TYPE_CHECKING:
    from collections.abc import Callable

    from homeassistant.core import Context, HomeAssistant

    from .finding import Usage
    from .reference_fixing import Change, Precondition

_MIN_MAX: Final = "min_max"

# Where a scene keeps its entities, and what the editor remembers of them.
_SCENE_KEYS: Final = ("entities", "metadata")


@dataclass(frozen=True, slots=True)
class Removed:
    """An entity Home Assistant removed, with proof."""

    entity_id: str
    #: What it is written as: its entity ID, and the entity registry ID it
    #: had. A helper can keep it by either.
    written_as: frozenset[str]


class NoProofError(Exception):
    """Home Assistant does not say the entity was removed, so it stays."""


def async_check_removed(hass: HomeAssistant, entity_id: str) -> Removed:
    """Return the entity, once it is proven Home Assistant removed it.

    Raises `NoProofError`, saying why, when it is not proven.
    """
    if not async_filter_known_entity_ids(hass, [entity_id]):
        msg = (
            f"{entity_id} is there. Spook only takes out what Home Assistant "
            "removed. Nothing was changed."
        )
        raise NoProofError(msg)

    if (
        rename := async_get_entity_renames(hass).async_renamed_to(entity_id)
    ) is not None:
        msg = (
            f"{entity_id} was renamed to {rename.entity_id}. Swap it in with "
            "spook__replace_reference rather than take it out. Nothing was "
            "changed."
        )
        raise NoProofError(msg)

    if not async_removed_on_purpose(hass, [entity_id]):
        msg = (
            f"Home Assistant has no record of removing {entity_id}. It may "
            "just not be there yet, like an entity of an integration that is "
            "still setting up or failed to, or it was removed so long ago "
            "Home Assistant forgot. Not being there is no proof, so Spook "
            "takes nothing out. Take it out by hand if it is gone for good. "
            "Nothing was changed."
        )
        raise NoProofError(msg)

    written_as = {entity_id}
    if (deleted := async_deleted_entry(hass, entity_id)) is not None:
        written_as.add(deleted.id)
    return Removed(entity_id, frozenset(written_as))


def _still_proven(hass: HomeAssistant, removed: Removed) -> Precondition:
    """Return what asks for the proof again, right before a place is written.

    The list can have sat in front of somebody for a while, and the entity
    can come back while a place is read and checked: then it is not taken
    out of anything. Asked after the last read, with nothing awaited in
    between, so it is the answer of the moment of writing.

    For every way it was written too: the entity registry ID it had can
    belong to an entity that is there again, under another entity ID.
    """

    def _why_not() -> str | None:
        try:
            async_check_removed(hass, removed.entity_id)
        except NoProofError as err:
            return str(err)

        registry = er.async_get(hass)
        back = sorted(
            written
            for written in removed.written_as - {removed.entity_id}
            if er.async_resolve_entity_id(registry, written) is not None
        )
        if back:
            return (
                f"The entity registry ID {', '.join(back)} that "
                f"{removed.entity_id} had belongs to an entity that is there "
                "again. Spook only takes out what Home Assistant removed. "
                "Nothing was changed."
            )
        return None

    return _why_not


def _taking_out(removed: Removed, change: Callable[[Any, Removed], Changed]) -> Change:
    """Return a change taking the removed entity out of what a place holds."""

    async def _change(config: Any) -> Changed:
        return change(config, removed)

    return _change


def _out_of_scene(config: Any, removed: Removed) -> Changed:
    """Return a scene without the entity, or why it stays as it is."""
    entities = config.get("entities") if isinstance(config, dict) else None
    if not isinstance(entities, dict) or not removed.written_as & set(entities):
        return Changed(refusal=f"It does not set {removed.entity_id} any more.")
    if not set(entities) - removed.written_as:
        return Changed(
            refusal=(
                f"{removed.entity_id} is the only entity it sets. Delete "
                "the scene with spook__delete_config if it is no longer "
                "wanted."
            )
        )

    changed = dict(config)
    for key in _SCENE_KEYS:
        if isinstance(held := config.get(key), dict):
            changed[key] = {
                name: value
                for name, value in held.items()
                if name not in removed.written_as
            }
    return Changed(config=changed, count=1)


def _out_of_members(
    hass: HomeAssistant, key: str, minimum: int
) -> Callable[[Any, Removed], Changed]:
    """Return what takes the entity out of the members of a helper."""

    def _change(options: Any, removed: Removed) -> Changed:
        members = list(options.get(key) or [])
        left = [member for member in members if member not in removed.written_as]
        if left == members:
            return Changed(refusal=f"It does not hold {removed.entity_id} any more.")

        # By the entity they are: one can be in it twice, by its entity ID
        # and by its entity registry ID.
        entities = {
            identity_of(hass, member) for member in left if isinstance(member, str)
        }
        if len(entities) < minimum:
            return Changed(
                refusal=(
                    f"Without {removed.entity_id} it would have "
                    f"{len(entities)} distinct members, and needs at least "
                    f"{minimum}. Add another first, or delete it with "
                    "spook__delete_helper."
                )
            )
        return Changed(config={**options, key: left}, count=len(members) - len(left))

    return _change


def _left_alone(usage: Usage, removed: Removed) -> Place:
    """Return a place Spook does not take a member out of, saying why."""
    place = Place.of(usage)
    if usage.kind == "helper":
        return place.leave(
            f"{removed.entity_id} is what this helper works from, not one of "
            "several members: it does not work without it at all. Delete it "
            "with spook__delete_helper if it is no longer wanted, or point it "
            "at another entity with spook__update_helper."
        )
    if usage.kind == "dashboard":
        return place.leave(
            "Spook only takes a member out of a group, scene or helper. A "
            "card naming it is changed with spook__save_card."
        )
    return place.leave(
        "Spook only takes a member out of a group, scene or helper. A step "
        "or template naming it is changed with spook__save_config, or by "
        "hand when it is written in YAML."
    )


async def _async_place(
    hass: HomeAssistant,
    usage: Usage,
    removed: Removed,
    *,
    act: bool,
    context: Context,
) -> Place:
    """Return what taking the entity out does to one place, done when acting."""
    still_proven = _still_proven(hass, removed)
    if usage.kind == "scene":
        return await async_change_editor_place(
            hass,
            usage,
            _taking_out(removed, _out_of_scene),
            act=act,
            context=context,
            precondition=still_proven,
        )

    # A group made in the UI keeps its members in its config entry. One
    # from YAML has none, and is left alone with that.
    if usage.kind == "group":
        return await async_change_entry_place(
            hass,
            usage,
            _taking_out(removed, _out_of_members(hass, CONF_ENTITIES, 1)),
            act=act,
            precondition=still_proven,
        )

    entry_id = config_entry_id_of(hass, usage)
    entry = None if entry_id is None else hass.config_entries.async_get_entry(entry_id)
    if usage.kind == "helper" and entry is not None and entry.domain == _MIN_MAX:
        return await async_change_entry_place(
            hass,
            usage,
            _taking_out(
                removed,
                _out_of_members(hass, MIN_MAX_ENTITY_IDS, MIN_MAX_MINIMUM_MEMBERS),
            ),
            act=act,
            precondition=still_proven,
        )

    return _left_alone(usage, removed)


async def async_remove_reference(
    hass: HomeAssistant,
    removed: Removed,
    *,
    act: bool,
    context: Context,
    only: frozenset[PlaceKey] | None = None,
) -> list[Place]:
    """Find every place the removed entity is in, and take it out when acting.

    Found again on every call, so the call that acts acts on what is there.
    By every way it is written: a helper can keep a deleted entity by the
    entity registry ID it had, and only that. Acting, it writes only the
    places in `only`, when given: what the person was shown.
    """
    usages: list[Usage] = []
    for written in (
        removed.entity_id,
        *sorted(removed.written_as - {removed.entity_id}),
    ):
        usages.extend(await async_find_usages(hass, written, ("entity",)))

    places: list[Place] = []
    seen: set[tuple[str, str]] = set()
    for usage in usages:
        if (usage.kind, usage.id) in seen:
            continue
        seen.add((usage.kind, usage.id))
        if act and not may_write(only, usage.kind, usage.id):
            place = await _async_place(hass, usage, removed, act=False, context=context)
            places.append(unwritten(place))
            continue
        places.append(
            await _async_place(hass, usage, removed, act=act, context=context)
        )
    return places
