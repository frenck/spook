"""Spook - Your homie."""

from __future__ import annotations

from collections import Counter
import re
from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.const import ATTR_ENTITY_ID
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
    floor_registry as fr,
    label_registry as lr,
)
from homeassistant.helpers.llm import ToolResult

from ....core_compat import (
    async_get_child_devices,
    async_get_device_entries,
    async_is_child_device,
)
from ....guide import async_guide
from ....llm_tools import DEFAULT_LIMIT, MAX_LIMIT, READ_ONLY, AbstractSpookTool

if TYPE_CHECKING:
    from collections.abc import Iterable

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

# The kinds of findings, problems first. Moving an entity away from its
# device is often on purpose, so that one is only told, last.
NAME_REPEATS: Final = "name_repeats"
EMPTY_FLOOR: Final = "empty_floor"
EMPTY_AREA: Final = "empty_area"
DEVICE_WITHOUT_AREA: Final = "device_without_area"
LABEL_COPIES: Final = "label_copies"
ENTITY_IN_OTHER_AREA: Final = "entity_in_other_area"
KINDS: Final = (
    NAME_REPEATS,
    EMPTY_FLOOR,
    EMPTY_AREA,
    DEVICE_WITHOUT_AREA,
    LABEL_COPIES,
    ENTITY_IN_OTHER_AREA,
)
_INFO_KINDS: Final = frozenset({ENTITY_IN_OTHER_AREA})

# The lines of the guide the findings come from, by the words each starts
# with: the guide is written by hand, and a line has no ID of its own. A
# test holds each to exactly one line, so an edit there cannot lose one.
GUIDE_LINES: Final = {
    "naming/entity_name": ("naming", "Name an entity for what it is"),
    "organizing/area_name": ("organizing", "Name an area for the room"),
    "organizing/places": ("organizing", "Put a device in the area it is in"),
    "organizing/areas": ("organizing", "Read the areas there are"),
    "organizing/labels": ("organizing", "Make labels for what things do"),
}

# The tools that fix a finding. Spook has none for areas, floors, labels or
# names, Home Assistant does.
_UPDATE_ENTITY: Final = "config__update_entity_settings"
_UPDATE_DEVICE: Final = "config__update_device_settings"
_UPDATE_AREA: Final = "config__update_area_settings"
_DELETE_AREA: Final = "config__delete_area"
_DELETE_FLOOR: Final = "config__delete_floor"
_DELETE_LABEL: Final = "config__delete_label"
_FIND_USAGES: Final = "spook__find_usages"

# Phones, tablets and watches go where their person goes. A room would be
# wrong half of the day.
_PORTABLE_INTEGRATIONS: Final = frozenset({"mobile_app"})

LEFT_OUT_WHY: Final = {
    "service": (
        "A service device is an integration, an app or an online service, "
        "not a thing in a room."
    ),
    "portable": (
        "A phone, tablet or watch of the companion app moves with its person."
    ),
    "disabled": "A disabled device is not in use.",
}

_WORD: Final = re.compile(r"\w+")


def _words(name: str | None) -> tuple[str, ...]:
    """Return the words of a name, in lower case, for comparing names."""
    return tuple(_WORD.findall((name or "").casefold()))


def _repeats(name: tuple[str, ...], part: tuple[str, ...]) -> bool:
    """Return whether the words of a part come back, together, in a name.

    By whole words: "Hallway light" does not repeat the area "Hall".
    """
    if not part or len(part) > len(name):
        return False
    return any(
        name[start : start + len(part)] == part
        for start in range(len(name) - len(part) + 1)
    )


def _device_name(device: dr.DeviceEntry) -> str:
    """Return the name a device shows."""
    return device.name_by_user or device.name or ""


def _chosen_entity_name(
    entry: er.RegistryEntry, *, has_device: bool
) -> tuple[str, ...] | None:
    """Return the words of the name a person chose for an entity, or None.

    A name set in the registry is the person's, unless it is the one the
    integration gives anyway. An entity on a device without a name set goes
    by what the integration calls it, translated or not: nobody chose that,
    so there is nothing to tell them. An entity without a device, like a
    scene, a script or a helper, is named in its own settings, by the person.
    """
    if entry.name is not None:
        if entry.original_name is not None and (
            entry.name.casefold() == entry.original_name.casefold()
        ):
            return None
        return _words(entry.name)
    if has_device:
        return None
    return _words(entry.original_name)


