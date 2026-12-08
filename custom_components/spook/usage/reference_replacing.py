"""Spook - Your homie. Swapping an old reference for a new one, everywhere.

An entity, device, area, floor or label that is named by an ID that should
now be another one: renamed, replaced by a new device, merged into another
label. This finds every place with the usage finding `spook__find_usages`
runs, and swaps the ID in each, through Home Assistant's own writers (see
`reference_fixing`). In the registries only the temperature and humidity
sensor of an area: the devices, entities and areas in an old area, on an
old floor or carrying an old label are listed, never moved. Moving them
would merge two, which is not swapping a reference.

A swap only happens where the ID is a reference: under a key the readers
that found it take a reference from, like `entity_id`, `device_id`, a card's
`entity` or a scene's entities. The same text under any other key is
something else, like the state a condition compares with, and a place
writing it out like that is left alone whole. So is one holding it under a
reference key inside what the readers skip, like the data an event trigger
matches on: what that means is not a reference, and changing it along
changes what the place does. A card's `area` is a reference on the cards
the dashboard reader takes one from only; anywhere else it is a caption.

Templates are never changed. Text in one can be a lookup, a string that
only looks like one, or a member of a variable of the template's own, and
telling those apart well enough to rewrite them is more than a swap. A
template naming the old entity or device ID leaves its place alone whole,
for somebody to change after looking at it. The ID of an area, floor or
label is a plain word, like `kitchen`, that can mean anything anywhere
else, so it is only swapped under its own keys, and left be everywhere else.

After the swap, the place is read again with the readers that found it.
One that still names the old ID by any route, like a template looking an
area up by its name, is left alone whole: half a fix looks like a fix, and
is not one.

Never renames an entity ID. A reference to one is what changes.
"""

from __future__ import annotations

from contextlib import contextmanager
from dataclasses import dataclass, field
from functools import partial
import re
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any, Final

from homeassistant.components.blueprint import is_blueprint_instance_config
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
)

from ..dashboards.extraction import (
    AREA_TYPES,
    ENTITY_REFERENCE_KEYS,
    MATCHER_KEYS,
    NOT_A_MATCHER,
)
from ..references.extraction import EXCLUDED_KEYS
from ..references.removal_evidence import async_deleted_entry
from ..templates.reading import is_template_string
from ..ui_helpers.sources import (
    MIN_MAX_ENTITY_IDS,
    MIN_MAX_MINIMUM_MEMBERS,
    SOURCE_OPTION_KEYS,
)
from ..writing.config_writing import async_as_run, kind_of
from ..writing.draft_checking import DraftError, draft_entity
from .finding import (
    DEVICE_USAGES_NOT_READ,
    Reread,
    async_find_device_usages,
    async_find_usages,
    async_still_names,
    dashboards_not_read,
)
from .group_members import identity_of
from .reference_fixing import (
    NOT_SHOWN,
    Change,
    Changed,
    Place,
    PlaceKey,
    async_change_dashboard_place,
    async_change_editor_place,
    async_change_entry_place,
    config_entry_id_of,
    is_editor_kind,
    may_write,
    unwritten,
)

if TYPE_CHECKING:
    from collections.abc import Callable, Iterator

    from homeassistant.core import Context, HomeAssistant

    from ..house.things import ThingKind
    from .finding import Usage

# What a setting under these keys holds is an action, never an entity: a
# script is run as `script.wake_up` by its own ID, which is not its entity ID.
# A dashboard names the action a tap performs under `perform_action`.
_ACTION_KEYS: Final = frozenset({"action", "service", "perform_action"})

# The keys an area, floor or label is held under, by its ID: in targets,
# conditions, triggers and cards. The readers take one from these only.
_REGISTRY_KEYS: Final[dict[str, frozenset[str]]] = {
    "area": frozenset({"area_id"}),
    "floor": frozenset({"floor_id"}),
    "label": frozenset({"label_id"}),
}

# A card's `area`, on the cards that take one as a reference, is read as this.
_AREA: Final = "area"
_AREA_ID: Final = "area_id"


# The keys an entity is held under: the ones the dashboard reader takes one
# from, which hold those of automations and scripts too, and the zone of a
# zone trigger or condition.
_ENTITY_KEYS: Final = ENTITY_REFERENCE_KEYS | {"zone"}

