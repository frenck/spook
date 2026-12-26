"""Spook - Your homie. Finding things in the home by what people call them.

A model asks the way a person would: "kitchen light", "the plug in the
office", "temperatuur boven". What it means is rarely the exact name of
anything. It is a light in the kitchen, a switch that powers something, the
temperature sensors upstairs. So this reads the home as a graph: an entity
matches on its own name first, and then, for less, on its area, the floor
that area is on, its labels, its device, its integration, and the kind of
thing it is. A short list of synonyms bridges what people say to what Home
Assistant calls it.

The words are matched by the engine the catalog search shares, in
`word_search`: whole words, the start of longer ones, plurals, words typed
together or apart, small typos, a few phrasings at once with the best one
counting.

The index is built from a snapshot of the registries, read on the event loop
and split up off it. Lazily, at the first search, and again in the
background when the home changes. Never when Spook sets up.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Final

from homeassistant.components.automation import EVENT_AUTOMATION_RELOADED
from homeassistant.const import ATTR_DEVICE_CLASS, EVENT_STATE_CHANGED
from homeassistant.core import callback
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
    floor_registry as fr,
    label_registry as lr,
)
from homeassistant.util.hass_dict import HassKey

from ..base.core_compat import async_get_child_devices, async_get_device_entries
from ..llm_tools.base import async_on_put_away
from .home_search_synonyms import (
    AREA,
    DEVICE,
    ENTITY,
    EQUIVALENTS,
    FLOOR,
    GENERIC,
    LABEL,
    SYNONYMS,
)
from .word_search import (
    DETAILS,
    NAMED,
    NEAR,
    WHERE,
    Entry,
    Hit,
    KeptIndex,
    Place,
    Vocabulary,
    WordIndex,
    as_key,
)

if TYPE_CHECKING:
    from collections.abc import Iterable, Mapping, Sequence

    from homeassistant.core import CALLBACK_TYPE, HomeAssistant, State

DATA_HOME_SEARCH: HassKey[HomeSearch] = HassKey("spook_home_search")

# What the search finds, in the order a tie is settled in: the entity before
# the device it belongs to, a place before what is labelled.
KINDS: Final = (
    "entity",
    "device",
    "area",
    "floor",
    "label",
    "automation",
    "script",
    "scene",
)

# The entities that are a kind of their own, like Home Assistant's search.
_OWN_KINDS = frozenset({"automation", "script", "scene"})

# What says who someone is, and where they are.
_PEOPLE = frozenset({"person", "device_tracker"})

# How well a word matched, by where, with 1 for a whole word of the name. An
# alias is a name too, just not the first one. Then where it is: "kitchen
# light" is a light in the kitchen, nearly as much as a light called Kitchen
# Light. Labels, devices and integrations are a step further out, the maker
# and model of a device further still.
_NAME = 1.0
_ALIAS = 0.9
_ENTITY_ID = 0.8
_AREA = 0.75
_DEVICE = 0.7
_FLOOR = 0.65
_LABEL = 0.65
_INTEGRATION = 0.5
_DETAIL = 0.4

# A device comes behind its entities. An automation, a script or an action
# uses the entity: "motion sensor" is after the motion sensor, more than
# after the device called Kitchen Motion Sensor that holds it.
_DEVICE_BEHIND = 0.85

# A hidden entity is there on purpose, out of sight. It is found, behind
# what is not hidden.
_HIDDEN = 0.6

# Words that say little in a question about the home, in English, Dutch and
# German: little words, and the state a thing is asked about. They count
# when they match, they never leave a thing out.
_FILLER = frozenset(
    {
        # English.
        "a",
        "all",
        "an",
        "and",
        "any",
        "are",
        "at",
        "every",
        "find",
        "for",
        "in",
        "is",
        "my",
        "of",
        "off",
        "on",
        "open",
        "closed",
        "show",
        "the",
        "what",
        "where",
        "which",
        # Dutch.
        "aan",
        "alle",
        "de",
        "een",
        "en",
        "het",
        "mijn",
        "op",
        "staat",
        "uit",
        "van",
        "waar",
        "welke",
        "zijn",
        # German.
        "auf",
        "das",
        "dem",
        "den",
        "der",
        "die",
        "ein",
        "eine",
        "im",
        "ist",
        "mein",
        "meine",
        "sind",
        "und",
        "von",
        "welche",
        "wo",
        "zu",
    }
)

_VOCABULARY = Vocabulary.from_tables(
    synonyms=SYNONYMS, generic=GENERIC, equivalents=EQUIVALENTS, filler=_FILLER
)


@dataclass(frozen=True, slots=True, kw_only=True)
# Everything the search looks at, or shows, in one place.
# pylint: disable-next=too-many-instance-attributes
class Thing:
    """What the search knows of one thing in the home."""

    #: One of KINDS.
    kind: str
    #: The entity ID, or the ID of the device, area, floor or label.
    id: str
    name: str
    aliases: tuple[str, ...] = ()
    #: The domain and device class of an entity.
    domain: str | None = None
    device_class: str | None = None
    #: Where it is: its own area, or that of its device.
    area_id: str | None = None
    area: str | None = None
    area_aliases: tuple[str, ...] = ()
    floor_id: str | None = None
    floor: str | None = None
    floor_aliases: tuple[str, ...] = ()
    labels: tuple[str, ...] = ()
    #: The device an entity belongs to, by name.
    device: str | None = None
    #: The integration that provides it.
    integration: str | None = None
    #: The maker and model of a device, the description of a label.
    details: tuple[tuple[str, str], ...] = ()
    #: The domains and device classes a device has entities of.
    device_kinds: tuple[str, ...] = ()
    hidden: bool = False
    disabled: bool = False


@dataclass(frozen=True, slots=True)
class Found:
    """What a search found, best first, and how much it left out."""

    hits: list[Hit[Thing]]
    #: People and trackers left out that match in full, or partly when the
    #: hits are partial ones too.
    people_left_out: int = 0


def _about_people(thing: Thing) -> bool:
    """Return whether a thing tells who someone is, or where.

    A person or a tracker, and a device with nothing else, like a phone
    that only tracks where it is.
    """
    if thing.domain is not None:
        return thing.domain in _PEOPLE
    return (
        thing.kind == DEVICE
        and bool(thing.device_kinds)
        and _PEOPLE.issuperset(thing.device_kinds)
    )


def _field_texts(thing: Thing) -> list[Place]:
    """Return the places the search looks in: weight, texts, why, and role.

    Its names, then what it is part of: its device, its area and that
    area's floor, its labels and integration, the maker and model. The
    names of an area or a floor are where it is, as much as its names.
    """
    own = WHERE if thing.kind in (AREA, FLOOR) else NAMED
    places = [Place(_NAME, [thing.name], "name", own)]
    places.extend(
        Place(_ALIAS, [alias], f"alias '{alias}'", own) for alias in thing.aliases
    )
    if thing.domain is not None:
        places.append(
            Place(_ENTITY_ID, [thing.id.partition(".")[2]], "entity ID", NAMED)
        )
    if thing.device:
        places.append(Place(_DEVICE, [thing.device], f"device '{thing.device}'", NEAR))
    if thing.area and thing.kind != AREA:
        places.append(
            Place(
                _AREA,
                [thing.area, *thing.area_aliases],
                f"area '{thing.area}'",
                WHERE,
            )
        )
    if thing.floor and thing.kind != FLOOR:
        places.append(
            Place(
                _FLOOR,
                [thing.floor, *thing.floor_aliases],
                f"floor '{thing.floor}'",
                WHERE,
            )
        )
    places.extend(
        Place(_LABEL, [label], f"label '{label}'", NEAR) for label in thing.labels
    )
    if thing.integration:
        places.append(
            Place(
                _INTEGRATION,
                [thing.integration],
                f"integration '{thing.integration}'",
                DETAILS,
            )
        )
    places.extend(
        Place(_DETAIL, [text], f"{what} '{text}'", DETAILS)
        for what, text in thing.details
    )
    return places


def _kinds(thing: Thing) -> dict[str, str]:
    """Return what a thing is, as the words a person uses, and why.

    Its domain and device class, or the kind of thing it is. A device is
    what it has entities of, too.
    """
    kinds = {thing.kind: thing.kind}
    if thing.domain is not None:
        kinds.setdefault(as_key(thing.domain), f"domain '{thing.domain}'")
    if thing.device_class is not None:
        kinds.setdefault(
            as_key(thing.device_class), f"device class '{thing.device_class}'"
        )
    for kind in thing.device_kinds:
        kinds.setdefault(as_key(kind), f"has a {kind.replace('_', ' ')}")
    return kinds


def _entry(thing: Thing) -> Entry[Thing]:
    """Return a thing, ready for the places the search looks in.

    Named exactly by its name, or its entity ID. A hidden thing, or a
    device, comes behind.
    """
    behind: list[float] = []
    if thing.hidden:
        behind.append(_HIDDEN)
    if thing.kind == DEVICE:
        behind.append(_DEVICE_BEHIND)
    return Entry(
        thing,
        _field_texts(thing),
        _kinds(thing),
        exact=(thing.name, thing.id if thing.domain else ""),
        exact_aliases=thing.aliases,
        behind=tuple(behind),
    )


# A search is all it does.
# pylint: disable-next=too-few-public-methods
class HomeIndex:
    """Everything in the home, ready to be searched."""

    def __init__(self, things: Iterable[Thing]) -> None:
        """Get every thing ready, and learn the words of the home.

        Done once, off the event loop.
        """
        self._index = WordIndex(map(_entry, things), _VOCABULARY)

    # pylint: disable-next=too-many-arguments
    def search(  # noqa: PLR0913
        self,
        queries: Sequence[str],
        *,
        kind: str | None = None,
        domain: str | None = None,
        area_id: str | None = None,
        floor_id: str | None = None,
        device_class: str | None = None,
        include_disabled: bool = False,
        leave_out_people: bool = False,
    ) -> Found:
        """Return what matches any of the phrasings, best first.

        Every word of a phrasing has to match the thing, in one place or
        another, except words that say little. Of the phrasings, the best
        counts. Only when nothing matches every word of any phrasing, what
        matches all but a word or so is found instead. Ties go to the kind,
        in the order of KINDS, then the name.

        People left out are left out before any of that: a person that
        matches in full does not keep what matches all but a word from
        being found.
        """
        query = self._index.query(queries)
        candidates = [
            entry
            for entry in self._index.entries
            if _passes(
                entry.thing,
                kind=kind,
                domain=domain,
                area_id=area_id,
                floor_id=floor_id,
                device_class=device_class,
                include_disabled=include_disabled,
            )
        ]

        people: list[Entry[Thing]] = []
        if leave_out_people:
            people = [entry for entry in candidates if _about_people(entry.thing)]
            candidates = [
                entry for entry in candidates if not _about_people(entry.thing)
            ]

        hits, partly = query.hits(candidates)
        return Found(
            hits=sorted(
                hits,
                key=lambda hit: (
                    -hit.score,
                    KINDS.index(hit.thing.kind),
                    hit.thing.name.casefold(),
                    hit.thing.id,
                ),
            ),
            people_left_out=sum(
                1
                for entry in people
                if query.hit(entry) or (partly and query.partial_hit(entry))
            ),
        )


# pylint: disable-next=too-many-arguments,too-many-return-statements
def _passes(  # noqa: PLR0913
    thing: Thing,
    *,
    kind: str | None,
    domain: str | None,
    area_id: str | None,
    floor_id: str | None,
    device_class: str | None,
    include_disabled: bool,
) -> bool:
    """Return whether a thing passes the filters."""
    if thing.disabled and not include_disabled:
        return False
    if kind is not None and thing.kind != kind:
        return False
    if domain is not None and thing.domain != domain:
        return False
    if device_class is not None and thing.device_class != device_class:
        return False
    if area_id is not None and thing.area_id != area_id:
        return False
    return floor_id is None or thing.floor_id == floor_id


@callback
# Reading the whole home is one long list of plain steps.
# pylint: disable-next=too-many-locals
def async_snapshot(hass: HomeAssistant) -> list[Thing]:  # noqa: C901
    """Return everything in the home the search finds, as plain data.

    Read on the event loop, where the registries live. Splitting it all up
    is left for later, off the loop.
    """
    floor_registry = fr.async_get(hass)
    area_registry = ar.async_get(hass)
    label_registry = lr.async_get(hass)
    device_registry = dr.async_get(hass)
    entity_registry = er.async_get(hass)

    labels = {label.label_id: label for label in label_registry.async_list_labels()}
    floors = {floor.floor_id: floor for floor in floor_registry.async_list_floors()}
    areas = {area.id: area for area in area_registry.async_list_areas()}

    def label_names(label_ids: Iterable[str]) -> tuple[str, ...]:
        return tuple(
            sorted(
                labels[label_id].name for label_id in label_ids if label_id in labels
            )
        )

    def place(area_id: str | None) -> dict[str, Any]:
        """Return where something is, by the area it is in."""
        if area_id is None or (area := areas.get(area_id)) is None:
            return {}
        where: dict[str, Any] = {
            "area_id": area.id,
            "area": area.name,
            "area_aliases": tuple(sorted(area.aliases)),
        }
        if area.floor_id is not None and (floor := floors.get(area.floor_id)):
            where |= {
                "floor_id": floor.floor_id,
                "floor": floor.name,
                "floor_aliases": tuple(sorted(floor.aliases)),
            }
        return where

    things: list[Thing] = [
        Thing(
            kind=FLOOR,
            id=floor.floor_id,
            name=floor.name,
            aliases=tuple(sorted(floor.aliases)),
        )
        for floor in floors.values()
    ]
    things.extend(
        Thing(
            kind=AREA,
            id=area.id,
            name=area.name,
            aliases=tuple(sorted(area.aliases)),
            labels=label_names(area.labels),
            **place(area.id),
        )
        for area in areas.values()
    )
    things.extend(
        Thing(
            kind=LABEL,
            id=label.label_id,
            name=label.name,
            details=(("description", label.description),) if label.description else (),
        )
        for label in labels.values()
    )

    # What each device has entities of, so "kitchen light" finds the device
    # of a light in the kitchen too.
    device_kinds: dict[str, set[str]] = {}
    for entry in entity_registry.entities.values():
        if entry.device_id is None or entry.disabled:
            continue
        kinds = device_kinds.setdefault(entry.device_id, set())
        kinds.add(entry.domain)
        if device_class := _device_class(entry, hass.states.get(entry.entity_id)):
            kinds.add(device_class)

    # Every device, named or not: its entities are where it is.
    devices: dict[str, Any] = {
        device.id: device
        for device in (
            *async_get_device_entries(device_registry),
            *async_get_child_devices(device_registry),
        )
    }
    for device in devices.values():
        # A device without a name is nothing to find on its own.
        if not (name := device.name_by_user or device.name):
            continue

        details = [
            (what, text)
            for what in ("manufacturer", "model")
            if isinstance(device, dr.DeviceEntry) and (text := getattr(device, what))
        ]
        if device.name_by_user and device.name and device.name != device.name_by_user:
            aliases: tuple[str, ...] = (device.name,)
        else:
            aliases = ()
        config_entry = hass.config_entries.async_get_entry(device.config_entry_id)
        things.append(
            Thing(
                kind=DEVICE,
                id=device.id,
                name=name,
                aliases=aliases,
                labels=label_names(device.labels),
                integration=config_entry.domain if config_entry else None,
                details=tuple(details),
                device_kinds=tuple(sorted(device_kinds.get(device.id, ()))),
                disabled=device.disabled,
                **place(dr.async_get_effective_area_id(hass, device)),
            )
        )

    for entry in entity_registry.entities.values():
        device = devices.get(entry.device_id) if entry.device_id else None
        state = hass.states.get(entry.entity_id)
        name = (
            state.name
            if state is not None
            else er.async_get_full_entity_name(hass, entry) or entry.entity_id
        )
        things.append(
            Thing(
                kind=entry.domain if entry.domain in _OWN_KINDS else ENTITY,
                id=entry.entity_id,
                name=name,
                aliases=tuple(
                    alias
                    for alias in er.async_get_entity_aliases(hass, entry)
                    if alias != name
                ),
                domain=entry.domain,
                device_class=_device_class(entry, state),
                labels=label_names(entry.labels),
                device=(device.name_by_user or device.name) if device else None,
                integration=entry.platform,
                hidden=entry.hidden,
                disabled=entry.disabled,
                **place(
                    entry.area_id
                    or (
                        dr.async_get_effective_area_id(hass, device) if device else None
                    )
                ),
            )
        )

    # What has no entry in the registry, like an automation without an ID.
    things.extend(
        Thing(
            kind=state.domain if state.domain in _OWN_KINDS else ENTITY,
            id=state.entity_id,
            name=state.name,
            domain=state.domain,
            device_class=_state_device_class(state),
        )
        for state in hass.states.async_all()
        if state.entity_id not in entity_registry.entities
    )
    return things


def _device_class(entry: er.RegistryEntry, state: State | None) -> str | None:
    """Return the device class of an entity, the way Home Assistant has it.

    The one the user set in the registry wins. Then what the entity says
    now, in its state: a state without one means it has none now. What the
    registry remembers the integration said last is only for an entity
    without a state.
    """
    if entry.device_class:
        return entry.device_class
    if state is None:
        return entry.original_device_class
    return _state_device_class(state)


def _state_device_class(state: State | None) -> str | None:
    """Return the device class a state says it has, if any."""
    if state is None:
        return None
    device_class = state.attributes.get(ATTR_DEVICE_CLASS)
    return device_class if isinstance(device_class, str) else None


@callback
def _changes_what_is_found(event_data: Mapping[str, Any]) -> bool:
    """Return whether a state change changes what the search finds.

    An entity appearing or going, like on a reload, one renamed, or one
    that says another device class. Not the thousands of state changes a
    day that leave all of that alone.
    """
    old_state: State | None = event_data["old_state"]
    new_state: State | None = event_data["new_state"]
    if old_state is None or new_state is None:
        return True
    return old_state.name != new_state.name or _state_device_class(
        old_state
    ) != _state_device_class(new_state)


class HomeSearch(KeptIndex[HomeIndex]):
    """The index of the home, built when first needed, kept up to date."""

    def __init__(self, hass: HomeAssistant) -> None:
        """Get ready, without reading or building anything yet."""
        super().__init__(hass, DATA_HOME_SEARCH)

    @callback
    def _async_follow(self) -> list[CALLBACK_TYPE]:
        """Follow the registries, and what reloads say."""
        unsubscribe = [
            self.hass.bus.async_listen(event, self.async_changed)
            for event in (
                er.EVENT_ENTITY_REGISTRY_UPDATED,
                dr.EVENT_DEVICE_REGISTRY_UPDATED,
                ar.EVENT_AREA_REGISTRY_UPDATED,
                fr.EVENT_FLOOR_REGISTRY_UPDATED,
                lr.EVENT_LABEL_REGISTRY_UPDATED,
                EVENT_AUTOMATION_RELOADED,
            )
        ]
        # Scripts and scenes say nothing when they reload. Their entities
        # going and coming back does.
        unsubscribe.append(
            self.hass.bus.async_listen(
                EVENT_STATE_CHANGED,
                self.async_changed,
                event_filter=_changes_what_is_found,
            )
        )
        return unsubscribe

    async def _async_build_index(self) -> HomeIndex:
        """Read the home now, and get it ready off the event loop."""
        things = async_snapshot(self.hass)
        return await self.hass.async_add_executor_job(HomeIndex, things)


@callback
def async_home_search(hass: HomeAssistant) -> HomeSearch:
    """Return the search of the home, started at the first search.

    Not when Spook sets up: a home that is never searched gets no index,
    and nothing that keeps it up to date.
    """
    if (home_search := hass.data.get(DATA_HOME_SEARCH)) is None:
        home_search = hass.data[DATA_HOME_SEARCH] = HomeSearch(hass)
        home_search.async_start()
        async_on_put_away(hass, home_search.async_stop)
    return home_search