def _chosen_device_name(device: dr.DeviceEntry) -> tuple[str, ...] | None:
    """Return the words of the name a person gave a device, or None.

    The name the integration gives a device is its own, often what the
    device calls itself. Only a name set in Home Assistant is told about.
    """
    if device.name_by_user is None or device.name_by_user == device.name:
        return None
    return _words(device.name_by_user)


class House:
    """The registries, read once, with the questions the checks ask of them."""

    def __init__(self, hass: HomeAssistant) -> None:
        """Read the registries."""
        self.hass = hass
        self.floors = fr.async_get(hass)
        self.areas = ar.async_get(hass)
        self.labels = lr.async_get(hass)
        self.entities = [
            entry
            for entry in er.async_get(hass).entities.values()
            if entry.disabled_by is None
        ]

        device_registry = dr.async_get(hass)
        self.devices = [
            *async_get_device_entries(device_registry),
            *async_get_child_devices(device_registry),
        ]
        self.devices_by_id = {device.id: device for device in self.devices}

    def area_of_device(self, device: dr.DeviceEntry) -> str | None:
        """Return the area a device is in, also through its parent."""
        return dr.async_get_effective_area_id(self.hass, device)

    def area_name(self, area_id: str | None) -> str | None:
        """Return the name of an area, or None."""
        if area_id is None or (area := self.areas.async_get_area(area_id)) is None:
            return None
        return area.name

    def entity_name(self, entry: er.RegistryEntry) -> str:
        """Return the name an entity shows, the way the person sees it."""
        if (state := self.hass.states.get(entry.entity_id)) is not None:
            return state.name
        return er.async_get_full_entity_name(self.hass, entry) or entry.entity_id

    def maker_of(self, device: dr.DeviceEntry) -> dr.DeviceEntry:
        """Return the device that holds the maker, model and integration.

        A child device has none of those of its own: they are its parent's.
        Asking it for them anyway gets a warning.
        """
        if async_is_child_device(device) and (
            parent := self.devices_by_id.get(device.parent_device_id)
        ):
            return parent
        return device

    def why_left_out(self, device: dr.DeviceEntry) -> str | None:
        """Return why a device needs no area, or None when it does."""
        if device.disabled_by is not None:
            return "disabled"

        maker = self.maker_of(device)
        if async_is_child_device(maker):
            return None
        if maker.entry_type is dr.DeviceEntryType.SERVICE:
            return "service"

        config_entry = (
            self.hass.config_entries.async_get_entry(maker.config_entry_id)
            if maker.config_entry_id
            else None
        )
        if config_entry and config_entry.domain in _PORTABLE_INTEGRATIONS:
            return "portable"
        return None


def _finding(kind: str, guide: list[str], fix: list[str], **row: Any) -> JsonObjectType:
    """Return a finding, with the lines of the guide it comes from."""
    return {
        "kind": kind,
        "level": "info" if kind in _INFO_KINDS else "problem",
        **row,
        "guide": guide,
        "fix": fix,
    }


def _entity_names(house: House) -> list[JsonObjectType]:
    """Return the entities whose name, chosen by a person, repeats device or area."""
    findings: list[JsonObjectType] = []
    for entry in house.entities:
        device = house.devices_by_id.get(entry.device_id or "")
        if (own := _chosen_entity_name(entry, has_device=device is not None)) is None:
            continue

        device_name = _device_name(device) if device is not None else None
        area_name = house.area_name(er.async_get_effective_area_id(house.hass, entry))

        repeats: list[str] = []
        guide: list[str] = []
        if _repeats(own, _words(area_name)):
            repeats.append("area")
            guide.append("organizing/area_name")
        if _repeats(own, _words(device_name)):
            repeats.append("device")
            guide.append("naming/entity_name")
        if not repeats:
            continue

        findings.append(
            _finding(
                NAME_REPEATS,
                guide,
                [_UPDATE_ENTITY],
                **{ATTR_ENTITY_ID: entry.entity_id},
                name=house.entity_name(entry),
                repeats=repeats,
                area=area_name,
                device=device_name,
            )
        )
    return findings


def _device_names(house: House) -> list[JsonObjectType]:
    """Return the devices whose name, given by a person, repeats their area."""
    findings: list[JsonObjectType] = []
    for device in house.devices:
        if device.disabled_by is not None:
            continue
        if (chosen := _chosen_device_name(device)) is None:
            continue

        area_name = house.area_name(house.area_of_device(device))
        if not _repeats(chosen, _words(area_name)):
            continue

        findings.append(
            _finding(
                NAME_REPEATS,
                ["organizing/area_name"],
                [_UPDATE_DEVICE],
                device_id=device.id,
                name=_device_name(device),
                repeats=["area"],
                area=area_name,
            )
        )
    return findings