# A helper holds its entities under the keys of its own settings.
_HELPER_ENTITY_KEYS: Final = frozenset(
    {key for keys in SOURCE_OPTION_KEYS.values() for key in keys}
    | {MIN_MAX_ENTITY_IDS, "entities"}
)

# A scene keeps its entities as keys, in these.
_SCENE_ENTITY_MAPPINGS: Final = frozenset({"entities", "metadata"})
#: Where those mappings are: right under the scene's configuration.
_SCENE_MEMBERS_DEPTH: Final = 2

# A helper's name is what it is called, like "Rate of sensor.temperature".
# Nothing reads a reference from it.
_HELPER_NAME: Final = "name"

# The places that keep their settings in a config entry.
_ENTRY_KINDS: Final = frozenset({"helper", "template", "group"})

_MIN_MAX: Final = "min_max"

_STILL_NAMED: Final = (
    "After swapping what is written out, it still names {old}: by its "
    "name, an alias, its entity registry ID, or in a way only a template "
    "tells, like one putting the ID together. Half a fix is no fix, so "
    "nothing in it was changed. Change it by hand."
)

_BY_REGISTRY_ID: Final = (
    "It keeps {old} by the entity registry ID it had, not by its entity "
    "ID. That ID belonged to the deleted entity, and Spook does not swap "
    "it, so nothing in it was changed. Change it by hand."
)

_NOT_READ_AGAIN: Final = (
    "Spook could not read it again after swapping, so it cannot tell the "
    "old ID is gone. Nothing in it was changed."
)

NOT_LOOKED_AT: Final[dict[str, tuple[str, ...]]] = {
    "entity": (
        "The energy dashboard.",
        "Spook's own helpers, like calibration and inverse.",
        "The settings of other integrations, like HomeKit or proximity.",
        "Anything outside Home Assistant, like Node-RED or AppDaemon.",
    ),
    "device": (
        *DEVICE_USAGES_NOT_READ,
        "Anything outside Home Assistant, like Node-RED or AppDaemon.",
    ),
    "registry": (
        "What people say to Assist, which goes by names.",
        "Anything outside Home Assistant, like Node-RED or AppDaemon.",
    ),
}


def _whole_id(reference: str, kind: ThingKind) -> re.Pattern[str]:
    """Return how an entity or device ID shows in a template, as a whole.

    `light.kitchen` is not `light.kitchen_2`. An entity is also looked up as
    `states.light.kitchen`, which the dot in front of it would otherwise
    rule out.
    """
    escaped = re.escape(reference)
    if kind == "entity":
        return re.compile(rf"(?:(?<![\w.])|(?<=states\.)){escaped}(?!\w)")
    return re.compile(rf"(?<!\w){escaped}(?!\w)")


def _read_as(mapping: dict[Any, Any], key: Any) -> Any:
    """Return the key a value is read under, for what it holds.

    The area card and its kind hold their area under `area`. Any other card
    is free to call a caption that.
    """
    # A `type` can be a list or a mapping in a custom card, and neither can
    # be looked up in a set.
    card_type = mapping.get("type")
    if key == _AREA and isinstance(card_type, str) and card_type in AREA_TYPES:
        return _AREA_ID
    return key


def _holds_exactly(node: Any, values: frozenset[str]) -> bool:
    """Return whether any of these values is written out anywhere in a node."""
    if not values:
        return False
    if isinstance(node, str):
        return node in values
    if isinstance(node, dict):
        return any(
            _holds_exactly(key, values) or _holds_exactly(value, values)
            for key, value in node.items()
        )
    if isinstance(node, list):
        return any(_holds_exactly(value, values) for value in node)
    return False


