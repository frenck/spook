"""Spook - Your homie. Renaming many entities in one go.

What `spook__rename_entities` plans and does: the names people see, and
the entity IDs only when the person asks for those.

A name is what Home Assistant shows. An entity on a device is shown as the
name of the device, then a name of its own: Home Assistant puts the device
name in front of every name set on it. So a name asked for in full that
starts with the device name is stored without it, and one that does not
gets the device name in front anyway. The plan says what will be shown.

An entity ID is the person's. It only changes when they ask, and then the
places that name it are swapped through the same code
`spook__replace_reference` uses. What is written by hand in YAML is listed
with where it is, and left alone.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from fnmatch import fnmatchcase
import re
from string import Formatter
from typing import TYPE_CHECKING, Any, Final

import attr

from homeassistant.core import callback, split_entity_id, valid_entity_id
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
    floor_registry as fr,
)

from ..dashboards.tools import fingerprint
from ..search.place_names import (
    async_find_area_id,
    async_find_floor_id,
    async_find_label,
)
from .reference_fixing import confirm_token, places_data, to_change
from .reference_replacing import (
    _BY_REGISTRY_ID,  # The words it refuses with, to say it better for a rename.
    Replacing,
    async_replace_reference,
)
from .rename_tools import async_entity_rename_impact

if TYPE_CHECKING:
    from homeassistant.core import Context, HomeAssistant
    from homeassistant.util.json import JsonObjectType

    from .reference_fixing import Place, PlaceKey

#: What a rule's name format can use, and what each is.
PLACEHOLDERS: Final[dict[str, str]] = {
    "area": "the area it is in: its own, or else that of its device",
    "floor": "the floor of that area",
    "device": "the name of its device",
    "what": (
        "its own part of the name, as the integration gives it, like "
        "'Temperature' or 'Ceiling light'; empty for the main entity of a "
        "device, which goes by the device name"
    ),
    "domain": "its domain, like light or sensor",
}

# Without these, a name of the format would come out wrong: a rule about
# the room of an entity that is in none says nothing about it.
_NEEDED: Final = frozenset({"area", "floor", "device"})

_KEPT_BY_REGISTRY_ID: Final = (
    "It names the entity by its entity registry ID, which stays the same "
    "through a rename. Spook leaves it as it is: check it after the rename."
)

# The separators Home Assistant takes off after a device name, the way it
# strips the device name from the names of older integrations.
_SEPARATORS: Final = " -:"

#: Why an entity name leaves the area and the device out, in the words of
#: the naming guide (`guides/naming.yaml`). A test holds the two the same.
NAMING_GUIDE_WHY: Final = (
    "The device carries the name of the device and the area carries the "
    "place. Home Assistant puts them together where that helps, and leaves "
    "them out where the room is already clear."
)


class RenameError(ValueError):
    """A plan that cannot be carried out, with why."""


@dataclass(slots=True)
# One row of the plan, with everything a model needs to word it.
# pylint: disable-next=too-many-instance-attributes
class Rename:
    """One entity of the plan, and what it gets."""

    entry: er.RegistryEntry
    shown_now: str
    #: Whether the name is set. Then `name` is what is stored, None for the
    #: integration's own, and `shown` is what Home Assistant shows.
    set_name: bool = False
    name: str | None = None
    shown: str | None = None
    new_entity_id: str | None = None
    notes: list[str] = field(default_factory=list)
    #: What the stored name repeats that Home Assistant shows already:
    #: "area", "device", or both.
    repeats: list[str] = field(default_factory=list)

    @property
    def entity_id(self) -> str:
        """Return the entity ID it has now."""
        return self.entry.entity_id

    @property
    def changes(self) -> bool:
        """Return whether anything of it changes."""
        name_changes = self.set_name and self.name != self.entry.name
        id_changes = (
            self.new_entity_id is not None and self.new_entity_id != self.entity_id
        )
        return name_changes or id_changes

    def as_key(self) -> list[Any]:
        """Return what the confirm token holds of it."""
        return [
            self.entity_id,
            self.entry.name,
            self.set_name,
            self.name,
            self.new_entity_id,
        ]

    def as_dict(self) -> JsonObjectType:
        """Return the row the way the tool hands it over."""
        row: JsonObjectType = {"entity_id": self.entity_id, "shown_now": self.shown_now}
        if self.set_name and self.name != self.entry.name:
            row["shown"] = self.shown
            if self.name is None:
                row["name"] = None
                row["name_is"] = "back to the integration's own name"
            else:
                row["name"] = self.name
        if self.new_entity_id is not None and self.new_entity_id != self.entity_id:
            row["new_entity_id"] = self.new_entity_id
        if self.notes:
            row["notes"] = list(self.notes)
        return row


@dataclass(slots=True)
class Plan:
    """Every rename asked for, and what was left out and why."""

    renames: list[Rename] = field(default_factory=list)
    unchanged: list[Rename] = field(default_factory=list)
    skipped: list[JsonObjectType] = field(default_factory=list)
    left_for_next_call: int = 0
    warnings: list[str] = field(default_factory=list)

    def key(self) -> list[Any]:
        """Return what the confirm token holds of the plan."""
        return [rename.as_key() for rename in self.renames]


def _device_of(hass: HomeAssistant, entry: er.RegistryEntry) -> dr.DeviceEntry | None:
    """Return the device of an entity, if it has one."""
    if entry.device_id is None:
        return None
    return dr.async_get(hass).async_get(entry.device_id)


def _device_name(device: dr.DeviceEntry | None) -> str | None:
    """Return the name the person knows a device by."""
    if device is None:
        return None
    return device.name_by_user or device.name


@callback
def shown_name(hass: HomeAssistant, entry: er.RegistryEntry) -> str:
    """Return the name an entity is shown with now."""
    if (state := hass.states.get(entry.entity_id)) is not None:
        return state.name
    return er.async_get_legacy_friendly_name(hass, entry) or entry.entity_id


@callback
def _shown_with(hass: HomeAssistant, entry: er.RegistryEntry, name: str | None) -> str:
    """Return the name Home Assistant shows for the entity with this name stored.

    Worked out by Home Assistant's own code, on the entry as it would be.
    Storing a name clears the old full name an upgrade kept for the entity,
    so it is left out here too.
    """
    return er.async_get_legacy_friendly_name(
        hass, attr.evolve(entry, name=name, compat_name=None)
    )


def _after_device_name(asked: str, device_name: str) -> str | None:
    """Return a name without the device name in front, or None if it has none.

    "Kitchen sensor: Temperature" on the device "Kitchen sensor" is
    "Temperature". "Kitchen sensors" is not "s": a device name ends where a
    separator starts.
    """
    if asked[: len(device_name)].casefold() != device_name.casefold():
        return None

    rest = asked[len(device_name) :]
    if rest and rest[0] not in _SEPARATORS:
        return None
    return rest.lstrip(_SEPARATORS)


@callback
def plan_name(hass: HomeAssistant, rename: Rename, asked: str | None) -> None:
    """Work out the name to store for the name asked for, and what is shown.

    None, or the name the integration gives it, goes back to the
    integration's own: the name is cleared rather than copied, so it
    follows the integration again.
    """
    entry = rename.entry
    rename.set_name = True
    own = _shown_with(hass, entry, None)

    if asked is None or asked == own:
        rename.name = None
        rename.shown = own
        return

    device_name = _device_name(_device_of(hass, entry))
    name = asked
    if device_name and (rest := _after_device_name(asked, device_name)) is not None:
        name = rest

    rename.shown = _shown_with(hass, entry, name)
    # Only the entity's own part asked for, as the integration names it.
    rename.name = None if rename.shown == own else name
    if rename.shown != asked:
        rename.notes.append(
            f"Home Assistant puts the device name ({device_name}) in front of "
            f"the name of an entity on it, so it is shown as {rename.shown!r}. "
            "For another name in front, rename the device."
        )

    if rename.name is not None:
        _note_repeats(hass, rename, rename.name, device_name)


def _names(name: str, part: str) -> bool:
    """Return whether a name holds a part as whole words, in any case.

    "Kitchen" is in "Kitchen temperature", not in "Kitchenette lamp".
    """
    return (
        re.search(rf"(?<!\w){re.escape(part)}(?!\w)", name, re.IGNORECASE) is not None
    )


@callback
def _note_repeats(
    hass: HomeAssistant, rename: Rename, name: str, device_name: str | None
) -> None:
    """Note a stored name that holds the area or the device name.

    The naming guide says to leave both out. The rename still goes ahead:
    it is the person's name, and only a warning in the preview.
    """
    area_name = None
    if (area_id := _area_id_of(hass, rename.entry)) is not None and (
        area := ar.async_get(hass).async_get_area(area_id)
    ) is not None:
        area_name = area.name

    if area_name and _names(name, area_name):
        rename.repeats.append("area")
        rename.notes.append(
            f"The name holds the area ({area_name}), which Home Assistant "
            "shows already. Leave it out: the naming guide says why."
        )
    if device_name and _names(name, device_name):
        rename.repeats.append("device")
        rename.notes.append(
            f"The name holds the device name ({device_name}), which Home "
            "Assistant shows already. Leave it out: the naming guide says why."
        )


@callback
def _entity_id_taken(hass: HomeAssistant, entity_id: str) -> bool:
    """Return whether another entity has the entity ID, or a state holds it."""
    if er.async_get(hass).async_get(entity_id) is not None:
        return True
    return not hass.states.async_available(entity_id)


@callback
def _check_new_entity_id(
    hass: HomeAssistant, rename: Rename, new_entity_id: str, claimed: set[str]
) -> None:
    """Raise why an entity ID asked for cannot be had, if it cannot."""
    current = rename.entity_id
    if new_entity_id == current:
        return

    if not valid_entity_id(new_entity_id):
        msg = (
            f"{new_entity_id!r} is not an entity ID: a domain, a dot, and "
            "lowercase letters, digits and underscores, like 'light.kitchen'. "
            "Nothing was changed."
        )
        raise RenameError(msg)

    if split_entity_id(new_entity_id)[0] != split_entity_id(current)[0]:
        msg = (
            f"{new_entity_id} is in another domain than {current}. An entity "
            "keeps its domain. Nothing was changed."
        )
        raise RenameError(msg)

    if new_entity_id in claimed:
        msg = f"Two entities would get {new_entity_id}. Nothing was changed."
        raise RenameError(msg)

    if _entity_id_taken(hass, new_entity_id):
        msg = (
            f"{new_entity_id} is taken by another entity. Pick another, or "
            "rename that one first. Nothing was changed."
        )
        raise RenameError(msg)


@callback
def _derive_entity_id(hass: HomeAssistant, rename: Rename, claimed: set[str]) -> str:
    """Return the entity ID the shown name makes, made free the way Home Assistant does.

    Home Assistant's own: the name slugified, in the entity's domain, with
    _2, _3 behind it when that is taken. The ID it has now counts as free,
    so an entity already named this way keeps its ID.
    """
    shown = rename.shown if rename.set_name else rename.shown_now
    domain = split_entity_id(rename.entity_id)[0]
    return er.async_get(hass).async_get_available_entity_id(
        domain,
        shown or split_entity_id(rename.entity_id)[1],
        current_entity_id=rename.entity_id,
        reserved_entity_ids=claimed,
    )


@callback
def _entry_for(hass: HomeAssistant, entity_id: str) -> er.RegistryEntry:
    """Return the registry entry of an entity asked for, or raise why there is none."""
    if (entry := er.async_get(hass).async_get(entity_id)) is not None:
        return entry

    if hass.states.get(entity_id) is not None:
        msg = (
            f"{entity_id} has no unique ID, so Home Assistant cannot rename "
            "it: its name and entity ID come from where it is set up, like "
            "YAML. Change it there. Nothing was changed."
        )
    else:
        msg = f"There is no entity {entity_id}. Nothing was changed."
    raise RenameError(msg)


@callback
def plan_from_list(
    hass: HomeAssistant,
    renames: list[dict[str, Any]],
    *,
    entity_ids_too: bool,
) -> list[Rename]:
    """Return the renames of a list, or raise why the list cannot be done."""
    planned: list[Rename] = []
    seen: set[str] = set()

    for asked in renames:
        entity_id = asked["entity_id"].strip().lower()
        if entity_id in seen:
            msg = f"The list names {entity_id} twice. Nothing was changed."
            raise RenameError(msg)
        seen.add(entity_id)

        if "name" not in asked and "new_entity_id" not in asked:
            msg = (
                f"Nothing to do for {entity_id}: give a name, a new entity "
                "ID, or both. Nothing was changed."
            )
            raise RenameError(msg)

        entry = _entry_for(hass, entity_id)
        rename = Rename(entry=entry, shown_now=shown_name(hass, entry))
        if "name" in asked:
            name = asked["name"]
            if name is not None and not (name := " ".join(name.split())):
                msg = (
                    f"The name for {entity_id} is empty. Use null to go back "
                    "to the integration's own name. Nothing was changed."
                )
                raise RenameError(msg)
            plan_name(hass, rename, name)
        if (new_entity_id := asked.get("new_entity_id")) is not None:
            rename.new_entity_id = new_entity_id.strip()
        planned.append(rename)

    _plan_entity_ids(hass, planned, entity_ids_too=entity_ids_too)
    return planned


@callback
def _plan_entity_ids(
    hass: HomeAssistant, planned: list[Rename], *, entity_ids_too: bool
) -> None:
    """Check the entity IDs asked for, and derive the others when asked to.

    The ones asked for by the person first, so a derived one never takes
    what they picked.
    """
    claimed: set[str] = set()
    for rename in planned:
        if rename.new_entity_id is None:
            continue
        _check_new_entity_id(hass, rename, rename.new_entity_id, claimed)
        claimed.add(rename.new_entity_id)

    if not entity_ids_too:
        return

    for rename in planned:
        if rename.new_entity_id is None:
            rename.new_entity_id = _derive_entity_id(hass, rename, claimed)
            claimed.add(rename.new_entity_id)


def _format_fields(name_format: str) -> set[str]:
    """Return the placeholders a name format uses, or raise for an unknown one."""
    try:
        parsed = list(Formatter().parse(name_format))
    except ValueError as err:
        msg = (
            f"The name format {name_format!r} does not read: {err}. Write "
            "placeholders like {area} and {what}. Nothing was changed."
        )
        raise RenameError(msg) from err

    used = {field_name for _, field_name, _, _ in parsed if field_name is not None}
    if unknown := used - set(PLACEHOLDERS):
        msg = (
            f"The name format uses {', '.join(sorted(unknown))}, which is not "
            f"a placeholder. It can use: {', '.join(PLACEHOLDERS)}. Nothing "
            "was changed."
        )
        raise RenameError(msg)
    if not used:
        msg = (
            "The name format has no placeholder, so every entity would get "
            "the same name. Use a list of renames for that. Nothing was changed."
        )
        raise RenameError(msg)
    return used


@dataclass(frozen=True, slots=True)
class _Filter:
    """Which entities a rule is about. None is any."""

    area_id: str | None = None
    floor_id: str | None = None
    device_id: str | None = None
    domain: str | None = None
    label_id: str | None = None
    pattern: str | None = None


@callback
def _find_device_id(hass: HomeAssistant, value: str) -> str | None:
    """Return the ID of the device a rule names: by ID, or by name."""
    registry = dr.async_get(hass)
    if registry.async_get(value) is not None:
        return value

    folded = value.strip().casefold()
    found = [
        device.id
        for device in registry.devices.values()
        if folded
        in {(device.name_by_user or "").casefold(), (device.name or "").casefold()}
    ]
    if len(found) > 1:
        msg = (
            f"More than one device is called {value!r}. Use its device ID. "
            "Nothing was changed."
        )
        raise RenameError(msg)
    return found[0] if found else None


@callback
def _read_filter(hass: HomeAssistant, entities: dict[str, Any]) -> _Filter:
    """Return the filter of a rule, or raise for a place that is not there."""
    if not entities:
        msg = (
            "The rule says nothing about which entities: give an area, floor, "
            "device, domain, label or entity ID pattern. Nothing was changed."
        )
        raise RenameError(msg)

    found: dict[str, str | None] = {}
    for key, finder in (
        ("area", async_find_area_id),
        ("floor", async_find_floor_id),
        ("device", _find_device_id),
    ):
        if (value := entities.get(key)) is None:
            continue
        if (found_id := finder(hass, value)) is None:
            msg = f"There is no {key} {value!r}. Nothing was changed."
            raise RenameError(msg)
        found[key] = found_id

    label_id = None
    if (label := entities.get("label")) is not None:
        if (entry := async_find_label(hass, label)) is None:
            msg = f"There is no label {label!r}. Nothing was changed."
            raise RenameError(msg)
        label_id = entry.label_id

    return _Filter(
        area_id=found.get("area"),
        floor_id=found.get("floor"),
        device_id=found.get("device"),
        domain=entities.get("domain"),
        label_id=label_id,
        pattern=entities.get("entity_id"),
    )


@callback
def _area_id_of(hass: HomeAssistant, entry: er.RegistryEntry) -> str | None:
    """Return the area of an entity: its own, or else that of its device."""
    if entry.area_id is not None:
        return entry.area_id
    if (device := _device_of(hass, entry)) is None:
        return None
    return dr.async_get_effective_area_id(hass, device)


@callback
def _values_of(hass: HomeAssistant, entry: er.RegistryEntry) -> dict[str, str]:
    """Return what each placeholder is for one entity. Empty for what it has none of."""
    area = None
    if (area_id := _area_id_of(hass, entry)) is not None:
        area = ar.async_get(hass).async_get_area(area_id)
    floor = None
    if area is not None and area.floor_id is not None:
        floor = fr.async_get(hass).async_get_floor(area.floor_id)

    # Its own part as the integration names it, never the name set on it:
    # the same rule again gives the same name.
    what = entry.original_name_unprefixed
    if what is None:
        what = entry.original_name
    return {
        "area": area.name if area is not None else "",
        "floor": floor.name if floor is not None else "",
        "device": _device_name(_device_of(hass, entry)) or "",
        "what": what or "",
        "domain": entry.domain,
    }


@callback
def _in_place(hass: HomeAssistant, wanted: _Filter, entry: er.RegistryEntry) -> bool:
    """Return whether an entity is in the area and on the floor the rule names."""
    if wanted.area_id is None and wanted.floor_id is None:
        return True

    area_id = _area_id_of(hass, entry)
    if wanted.area_id is not None and area_id != wanted.area_id:
        return False
    if wanted.floor_id is None:
        return True
    area = ar.async_get(hass).async_get_area(area_id) if area_id else None
    return area is not None and area.floor_id == wanted.floor_id


@callback
def _matches(hass: HomeAssistant, wanted: _Filter, entry: er.RegistryEntry) -> bool:
    """Return whether an entity is one the rule is about."""
    return (
        (wanted.domain is None or entry.domain == wanted.domain)
        and (wanted.device_id is None or entry.device_id == wanted.device_id)
        and (wanted.label_id is None or wanted.label_id in entry.labels)
        and (wanted.pattern is None or fnmatchcase(entry.entity_id, wanted.pattern))
        and _in_place(hass, wanted, entry)
    )


@callback
def plan_from_rule(
    hass: HomeAssistant,
    rule: dict[str, Any],
    *,
    entity_ids_too: bool,
) -> tuple[list[Rename], list[JsonObjectType]]:
    """Return the renames a rule makes, and the entities it skips and why."""
    name_format: str = rule["name_format"]
    used = _format_fields(name_format)
    wanted = _read_filter(hass, rule["entities"])

    planned: list[Rename] = []
    skipped: list[JsonObjectType] = []
    entries = sorted(
        er.async_get(hass).entities.values(), key=lambda entry: entry.entity_id
    )
    for entry in entries:
        if not _matches(hass, wanted, entry):
            continue

        values = _values_of(hass, entry)
        if missing := sorted(key for key in used & _NEEDED if not values[key]):
            skipped.append(
                {
                    "entity_id": entry.entity_id,
                    "why": f"It has no {' and no '.join(missing)}.",
                }
            )
            continue

        asked = " ".join(name_format.format_map(values).split())
        rename = Rename(entry=entry, shown_now=shown_name(hass, entry))
        if not asked:
            skipped.append(
                {
                    "entity_id": entry.entity_id,
                    "why": "The format makes no name for it.",
                }
            )
            continue
        plan_name(hass, rename, asked)
        planned.append(rename)

    _plan_entity_ids(hass, planned, entity_ids_too=entity_ids_too)
    return planned, skipped


def finish_plan(planned: list[Rename], most: int) -> Plan:
    """Sort a plan into what changes and what is named so already.

    No more than `most` changes in one call. The rest is counted: once
    these are done, the same call again finds them unchanged and moves on.
    """
    plan = Plan()
    for rename in planned:
        if not rename.changes:
            plan.unchanged.append(rename)
        elif len(plan.renames) < most:
            plan.renames.append(rename)
        else:
            plan.left_for_next_call += 1

    by_shown: dict[str, list[str]] = {}
    for rename in plan.renames:
        if rename.set_name and rename.shown:
            by_shown.setdefault(rename.shown.casefold(), []).append(rename.entity_id)
    plan.warnings = [
        f"{', '.join(entity_ids)} would all be shown with the same name. Home "
        "Assistant allows that, but people, and voice assistants, cannot tell "
        "them apart by it."
        for entity_ids in by_shown.values()
        if len(entity_ids) > 1
    ]

    for repeated, what in (("area", "the area"), ("device", "the device name")):
        if entity_ids := [
            rename.entity_id for rename in plan.renames if repeated in rename.repeats
        ]:
            plan.warnings.append(
                f"The names of {', '.join(entity_ids)} would hold {what}, "
                "which the naming guide (spook__best_practices, topic "
                f"naming) says to leave out: {NAMING_GUIDE_WHY} A warning "
                "only: the renames go ahead when the person wants them so."
            )
    return plan


@dataclass(slots=True)
class References:
    """What an entity ID change does to the places that name the entity."""

    old: str
    new: str
    places: list[Place]
    follows: list[JsonObjectType]
    #: The places Home Assistant follows the rename in by itself.
    followed: frozenset[PlaceKey]
    not_looked_at: tuple[str, ...]

    @property
    def to_write(self) -> frozenset[PlaceKey]:
        """Return the places Spook changes: those shown as changing."""
        return to_change(self.places)

    @property
    def token(self) -> str:
        """Return the token of what was shown for this entity ID."""
        return confirm_token(self.places, "entity", self.old, self.new)

    def _sorted(self) -> tuple[list[JsonObjectType], list[JsonObjectType]]:
        """Return the places Spook updates, and those that break."""
        updated: list[JsonObjectType] = []
        breaks: list[JsonObjectType] = []
        for place in self.places:
            if place.status in ("would_change", "changed"):
                updated.append(place.as_dict())
            else:
                breaks.append(place.as_dict())
        return updated, breaks

    def as_dict(self, limit: int) -> JsonObjectType:
        """Return the places, sorted by what happens to them, cut at the limit."""
        updated, breaks = self._sorted()
        return {
            "totals": {
                "spook_updates": len(updated),
                "breaks": len(breaks),
                "follows": len(self.follows),
            },
            "spook_updates": updated[:limit],
            "breaks": breaks[:limit],
            "follows": self.follows[:limit],
        }

    def longest_list(self) -> list[JsonObjectType]:
        """Return the longest list it hands over."""
        updated, breaks = self._sorted()
        return max(updated, breaks, self.follows, key=len)


async def async_references(
    hass: HomeAssistant, old: str, new: str, *, context: Context
) -> References:
    """Return the places naming an entity ID, and what its rename does to each.

    Worked out by `spook__replace_reference`'s own code, changing nothing.
    What Home Assistant follows by itself on a rename, like an area's
    sensor, or a helper whose source it rewrites, is listed as following,
    and never written: two writers of one place is one too many.
    """
    follows: list[JsonObjectType] = []
    not_sure: dict[PlaceKey, str] = {}
    breaks: set[PlaceKey] = set()
    if (impact := await async_entity_rename_impact(hass, old)) is not None:
        follows = impact.places["follows"]
        not_sure = {
            (str(row["kind"]), str(row["id"])): str(row["why"])
            for row in impact.places["not_sure"]
        }
        breaks = {(str(row["kind"]), str(row["id"])) for row in impact.places["breaks"]}

    # A place can follow for one reference and break for another: an
    # automation that runs a script as its action keeps running it, but a
    # condition on the script's entity ID breaks. Only what follows for
    # every reference in it is Home Assistant's to take along.
    followed = frozenset(
        key
        for row in follows
        if (key := (str(row["kind"]), str(row["id"]))) not in breaks
    )

    replacement = await async_replace_reference(
        hass, Replacing("entity", old, new), act=False, context=context
    )

    places: list[Place] = []
    by_registry_id = _BY_REGISTRY_ID.format(old=old)
    for place in replacement.places:
        key = (place.kind, place.id)
        if _followed(key, followed):
            continue
        if place.why == by_registry_id:
            place.why = _KEPT_BY_REGISTRY_ID
        elif place.status == "left_alone" and key in not_sure:
            place.why = not_sure[key]
        places.append(place)

    return References(
        old=old,
        new=new,
        places=places,
        follows=follows,
        followed=followed,
        not_looked_at=replacement.not_looked_at,
    )


def _followed(key: PlaceKey, followed: frozenset[PlaceKey]) -> bool:
    """Return whether Home Assistant follows a rename in this place itself.

    It rewrites an area's temperature and humidity sensor on a rename.
    """
    return key in followed or key[0] == "area_registry"


async def async_update_references(
    hass: HomeAssistant,
    shown: References,
    *,
    context: Context,
    renamed: dict[str, str],
) -> JsonObjectType:
    """Swap the renamed entity ID in the places the preview showed changing.

    After the rename, so each place is read and written as it is right
    then. One found besides, that the person never saw, is left alone.
    A place is known by its entity ID, so one renamed in the same batch,
    like the automation that switches a renamed light, is looked for under
    its new one: `renamed` maps the old entity IDs to the new.
    """

    def now(keys: frozenset[PlaceKey]) -> frozenset[PlaceKey]:
        return frozenset((kind, renamed.get(id_, id_)) for kind, id_ in keys)

    followed = now(shown.followed)
    replacement = await async_replace_reference(
        hass,
        Replacing("entity", shown.old, shown.new),
        act=True,
        context=context,
        only=now(shown.to_write),
    )
    places = [
        place
        for place in replacement.places
        if not _followed((place.kind, place.id), followed)
    ]
    return {
        "old_entity_id": shown.old,
        "entity_id": shown.new,
        **places_data(places, len(places)),
    }


def plan_token(plan: Plan, references: list[References]) -> str:
    """Return the confirm token of a plan: every rename, and every place it reaches."""
    return fingerprint(
        [plan.key(), [[ref.old, ref.new, ref.token] for ref in references]]
    )


@callback
def apply_rename(hass: HomeAssistant, rename: Rename) -> JsonObjectType:
    """Rename one entity in the registry, and say how it went.

    The rename log, and Spook's other followers of the registry, pick an
    entity ID change up from the registry's own event.
    """
    changes: dict[str, Any] = {}
    if rename.set_name and rename.name != rename.entry.name:
        changes["name"] = rename.name
    if rename.new_entity_id is not None and rename.new_entity_id != rename.entity_id:
        changes["new_entity_id"] = rename.new_entity_id

    row: JsonObjectType = {"entity_id": rename.entity_id}
    try:
        entry = er.async_get(hass).async_update_entity(rename.entity_id, **changes)
    except ValueError as err:
        row["status"] = "failed"
        row["why"] = f"Home Assistant did not take it: {err}"
        return row

    row["status"] = "renamed"
    if entry.entity_id != rename.entity_id:
        row["old_entity_id"] = rename.entity_id
        row["entity_id"] = entry.entity_id
    if "name" in changes:
        row["shown"] = _shown_with(hass, entry, entry.name)
    return row