def _empty_places(house: House) -> list[JsonObjectType]:
    """Return the floors without areas, and the areas with nothing in them."""
    findings: list[JsonObjectType] = []

    floors_in_use = {area.floor_id for area in house.areas.async_list_areas()}
    findings.extend(
        _finding(
            EMPTY_FLOOR,
            ["organizing/places"],
            [_UPDATE_AREA, _DELETE_FLOOR],
            floor_id=floor.floor_id,
            name=floor.name,
        )
        for floor in house.floors.async_list_floors()
        if floor.floor_id not in floors_in_use
    )

    # What is in an area: a device, also one there through its parent, and
    # an entity placed there on its own. Disabled things are there too.
    areas_in_use = {house.area_of_device(device) for device in house.devices}
    areas_in_use.update(
        entry.area_id for entry in er.async_get(house.hass).entities.values()
    )
    findings.extend(
        _finding(
            EMPTY_AREA,
            ["organizing/areas"],
            [_UPDATE_DEVICE, _UPDATE_ENTITY, _DELETE_AREA],
            area_id=area.id,
            name=area.name,
        )
        for area in house.areas.async_list_areas()
        if area.id not in areas_in_use
    )
    return findings


def _devices_without_area(
    house: House,
) -> tuple[list[JsonObjectType], Counter[str]]:
    """Return the devices without an area, and how many were left out, why."""
    findings: list[JsonObjectType] = []
    left_out: Counter[str] = Counter()
    for device in house.devices:
        if house.area_of_device(device) is not None:
            continue
        if (why := house.why_left_out(device)) is not None:
            left_out[why] += 1
            continue

        maker = house.maker_of(device)

        findings.append(
            _finding(
                DEVICE_WITHOUT_AREA,
                ["organizing/places"],
                [_UPDATE_DEVICE],
                device_id=device.id,
                name=_device_name(device),
                manufacturer=None
                if async_is_child_device(maker)
                else maker.manufacturer,
                model=None if async_is_child_device(maker) else maker.model,
            )
        )
    return findings, left_out


def _places_and_domains(house: House) -> dict[tuple[str, ...], JsonObjectType]:
    """Return what a label name could copy: areas, floors and domains.

    By the words of each name, and of each alias of an area or floor.
    """
    copied: dict[tuple[str, ...], JsonObjectType] = {}
    domains = {entry.domain for entry in house.entities}
    domains.update(state.domain for state in house.hass.states.async_all())
    for domain in domains:
        copied[tuple(domain.split("_"))] = {"copies": "domain", "of": domain}

    for floor in house.floors.async_list_floors():
        for name in (floor.name, *floor.aliases):
            copied[_words(name)] = {"copies": "floor", "of": floor.name}

    # An area last: a label that is both a room and a domain is the room.
    for area in house.areas.async_list_areas():
        for name in (area.name, *area.aliases):
            copied[_words(name)] = {"copies": "area", "of": area.name}

    copied.pop((), None)
    return copied


def _label_variants(name: str) -> Iterable[tuple[str, ...]]:
    """Return the words of a label name, also as if it were not plural.

    "Lights" copies the light domain, and "Switches" the switch domain.
    """
    words = _words(name)
    yield words
    if not words:
        return
    last = words[-1]
    for ending in ("es", "s"):
        if last.endswith(ending) and len(last) > len(ending):
            yield (*words[:-1], last[: -len(ending)])


def _labels(house: House) -> list[JsonObjectType]:
    """Return the labels that copy an area, a floor or a domain."""
    copied = _places_and_domains(house)
    findings: list[JsonObjectType] = []
    for label in house.labels.async_list_labels():
        match = next(
            (
                copied[variant]
                for variant in _label_variants(label.name)
                if variant in copied
            ),
            None,
        )
        if match is None:
            continue

        findings.append(
            _finding(
                LABEL_COPIES,
                ["organizing/labels"],
                [_FIND_USAGES, _DELETE_LABEL],
                label_id=label.label_id,
                name=label.name,
                **match,
            )
        )
    return findings


def _entities_in_other_areas(house: House) -> list[JsonObjectType]:
    """Return the entities placed in another area than their device."""
    findings: list[JsonObjectType] = []
    for entry in house.entities:
        if entry.area_id is None or entry.device_id is None:
            continue
        if (device := house.devices_by_id.get(entry.device_id)) is None:
            continue

        # A device without an area is a finding of its own.
        device_area = house.area_of_device(device)
        if device_area is None or device_area == entry.area_id:
            continue

        findings.append(
            _finding(
                ENTITY_IN_OTHER_AREA,
                ["organizing/places"],
                [_UPDATE_ENTITY],
                **{ATTR_ENTITY_ID: entry.entity_id},
                name=house.entity_name(entry),
                area=house.area_name(entry.area_id),
                device=_device_name(device),
                device_area=house.area_name(device_area),
            )
        )
    return findings