@dataclass(slots=True)
# pylint: disable-next=too-many-instance-attributes
class Swap:
    """One swap of an old ID for a new one, through one configuration.

    Builds a new configuration and leaves the one it was handed as it was:
    that may be what Home Assistant holds right now.
    """

    kind: ThingKind
    old: str
    new: str
    #: More to swap where written out exactly, like the entity registry ID
    #: of the old entity for that of the new one.
    also: dict[str, str] = field(default_factory=dict)
    swapped: int = 0
    #: Mappings holding both the old ID and the new one as a key.
    conflicts: int = 0
    #: Device steps that also name an entity of the old device.
    device_steps: int = 0
    #: The keys a value is a reference under.
    reference_keys: frozenset[str] = frozenset()
    #: Whether this is a scene, which keeps its entities as keys.
    entities_as_keys: bool = False
    #: Where the old ID is written out as something else, like the state a
    #: condition compares with.
    not_references: int = 0
    #: Templates naming the old entity or device ID, which are never changed.
    templates: int = 0
    #: What two ways of writing one entity have in common, to compare by.
    identity: Callable[[str], str] = lambda value: value
    _pattern: re.Pattern[str] = field(init=False)
    #: How deep the swap is in what the readers skip: the data an event
    #: trigger matches on and variables, and what a card picks entities by.
    #: Counted apart, as the dashboard reader goes back into `options` inside
    #: a card's matcher, and the configuration reader never does.
    _in_payload: int = field(default=0, init=False)
    _in_matcher: int = field(default=0, init=False)
    #: How many mappings deep the swap is: the configuration itself is one.
    _depth: int = field(default=0, init=False)

    def __post_init__(self) -> None:
        """Work out how the old ID shows in a template, once."""
        self._pattern = _whole_id(self.old, self.kind)

    def apply(self, node: Any, key: Any = None) -> Any:
        """Return the node with the old ID swapped, held under this key."""
        if isinstance(node, str):
            return self._text(node, key)
        if isinstance(node, list):
            return self._list(node, key)
        if isinstance(node, dict):
            return self._mapping(node, key)
        return node

    def _exactly(self, value: str, key: Any) -> str | None:
        """Return what a value written out as the old ID becomes.

        Under a key holding a reference only. An action keeps the name it
        has: a script is run by its own ID, which is not its entity ID.
        Written out under any other key, an entity or device ID is something
        else that looks the same, and is counted, so the place is left alone.
        An area, floor or label ID there is a plain word, and is left be.
        """
        if key in _ACTION_KEYS:
            return None

        swapped = self.new if value == self.old else self.also.get(value)
        if swapped is None:
            return None
        if (
            key in self.reference_keys
            and not self._skipped
            and not self._in_scene_state
        ):
            return swapped
        if key in self.reference_keys:
            # Held as a reference where the readers do not read one. What it
            # means there is not for Spook to tell.
            self.not_references += 1
            return None
        if self.kind not in _REGISTRY_KEYS:
            self.not_references += 1
        return None

    def _text(self, value: str, key: Any) -> str:
        """Return a value with the old ID swapped, never inside a template.

        A template naming an entity or device ID is counted, so the place is
        left alone. An area, floor or label in a template is a word that can
        mean anything there. Whether a template still looks the old one up
        after, by its name for one, is for reading the place again to tell.
        """
        if (swapped := self._exactly(value, key)) is not None:
            self.swapped += 1
            return swapped

        if (
            self.kind not in _REGISTRY_KEYS
            and is_template_string(value)
            and self._pattern.search(value)
        ):
            self.templates += 1
        return value

    def _list(self, values: list[Any], key: Any) -> list[Any]:
        """Return a list with the old ID swapped, as long as it was.

        Except a list of IDs holding the new one already: it does not get it
        twice, the old one just goes, like the group repair replaces a
        member. Only a list of IDs, under a key holding references: in any
        other list, an item that goes moves every one after it.
        """
        swapped = [self.apply(value, key) for value in values]
        if not self._is_list_of_ids(values, key):
            return swapped

        # By identity: the new one can be in it by its entity registry ID.
        held = {self.identity(value) for value in values}
        kept: list[Any] = []
        for value, new_value in zip(values, swapped, strict=True):
            identity = self.identity(new_value)
            if new_value != value and (
                identity in held or identity in map(self.identity, kept)
            ):
                continue
            kept.append(new_value)
        return kept

    def _is_list_of_ids(self, values: list[Any], key: Any) -> bool:
        """Return whether a list holds IDs only, under a key holding references."""
        return key in self.reference_keys and all(
            isinstance(value, str) and not is_template_string(value) for value in values
        )

    def _mapping(self, mapping: dict[Any, Any], held_under: Any) -> dict[Any, Any]:
        """Return a mapping with the old ID swapped, in its keys too.

        A scene keeps its entities by their entity ID, as keys. A key that
        is the old ID anywhere else is something else that looks the same.
        """
        if (
            self.kind == "device"
            and mapping.get("device_id") == self.old
            and "entity_id" in mapping
        ):
            self.device_steps += 1

        swapped: dict[Any, Any] = {}
        self._depth += 1
        try:
            for key, value in mapping.items():
                with self._reading(key):
                    swapped_key, swapped_value = self._pair(
                        mapping, key, value, held_under
                    )
                swapped[swapped_key] = swapped_value
        finally:
            self._depth -= 1
        return swapped

    @property
    def _in_scene_state(self) -> bool:
        """Return whether the swap is inside a state a scene restores.

        What an entity is set to, attributes and all, like the members a
        light group had when the scene was made. Not the scene's own
        reference: changing it changes what the scene restores.
        """
        return self.entities_as_keys and self._depth > _SCENE_MEMBERS_DEPTH

    @property
    def _skipped(self) -> bool:
        """Return whether the swap is inside what the readers skip."""
        return bool(self._in_payload or self._in_matcher)

    @contextmanager
    def _reading(self, key: Any) -> Iterator[None]:
        """Keep track of being inside what the readers skip, for one key.

        Mirrors them: in under `event_data`, variables and a card's `filter`,
        and back out under `options` in a filter, which is card configuration
        handed to whatever matched, and read like any other card.
        """
        payload, matcher = self._in_payload, self._in_matcher
        if key in EXCLUDED_KEYS:
            self._in_payload += 1
        elif key in MATCHER_KEYS:
            self._in_matcher += 1
        elif key == NOT_A_MATCHER:
            self._in_matcher = 0
        try:
            yield
        finally:
            self._in_payload, self._in_matcher = payload, matcher

    def _pair(
        self, mapping: dict[Any, Any], key: Any, value: Any, held_under: Any
    ) -> tuple[Any, Any]:
        """Return one key and its value of a mapping, with the old ID swapped."""
        new_key = key
        if self.kind == "entity" and key == self.old:
            # Only the scene's own `entities` and `metadata`: a mapping by
            # that name inside the attributes of an entity is its state.
            is_member = (
                self.entities_as_keys
                and held_under in _SCENE_ENTITY_MAPPINGS
                and self._depth == _SCENE_MEMBERS_DEPTH
            )
            if not is_member:
                self.not_references += 1
            elif self.new in mapping:
                self.conflicts += 1
            else:
                new_key = self.new
                self.swapped += 1
        return new_key, self.apply(value, _read_as(mapping, key))

    def changed(self, config: Any) -> Changed:
        """Return what a place holds after the swap, or why it stays."""
        if self.templates:
            return Changed(
                refusal=(
                    f"A template in it names {self.old}. Spook never changes "
                    "a template: what looks like the ID there can be "
                    "something else. Nothing in it was changed. Show the "
                    "person the template, and once they agree, change it with "
                    "spook__save_config, spook__save_card for a dashboard, or "
                    "spook__update_helper for a helper."
                )
            )
        if self.not_references:
            return Changed(
                refusal=(
                    f"It writes out {self.old} where it is not a reference "
                    "to it, like the state a condition compares with. "
                    "Swapping it there changes what it means, and leaving it "
                    "is half a fix, so nothing in it was changed. Change it "
                    "by hand."
                )
            )
        if self.conflicts:
            return Changed(
                refusal=(
                    f"It holds both {self.old} and {self.new}, each with "
                    "settings of its own. Which to keep is for somebody to "
                    "pick: nothing in it was changed."
                )
            )
        if not self.swapped:
            return Changed(
                refusal=(
                    f"Spook found {self.old} in it, but not written out where "
                    "it can swap it: by its name, in a template, or inside "
                    "the blueprint it is made from. Change it by hand."
                )
            )

        check = None
        if self.device_steps:
            check = (
                f"{self.device_steps} device trigger, condition or action "
                "steps also name an entity of the old device, which Spook "
                "left as it was. Open it in the editor and check them."
            )
        return Changed(config=config, count=self.swapped, check=check)


