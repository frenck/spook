"""Spook - Your homie. One thing in the house, with everything around it.

What the tools about one thing share: finding which thing a model means,
from an ID or a name, and telling what is around it. Its device, its area
and floor, its labels, its integration, where it is used, and what Spook
found wrong with it or with what points at it.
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
from homeassistant.helpers.normalized_name_base_registry import normalize_name

from ..base.core_compat import async_get_child_devices, async_get_device_entries
from ..issues.exclusions import IssueOwner, async_get_issue_owners
from ..issues.tools import async_ghost, kind as issue_kind
from .outside import async_outside

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant, State
    from homeassistant.util.json import JsonObjectType

    from ..issues.tools import IssueStrings

type ThingKind = Literal["entity", "device", "area", "floor", "label"]

THING_KINDS: Final[tuple[ThingKind, ...]] = (
    "entity",
    "device",
    "area",
    "floor",
    "label",
)

# The domains whose entities are edited in an editor of their own, by the
# unique ID they were made with.
_EDITORS: Final = frozenset({"automation", "script", "scene"})


@dataclass(frozen=True, slots=True)
class Thing:
    """One thing in the house, by its kind and the ID it is kept under."""

    kind: ThingKind
    id: str


class ThingNotFoundError(Exception):
    """No thing, or more than one, goes by what was asked for."""


class NothingFoundError(ThingNotFoundError):
    """Nothing at all goes by what was asked for, as opposed to more than one."""


@callback
def _by_id(hass: HomeAssistant, kind: ThingKind, reference: str) -> Thing | None:
    """Return the thing of this kind with this ID, if there is one."""
    found: bool
    if kind == "entity":
        found = valid_entity_id(reference) and (
            hass.states.get(reference) is not None
            or er.async_get(hass).async_get(reference) is not None
        )
    elif kind == "device":
        found = dr.async_get(hass).async_get(reference) is not None
    elif kind == "area":
        found = ar.async_get(hass).async_get_area(reference) is not None
    elif kind == "floor":
        found = fr.async_get(hass).async_get_floor(reference) is not None
    else:
        found = lr.async_get(hass).async_get_label(reference) is not None

    return Thing(kind, reference) if found else None


@callback
def _by_name(
    hass: HomeAssistant, kinds: tuple[ThingKind, ...], name: str
) -> list[tuple[Thing, str]]:
    """Return what goes by this name, or by this alias, with its name.

    The way Home Assistant finds an area, floor or label by name: in any
    case and spacing. A device by the name somebody gave it, or else the one
    its integration did, child devices included. Not an entity: two of them
    sharing a friendly name is ordinary, and spook__search is the tool for
    finding one.
    """
    wanted = normalize_name(name)

    def _named(names: tuple[str | None, ...]) -> bool:
        return any(normalize_name(each) == wanted for each in names if each)

    found: list[tuple[Thing, str]] = []
    if "device" in kinds:
        device_registry = dr.async_get(hass)
        found.extend(
            (Thing("device", device.id), device.name_by_user or device.name or "")
            for device in (
                *async_get_device_entries(device_registry),
                *async_get_child_devices(device_registry),
            )
            if _named((device.name_by_user, device.name))
        )
    if "area" in kinds:
        found.extend(
            (Thing("area", area.id), area.name)
            for area in ar.async_get(hass).async_list_areas()
            if _named((area.name, *area.aliases))
        )
    if "floor" in kinds:
        found.extend(
            (Thing("floor", floor.floor_id), floor.name)
            for floor in fr.async_get(hass).async_list_floors()
            if _named((floor.name, *floor.aliases))
        )
    if "label" in kinds:
        found.extend(
            (Thing("label", label.label_id), label.name)
            for label in lr.async_get(hass).async_list_labels()
            if _named((label.name,))
        )

    return found


@callback
def async_find_thing(
    hass: HomeAssistant, reference: str, kind: ThingKind | None = None
) -> Thing:
    """Return the one thing a reference points at, by ID first, then by name.

    Only an ID as written is an ID for sure. Without one, an area and a label
    can share an ID, and then which one is meant is not for Spook to pick.
    An ID only in another case, `Kitchen` for the area `kitchen`, is no
    better than a name: a device can be called Kitchen too. Not for a
    device: its ID is matched in its own case only, the way Home Assistant
    looks one up.

    Raises `ThingNotFoundError`, saying why, when no thing or more than one
    goes by it.
    """
    kinds = (kind,) if kind is not None else THING_KINDS

    by_id = _by_ids(hass, kinds, reference)
    if len(by_id) == 1:
        return by_id.pop()

    if len(by_id) > 1:
        kinds_found = " and ".join(sorted(thing.kind for thing in by_id))
        msg = (
            f"{reference!r} is the ID of more than one thing: {kinds_found}. "
            "Ask again with the kind of thing that is meant."
        )
        raise ThingNotFoundError(msg)

    kinds_in_any_case = tuple(each for each in kinds if each != "device")
    by_another_case = (
        _by_ids(hass, kinds_in_any_case, reference.lower())
        if reference.lower() != reference
        else set()
    )
    named = dict(_by_name(hass, kinds, reference))
    found = by_another_case | set(named)
    if len(found) == 1:
        return found.pop()

    if len(found) > 1:
        listed = "; ".join(
            f"{thing.kind} {thing.id!r}"
            + (f" ({named[thing]})" if thing in named else "")
            for thing in sorted(found, key=lambda thing: (thing.kind, thing.id))
        )
        msg = (
            f"More than one thing goes by {reference!r}: {listed}. Ask again "
            "with the ID of the one that is meant."
        )
        raise ThingNotFoundError(msg)

    msg = (
        f"Nothing in this house has the ID or the name {reference!r}. Use "
        "spook__search to find what is meant."
    )
    raise NothingFoundError(msg)


@callback
def _by_ids(
    hass: HomeAssistant, kinds: tuple[ThingKind, ...], reference: str
) -> set[Thing]:
    """Return every thing of these kinds with exactly this ID."""
    return {
        thing
        for each_kind in kinds
        if (thing := _by_id(hass, each_kind, reference)) is not None
    }


# Rows, the same way for every thing that points at another.


@callback
def area_row(hass: HomeAssistant, area_id: str | None) -> JsonObjectType | None:
    """Return an area by ID and name, or None for none or one that is gone."""
    if area_id is None or (area := ar.async_get(hass).async_get_area(area_id)) is None:
        return None
    return {"area_id": area.id, "name": area.name}


@callback
def floor_row(hass: HomeAssistant, floor_id: str | None) -> JsonObjectType | None:
    """Return a floor by ID and name, or None for none or one that is gone."""
    if (
        floor_id is None
        or (floor := fr.async_get(hass).async_get_floor(floor_id)) is None
    ):
        return None
    return {"floor_id": floor.floor_id, "name": floor.name}


@callback
def label_rows(hass: HomeAssistant, label_ids: set[str]) -> list[JsonObjectType]:
    """Return labels by ID and name, sorted, leaving out any that are gone."""
    registry = lr.async_get(hass)
    return [
        {"label_id": label.label_id, "name": label.name}
        for label_id in sorted(label_ids)
        if (label := registry.async_get_label(label_id)) is not None
    ]


@callback
def config_entry_row(entry: ConfigEntry) -> JsonObjectType:
    """Return a config entry, with whether it is set up."""
    row: JsonObjectType = {
        "entry_id": entry.entry_id,
        "domain": entry.domain,
        "title": entry.title,
        "state": entry.state.value,
    }
    if entry.disabled_by is not None:
        row["disabled_by"] = entry.disabled_by.value
    return row


@callback
def _placed(
    hass: HomeAssistant, area_id: str | None, *, inherited: bool
) -> JsonObjectType:
    """Return where something is: its area, and the floor that area is on."""
    placed: JsonObjectType = {}
    if (area := area_row(hass, area_id)) is not None:
        if inherited:
            area["from_device"] = True
        placed["area"] = area

        area_entry = ar.async_get(hass).async_get_area(area_id or "")
        if (
            area_entry is not None
            and (floor := floor_row(hass, area_entry.floor_id)) is not None
        ):
            placed["floor"] = floor

    return placed


# Describing.


def _state_row(state: State) -> JsonObjectType:
    """Return a state, with its unit, and whether it is only a stand-in."""
    row: JsonObjectType = {
        "state": state.state,
        "last_changed": state.last_changed.isoformat(),
    }
    if (unit := state.attributes.get("unit_of_measurement")) is not None:
        row["unit"] = unit

    # Restored is the last state Home Assistant put back for an entity that
    # nothing set up in this run.
    if state.attributes.get("restored"):
        row["restored"] = True

    return row


@callback
def _registry_settings(hass: HomeAssistant, entry: er.RegistryEntry) -> JsonObjectType:
    """Return what somebody set on an entity: only what is set at all."""
    settings: JsonObjectType = {}
    if labels := label_rows(hass, entry.labels):
        settings["labels"] = labels

    # Home Assistant keeps a marker among the aliases where the name of the
    # entity itself goes, which is no alias anybody typed.
    if aliases := sorted(alias for alias in entry.aliases if isinstance(alias, str)):
        settings["aliases"] = aliases

    for setting in ("disabled_by", "hidden_by", "entity_category"):
        if (value := getattr(entry, setting)) is not None:
            settings[setting] = value.value

    return settings


@callback
def async_describe_entity(hass: HomeAssistant, entity_id: str) -> JsonObjectType:
    """Return an entity, with its state, device, area, labels and integration.

    Its area is its own, or else that of its device, the way Home Assistant
    places it. Said which, because moving the device moves only the second.
    """
    entry = er.async_get(hass).async_get(entity_id)
    state = hass.states.get(entity_id)

    described: JsonObjectType = {"kind": "entity", "entity_id": entity_id}
    if state is not None:
        described["name"] = state.name
    elif entry is not None:
        described["name"] = entry.name or entry.original_name or entity_id

    described["state"] = None if state is None else _state_row(state)

    if entry is None:
        # Set up without a unique ID: Home Assistant keeps nothing about it
        # but its state, not even which integration made it. The domain is
        # no answer: a REST sensor from YAML is in `sensor`.
        described["in_entity_registry"] = False
        return described

    described["integration"] = entry.platform
    if entry.config_entry_id is not None and (
        config_entry := hass.config_entries.async_get_entry(entry.config_entry_id)
    ):
        described["config_entry"] = config_entry_row(config_entry)

    device = (
        None
        if entry.device_id is None
        else dr.async_get(hass).async_get(entry.device_id)
    )
    if device is not None:
        described["device"] = {
            "device_id": device.id,
            "name": device.name_by_user or device.name,
        }

    # The way Home Assistant places it: its own area, or else that of its
    # device, which a child device has from its parent unless it has one.
    described.update(
        _placed(
            hass,
            er.async_get_effective_area_id(hass, entry),
            inherited=entry.area_id is None and device is not None,
        )
    )
    described.update(_registry_settings(hass, entry))

    domain = split_entity_id(entity_id)[0]
    if domain in _EDITORS and entry.platform == domain:
        described["edit_url"] = f"/config/{domain}/edit/{entry.unique_id}"

    return described


@callback
def async_describe_device(
    hass: HomeAssistant, device_id: str, limit: int
) -> JsonObjectType:
    """Return a device, with its integration, area, labels and entities.

    A child device has no manufacturer or model of its own: it says which
    device it is part of instead. Without an area of its own, it is where
    that device is.
    """
    device_registry = dr.async_get(hass)
    device = device_registry.async_get(device_id)
    if device is None:
        return {"kind": "device", "device_id": device_id}

    described: JsonObjectType = {
        "kind": "device",
        "device_id": device.id,
        "name": device.name_by_user or device.name,
    }

    if isinstance(device, dr.ChildDeviceEntry):
        parent = device_registry.async_get(device.parent_device_id)
        described["part_of"] = {
            "device_id": device.parent_device_id,
            "name": None if parent is None else parent.name_by_user or parent.name,
        }
    else:
        described["manufacturer"] = device.manufacturer
        described["model"] = device.model

    if config_entry := hass.config_entries.async_get_entry(device.config_entry_id):
        described["config_entry"] = config_entry_row(config_entry)

    described.update(
        _placed(
            hass,
            dr.async_get_effective_area_id(hass, device),
            inherited=(
                isinstance(device, dr.ChildDeviceEntry) and device.area_id is None
            ),
        )
    )
    if labels := label_rows(hass, device.labels):
        described["labels"] = labels
    if device.disabled_by is not None:
        described["disabled_by"] = device.disabled_by.value

    entities = sorted(
        er.async_entries_for_device(
            er.async_get(hass), device.id, include_disabled_entities=True
        ),
        key=lambda entry: entry.entity_id,
    )
    described["entities"] = {
        "total": len(entities),
        "rows": [_entity_row(hass, entry) for entry in entities[:limit]],
    }
    return described


@callback
def _entity_row(hass: HomeAssistant, entry: er.RegistryEntry) -> JsonObjectType:
    """Return an entity in a list: its ID and its state, or why it has none."""
    row: JsonObjectType = {"entity_id": entry.entity_id}
    if entry.disabled_by is not None:
        row["disabled_by"] = entry.disabled_by.value
    elif (state := hass.states.get(entry.entity_id)) is not None:
        row["state"] = state.state
    return row


@callback
def _in_area(hass: HomeAssistant, area_id: str) -> tuple[list[str], list[str]]:
    """Return the devices and the entities in an area, by ID.

    An entity without an area of its own is where its device is, and a
    child device without one is where its parent is. Home Assistant's own
    list of the devices in an area has those children already.
    """
    devices = sorted(
        device.id for device in dr.async_entries_for_area(dr.async_get(hass), area_id)
    )
    entities = sorted(
        entry.entity_id
        for entry in er.async_get(hass).entities.values()
        if er.async_get_effective_area_id(hass, entry) == area_id
    )
    return devices, entities


@callback
def async_describe_area(
    hass: HomeAssistant, area_id: str, limit: int
) -> JsonObjectType:
    """Return an area, with its floor, labels, and what is in it."""
    area = ar.async_get(hass).async_get_area(area_id)
    if area is None:
        return {"kind": "area", "area_id": area_id}

    described: JsonObjectType = {"kind": "area", "area_id": area.id, "name": area.name}
    if aliases := sorted(alias for alias in area.aliases if alias):
        described["aliases"] = aliases
    if (floor := floor_row(hass, area.floor_id)) is not None:
        described["floor"] = floor
    described.update(async_outside(hass).area_fields(area.id, area.floor_id))
    if labels := label_rows(hass, area.labels):
        described["labels"] = labels

    # Both on the area since 2024.4, read without asking for them: what an
    # older registry entry lacks is nothing to report.
    for sensor in ("temperature_entity_id", "humidity_entity_id"):
        if (entity_id := getattr(area, sensor, None)) is not None:
            described[sensor] = entity_id

    devices, entities = _in_area(hass, area.id)
    device_registry = dr.async_get(hass)
    described["devices"] = {
        "total": len(devices),
        "rows": [
            {"device_id": device_id, "name": device.name_by_user or device.name}
            for device_id in devices[:limit]
            if (device := device_registry.async_get(device_id)) is not None
        ],
    }
    described["entities"] = {"total": len(entities), "entity_ids": entities[:limit]}
    return described


@callback
def async_describe_floor(
    hass: HomeAssistant, floor_id: str, limit: int
) -> JsonObjectType:
    """Return a floor, with the areas on it."""
    floor = fr.async_get(hass).async_get_floor(floor_id)
    if floor is None:
        return {"kind": "floor", "floor_id": floor_id}

    described: JsonObjectType = {
        "kind": "floor",
        "floor_id": floor.floor_id,
        "name": floor.name,
        "level": floor.level,
        "outside": async_outside(hass).floor_is_outside(floor.floor_id),
    }
    if aliases := sorted(alias for alias in floor.aliases if alias):
        described["aliases"] = aliases

    areas = sorted(
        (
            area
            for area in ar.async_get(hass).async_list_areas()
            if area.floor_id == floor.floor_id
        ),
        key=lambda area: area.name.casefold(),
    )
    described["areas"] = {
        "total": len(areas),
        "rows": [{"area_id": area.id, "name": area.name} for area in areas[:limit]],
    }
    return described


@callback
def async_describe_label(
    hass: HomeAssistant, label_id: str, limit: int
) -> JsonObjectType:
    """Return a label, with what carries it."""
    label = lr.async_get(hass).async_get_label(label_id)
    if label is None:
        return {"kind": "label", "label_id": label_id}

    described: JsonObjectType = {
        "kind": "label",
        "label_id": label.label_id,
        "name": label.name,
    }
    if label.description:
        described["description"] = label.description

    areas = sorted(
        area.id
        for area in ar.async_get(hass).async_list_areas()
        if label.label_id in area.labels
    )
    devices = sorted(
        device.id
        for device in dr.async_entries_for_label(dr.async_get(hass), label.label_id)
    )
    entities = sorted(
        entry.entity_id
        for entry in er.async_entries_for_label(er.async_get(hass), label.label_id)
    )
    described["carried_by"] = {
        "areas": {"total": len(areas), "area_ids": areas[:limit]},
        "devices": {"total": len(devices), "device_ids": devices[:limit]},
        "entities": {"total": len(entities), "entity_ids": entities[:limit]},
    }
    return described


# Spook's issues.


# The repairs whose findings are an area, a floor, a label or a device, as
# written, by the kind of thing they find.
_FINDING_REPAIRS: Final[dict[ThingKind, tuple[str, ...]]] = {
    "area": ("_unknown_area_references",),
    "floor": ("_unknown_floor_references",),
    "label": ("_unknown_label_references",),
    "device": ("_unknown_device_references", "_split_device_references"),
}


def _finding_names_entity(finding: str, ids: set[str]) -> bool:
    """Return whether a finding is about one of the IDs of an entity.

    The entity ID or registry ID itself, or one of the ways the attribute
    and state repairs write a finding down (`repairs.finding_reference`):
    `light.bedside:brightnesss`, or `light.bedside[effect]:"x"`. The
    template repairs write ` (disabled)` after some.
    """
    return any(
        finding == entity
        or (finding.startswith(entity) and finding[len(entity)] in ":[ ")
        for entity in ids
    )


@callback
def _async_role(
    hass: HomeAssistant, thing: Thing, owner: IssueOwner, kind_of_issue: str
) -> str | None:
    """Return how an issue is about the thing: about it, naming it, or None.

    On the kind of thing too, not only the ID: an area and a label can both
    be `garden`. A helper's issues are often filed on its config entry,
    which is about the helper all the same.
    """
    if thing.kind == "entity":
        entry = er.async_get(hass).async_get(thing.id)
        ids = {thing.id} if entry is None else {thing.id, entry.id}
        owners = {("entity", thing.id)}
        if entry is not None and entry.config_entry_id is not None:
            owners.add(("config_entry", entry.config_entry_id))

        if (owner.kind, owner.thing_id) in owners:
            return "about_it"
        if any(_finding_names_entity(finding, ids) for finding in owner.findings):
            return "names_it"
        return None

    if (owner.kind, owner.thing_id) == (thing.kind, thing.id):
        return "about_it"
    if thing.id in owner.findings and any(
        repair in kind_of_issue for repair in _FINDING_REPAIRS.get(thing.kind, ())
    ):
        return "names_it"
    return None


@callback
def async_issues_about(
    hass: HomeAssistant, thing: Thing, strings: IssueStrings
) -> list[JsonObjectType]:
    """Return Spook's open issues about a thing, newest first.

    An issue is about a thing when it was filed on it, like an automation
    with references to entities that are gone. It names it when it found it
    in something else, like that automation naming an attribute this entity
    never has. Only issues that are up, the way spook__list_ghosts lists
    them, ignored ones included and said so.
    """
    found = []
    for issue_id, owner in async_get_issue_owners(hass).items():
        if (issue := async_ghost(hass, issue_id)) is None:
            continue

        kind_of_issue = issue_kind(issue)
        if (role := _async_role(hass, thing, owner, kind_of_issue)) is None:
            continue

        found.append(
            (
                issue.created,
                {
                    "issue_id": issue.issue_id,
                    "kind": kind_of_issue,
                    "title": strings.title(issue),
                    "role": role,
                    "ignored": issue.dismissed_version is not None,
                },
            )
        )

    found.sort(key=lambda each: each[0], reverse=True)
    return [row for _, row in found]