def _by_name(findings: list[JsonObjectType]) -> list[JsonObjectType]:
    """Return findings sorted by name, so the same house reads the same."""
    return sorted(findings, key=lambda row: str(row["name"]).casefold())


def _audit(house: House) -> tuple[dict[str, list[JsonObjectType]], Counter[str]]:
    """Return the findings per kind, and the devices left out, by why."""
    devices_without_area, left_out = _devices_without_area(house)

    found: dict[str, list[JsonObjectType]] = {
        NAME_REPEATS: _by_name(_entity_names(house) + _device_names(house)),
        EMPTY_FLOOR: [],
        EMPTY_AREA: [],
        DEVICE_WITHOUT_AREA: _by_name(devices_without_area),
        LABEL_COPIES: _by_name(_labels(house)),
        ENTITY_IN_OTHER_AREA: _by_name(_entities_in_other_areas(house)),
    }
    for row in _by_name(_empty_places(house)):
        found[row["kind"]].append(row)

    return found, left_out


async def _async_guide_lines(
    hass: HomeAssistant, keys: Iterable[str]
) -> JsonObjectType:
    """Return the lines of the guide these keys name, each in full."""
    guide = await async_guide(hass)
    lines: JsonObjectType = {}
    for key in sorted(set(keys)):
        topic, starts_with = GUIDE_LINES[key]
        line = next(
            line
            for line in guide.topics[topic].lines
            if line.get("write", "").startswith(starts_with)
        )
        lines[key] = {"topic": topic, **line}
    return lines


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Check how the house is sorted against the organizing and naming guides."""

    domain = DOMAIN
    name = "spook__organizing_audit"
    title = "Check how the house is organized"
    description = (
        "Check how this house is sorted against the organizing and naming "
        "topics of spook__best_practices. Use it when someone wants to clean "
        "up, tidy or organize the house, or check its names, areas (rooms), "
        "floors or labels. For devices added lately, use "
        "spook__new_devices_review. It finds: names of entities that repeat "
        "their area or device, and devices whose name repeats their area "
        "(name_repeats), judging only names a person chose: a name the "
        "integration gives by itself, translated or not, is left alone; "
        "floors without areas (empty_floor); areas with "
        "nothing in them (empty_area); devices without an area "
        "(device_without_area), leaving out service devices, phones of the "
        "companion app and disabled devices, counted under left_out; labels "
        "that copy an area, a floor or a domain (label_copies); and, as info "
        "only since it is often on purpose, entities in another area than "
        "their device (entity_in_other_area). Counts per kind first, then one "
        "row per finding with the guide lines it comes from (told in full "
        "once, under guide) and the tools that fix it. A name is fixed by "
        "changing the name, never the entity ID. Changes nothing."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "kind", description="Only findings of this kind."
            ): probatio.In(KINDS),
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of findings to return "
                    f"(default: {DEFAULT_LIMIT}, max: {MAX_LIMIT})."
                ),
                default=DEFAULT_LIMIT,
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=1, max=MAX_LIMIT)),
            probatio.Optional(
                "offset",
                description=(
                    "Skip this many findings first, to read on where the "
                    "last answer stopped (default: 0)."
                ),
                default=0,
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=0)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Check the house, problems first."""
        found, left_out = _audit(House(hass))

        kinds = (args["kind"],) if "kind" in args else KINDS
        findings = [row for kind in kinds for row in found[kind]]
        offset, limit = args["offset"], args["limit"]
        shown = findings[offset : offset + limit]

        data: JsonObjectType = {
            "counts": {kind: len(found[kind]) for kind in kinds if found[kind]},
            "total": len(findings),
            "findings": shown,
            "guide": await _async_guide_lines(
                hass, (key for row in shown for key in row["guide"])
            ),
        }

        if left_out and DEVICE_WITHOUT_AREA in kinds:
            data["left_out"] = [
                {"devices": count, "reason": why, "why": LEFT_OUT_WHY[why]}
                for why, count in sorted(left_out.items())
            ]

        if (left := len(findings) - offset - len(shown)) > 0:
            data["next"] = (
                f"{left} more. Ask again with offset {offset + len(shown)}, "
                "or narrow it down with a kind."
            )
        return ToolResult(data=data)