@dataclass(frozen=True, slots=True)
class Replacing:
    """What is replaced by what."""

    kind: ThingKind
    old: str
    new: str

    def swap(self, hass: HomeAssistant, usage: Usage) -> Swap:
        """Return a fresh swap, for one place.

        A helper can keep an entity by its entity registry ID rather than
        its entity ID: while the old entity is still registered, that is
        swapped for the new one's too.
        """
        also: dict[str, str] = {}
        if self.kind == "entity":
            registry = er.async_get(hass)
            old_entry = registry.async_get(self.old)
            new_entry = registry.async_get(self.new)
            if old_entry is not None and new_entry is not None:
                also[old_entry.id] = new_entry.id

        if self.kind == "entity":
            keys = _ENTITY_KEYS
            if usage.kind in _ENTRY_KINDS:
                keys |= _HELPER_ENTITY_KEYS
        elif self.kind == "device":
            keys = frozenset({"device_id"})
        else:
            keys = _REGISTRY_KEYS[self.kind]

        return Swap(
            self.kind,
            self.old,
            self.new,
            also,
            reference_keys=keys,
            entities_as_keys=usage.kind == "scene",
            identity=partial(identity_of, hass),
        )

    def old_registry_ids(self, hass: HomeAssistant) -> frozenset[str]:
        """Return the entity registry IDs the old entity has, or had.

        Registered, it is swapped for the new one's where both are there.
        Deleted, Home Assistant keeps a record of the ID it had, and a step
        holding that is still the old entity.
        """
        if self.kind != "entity":
            return frozenset()

        ids: set[str] = set()
        if (entry := er.async_get(hass).async_get(self.old)) is not None:
            ids.add(entry.id)
        if (deleted := self._deleted_registry_id(hass)) is not None:
            ids.add(deleted)
        return frozenset(ids)

    def _deleted_registry_id(self, hass: HomeAssistant) -> str | None:
        """Return the entity registry ID the old entity had, when it was deleted."""
        if self.kind != "entity":
            return None
        deleted = async_deleted_entry(hass, self.old)
        return deleted.id if deleted is not None else None

    def written_as(self, hass: HomeAssistant) -> tuple[str, ...]:
        """Return every way a place can keep the old one, to find them all by.

        A helper keeps a deleted entity by the entity registry ID it had as
        written, with nothing to resolve it to. A registered one resolves
        to its entity ID, and is found by that.
        """
        deleted = self._deleted_registry_id(hass)
        return (self.old,) if deleted is None else (self.old, deleted)

    def change(self, hass: HomeAssistant, usage: Usage) -> Change:
        """Return the change of the place a usage was found in.

        Swapped, then read again with the readers that found it. One that
        still names the old ID, by any route, is left alone whole.
        """

        async def _change(config: Any) -> Changed:
            swap = self.swap(hass, usage)
            if usage.kind in _ENTRY_KINDS:
                swapped: Any = {
                    key: value if key == _HELPER_NAME else swap.apply(value, key)
                    for key, value in config.items()
                }
            else:
                swapped = swap.apply(config)

            if _holds_exactly(swapped, self.old_registry_ids(hass)):
                return Changed(refusal=_BY_REGISTRY_ID.format(old=self.old))
            changed = swap.changed(swapped)
            if changed.refusal is not None:
                return changed
            if (refusal := self._reads_itself(hass, usage)) is not None:
                return Changed(refusal=refusal)
            if (refusal := self._too_few(hass, usage, swapped)) is not None:
                return Changed(refusal=refusal)
            if (
                refusal := await self._async_still_named(hass, usage, swapped)
            ) is not None:
                return Changed(refusal=refusal)
            return changed

        return _change

    def _reads_itself(self, hass: HomeAssistant, usage: Usage) -> str | None:
        """Return why a helper or group cannot take the new one, if it is itself.

        A helper reading its own entity, or a group holding itself, feeds on
        what it puts out. By identity: the new one can be named by its entity
        registry ID.
        """
        if self.kind != "entity" or usage.kind not in _ENTRY_KINDS:
            return None
        if (entry_id := config_entry_id_of(hass, usage)) is None:
            return None

        own = {
            entity.entity_id
            for entity in er.async_entries_for_config_entry(
                er.async_get(hass), entry_id
            )
        }
        if identity_of(hass, self.new) not in own:
            return None
        return (
            f"{self.new} is this one's own entity: it would read what it puts "
            "out itself. Nothing in it was changed."
        )

    def _too_few(self, hass: HomeAssistant, usage: Usage, swapped: Any) -> str | None:
        """Return why a min/max helper cannot take the swap, if it cannot.

        One holding both the old and the new one keeps only the new one
        after the swap: below the members it works over.
        """
        entry_id = config_entry_id_of(hass, usage)
        entry = (
            None if entry_id is None else hass.config_entries.async_get_entry(entry_id)
        )
        if entry is None or entry.domain != _MIN_MAX:
            return None

        # By identity: it can hold the new one by its entity registry ID.
        members = {
            identity_of(hass, member)
            for member in swapped.get(MIN_MAX_ENTITY_IDS) or []
            if isinstance(member, str)
        }
        if len(members) >= MIN_MAX_MINIMUM_MEMBERS:
            return None
        return (
            f"After the swap it would have {len(members)} member, as it holds "
            f"{self.new} already, and it needs at least "
            f"{MIN_MAX_MINIMUM_MEMBERS}. Nothing in it was changed: add "
            "another first, or delete it with spook__delete_helper."
        )

    async def _async_still_named(
        self, hass: HomeAssistant, usage: Usage, swapped: Any
    ) -> str | None:
        """Return why a swapped place still names the old ID, if it does."""
        if (reread := await self._async_reread(hass, usage, swapped)) is None:
            return _NOT_READ_AGAIN

        types: Any = "device" if self.kind == "device" else (self.kind,)
        if await async_still_names(hass, reread, self.old, types):
            return _STILL_NAMED.format(old=self.old)
        return None

    async def _async_reread(
        self, hass: HomeAssistant, usage: Usage, swapped: Any
    ) -> Reread | None:
        """Return the place as it would be saved, the way the search reads it.

        An automation or script made from a blueprint is read filled in, the
        way it runs. None when it cannot be read at all.
        """
        if usage.kind in ("automation", "script"):
            return await _async_reread_editor(hass, usage, swapped)

        if usage.kind in ("scene", "dashboard"):
            return Reread(usage.kind, swapped)

        entry_id = config_entry_id_of(hass, usage)
        entry = (
            None if entry_id is None else hass.config_entries.async_get_entry(entry_id)
        )
        if entry is None:
            return None

        stand_in = SimpleNamespace(
            domain=entry.domain,
            entry_id=entry.entry_id,
            options=swapped,
            subentries=entry.subentries,
        )
        return Reread("group" if entry.domain == "group" else "helper", stand_in)


async def _async_reread_editor(
    hass: HomeAssistant, usage: Usage, swapped: Any
) -> Reread | None:
    """Return an automation or script as it would be saved, to read again."""
    entry = er.async_get(hass).async_get(usage.id)
    key = entry.unique_id if entry is not None else None

    config, blueprint = swapped, None
    if key is not None and is_blueprint_instance_config(swapped):
        config, blueprint = await async_as_run(hass, kind_of(usage.kind), key, swapped)

    try:
        return Reread(usage.kind, draft_entity(hass, usage.kind, config, blueprint))
    except DraftError:
        return None


async def _async_place(
    hass: HomeAssistant,
    replacing: Replacing,
    usage: Usage,
    *,
    act: bool,
    context: Context,
) -> Place:
    """Return what the swap does to one place, done when acting."""
    change = replacing.change(hass, usage)
    if is_editor_kind(usage.kind):
        return await async_change_editor_place(
            hass, usage, change, act=act, context=context
        )
    if usage.kind == "dashboard":
        return await async_change_dashboard_place(hass, usage, change, act=act)
    return await async_change_entry_place(hass, usage, change, act=act)


def _registry_place(
    kind: str, item_id: str, name: str, *, act: bool, update: Callable[[], object]
) -> Place:
    """Return a registry entry holding the old ID, swapped when acting."""
    place = Place(kind, item_id, name, status="changed" if act else "would_change")
    place.count = 1
    if not act:
        return place

    try:
        update()
    except ValueError as err:
        return place.fail(f"Home Assistant did not take it: {err}")
    return place


def _entity_registry_places(
    hass: HomeAssistant,
    replacing: Replacing,
    *,
    act: bool,
    only: frozenset[PlaceKey] | None,
) -> list[Place]:
    """Return the areas taking the old entity as their temperature or humidity."""
    area_registry = ar.async_get(hass)
    places: list[Place] = []
    for area in list(area_registry.async_list_areas()):
        for attribute in ("temperature_entity_id", "humidity_entity_id"):
            if getattr(area, attribute, None) != replacing.old:
                continue
            if act and not may_write(only, "area_registry", area.id):
                places.append(
                    Place("area_registry", area.id, area.name).leave(NOT_SHOWN)
                )
                continue
            places.append(
                _registry_place(
                    "area_registry",
                    area.id,
                    area.name,
                    act=act,
                    update=partial(
                        area_registry.async_update,
                        area.id,
                        **{attribute: replacing.new},
                    ),
                )
            )
    return places


_HOLDING_REFUSAL: Final = (
    "It is in the old {kind} in Home Assistant's registries. Moving it is a "
    "merge, not a swap of a reference, so Spook leaves it where it is. Move "
    "it in its settings if that is what is wanted."
)


def _holder_places(hass: HomeAssistant, replacing: Replacing) -> list[Place]:
    """Return what holds the old area, floor or label in the registries.

    The devices and entities in an area, the areas on a floor, and what
    carries a label. Listed, never moved: that would merge the old one into
    the new one, which is more than swapping a reference. Only what holds
    it itself: a child device inheriting its area is not listed.
    """
    old, kind = replacing.old, replacing.kind
    why = _HOLDING_REFUSAL.format(kind=kind)
    places: list[Place] = []

    if kind in ("area", "label"):
        places.extend(
            Place(
                "entity_registry",
                entity.entity_id,
                entity.name or entity.original_name or entity.entity_id,
            ).leave(why)
            for entity in er.async_get(hass).entities.values()
            if (entity.area_id == old if kind == "area" else old in entity.labels)
        )
        places.extend(
            Place(
                "device_registry",
                device.id,
                device.name_by_user or device.name or device.id,
            ).leave(why)
            for device in dr.async_get(hass).devices.values()
            if (device.area_id == old if kind == "area" else old in device.labels)
        )

    if kind in ("floor", "label"):
        places.extend(
            Place("area_registry", area.id, area.name).leave(why)
            for area in ar.async_get(hass).async_list_areas()
            if (area.floor_id == old if kind == "floor" else old in area.labels)
        )

    return places


@dataclass(slots=True)
class Replacement:
    """Every place an old ID is in, and what the swap does to each."""

    places: list[Place] = field(default_factory=list)
    not_looked_at: tuple[str, ...] = ()


async def async_replace_reference(
    hass: HomeAssistant,
    replacing: Replacing,
    *,
    act: bool,
    context: Context,
    only: frozenset[PlaceKey] | None = None,
) -> Replacement:
    """Find every place the old ID is in, and swap it when acting.

    The places are found again on every call: on the call that acts too,
    so it acts on what is there right then, not on what the dry run saw.
    Acting, it writes only the places in `only`, when given: what the person
    was shown. One found besides is listed, not changed.
    """
    unreadable: set[str] = set()
    if replacing.kind == "device":
        usages = await async_find_device_usages(hass, replacing.old)
        not_looked_at = NOT_LOOKED_AT["device"]
    else:
        usages = []
        for written in replacing.written_as(hass):
            usages.extend(
                await async_find_usages(
                    hass, written, (replacing.kind,), unreadable_dashboards=unreadable
                )
            )
        not_looked_at = NOT_LOOKED_AT[
            "entity" if replacing.kind == "entity" else "registry"
        ]

    # One place can use it more than one way, and is changed once.
    seen: set[tuple[str, str]] = set()
    replacement = Replacement(
        not_looked_at=(*not_looked_at, *dashboards_not_read(unreadable))
    )
    for usage in usages:
        if (usage.kind, usage.id) in seen:
            continue
        seen.add((usage.kind, usage.id))
        if act and not may_write(only, usage.kind, usage.id):
            place = await _async_place(
                hass, replacing, usage, act=False, context=context
            )
            replacement.places.append(unwritten(place))
            continue
        replacement.places.append(
            await _async_place(hass, replacing, usage, act=act, context=context)
        )

    if replacing.kind == "entity":
        replacement.places.extend(
            _entity_registry_places(hass, replacing, act=act, only=only)
        )
    elif replacing.kind != "device":
        replacement.places.extend(_holder_places(hass, replacing))

    return replacement
