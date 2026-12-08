"""Spook - Your homie. Ideas for what a house could do with what it has.

Each idea is a YAML file in `ideas/`, kept apart from the code so the website
can show the same ones. A file holds:

- `title` and `summary`: what the idea does, in a line and in a few.
- `kind`: `automation`, `script` or `helper`.
- `spook` and `why_spook`: the features of Spook it uses, and why they make
  it better than Home Assistant's own.
- `needs`: what the house has to have, by role. Each role says `what` it is
  in words, its `domain`, and maybe a `device_class` and `unit` list. One
  with `same_area` has to sit in one area with the other roles that say so.
  `pick` is `one` or `all`: how many go into the draft. `at_least` is how
  many there have to be. A `guess` says what the role is assumed to be,
  with the whole words its name, device, ID, icon or name on the energy
  dashboard would show it by. Entities with an entity category are left
  out, unless `diagnostic` lets the diagnostic ones in, like a battery
  level. `with_attribute` wants an attribute that holds something, like the
  device trackers of a person, and `holding` the values it has to hold one
  of, like a mode of a thermostat that heats. `by_device_class` is for a draft that picks
  entities by their device class: that goes by the entity registry, so the
  role does too, and an entity that is not in it does not count.
  `not_named` lists whole words that say an entity is no such thing, by
  its name, device, entity ID, area or floor, like a moisture sensor in the
  garden: that one tells rain, not a leak. `of_the_building` leaves out
  what sits on an appliance or a car: the door of a dishwasher is no door
  of the house.
- `icon`: the icon an automation made from it gets.
- `covered_when_watching`: whole words in the entity ID of what another
  automation triggers on, or the type of the event it waits for, that say
  it does what the idea does already, by another way. Like the operation
  state of a washing machine, for an idea that reads its power use.
- `own_counters`: the role whose device may count its own maintenance, like
  the hours a vacuum's filter has left. When it does, those counters are
  used in place of a fixed interval.
- `draft` for an automation or script, or `helper` with its `domain` and
  `options` for a helper. `${role}` in it is filled in with the entity ID of
  that role, or the list of them; `${role.name}` with its name, without a
  trailing "power"; `${role.left_out}` with the list of entities
  `not_named` left out, for a draft that picks by device class. A role that takes all of them takes the ones that are
  unavailable right now too. `${area}` and `${area.name}` are the area of an
  idea about one area, and `${notify}` the action that sends a
  notification. A step of `${notify}` is written for the companion app, with
  a `tag` and `clear_notification`; without a phone it is rewritten for Home
  Assistant's own notifications.

Nothing in Home Assistant says a plug sits on a washing machine. A role that
needs to know says so with its guess, and the answer says it is one.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field
import re
from typing import TYPE_CHECKING, Any, Final, Literal

import probatio

from homeassistant.components.energy.data import async_get_manager
from homeassistant.const import ATTR_ICON, EntityCategory
from homeassistant.helpers import (
    area_registry as ar,
    entity_registry as er,
    floor_registry as fr,
)
from homeassistant.util import slugify
from homeassistant.util.hass_dict import HassKey
from homeassistant.util.yaml import load_yaml_dict

from ..const import SPOOK_ROOT
from ..energy_dashboard.tools import ENERGY_DOMAIN
from ..house.matching import (
    Wanted,
    area_id_of,
    device_name_of,
    plain_name,
    wanted_states,
)
from .device_kinds import is_not_of_the_building

if TYPE_CHECKING:
    from collections.abc import Iterable, Mapping
    from pathlib import Path

    from homeassistant.core import HomeAssistant, State

IDEAS_PATH: Final = SPOOK_ROOT / "ideas"

# Read once, off the event loop, the first time an assistant asks.
_DATA_IDEAS: HassKey[tuple[Idea, ...]] = HassKey("spook_ideas")

KINDS: Final = ("automation", "script", "helper")

# The placeholders a draft can hold: a role, or a part of it.
_PLACEHOLDER: Final = re.compile(
    r"\$\{(?P<role>[a-z_]+)(?:\.(?P<part>name|left_out))?\}"
)

AREA: Final = "area"
NOTIFY: Final = "notify"
LEFT_OUT: Final = "left_out"

# What sends a notification when no phone has the companion app: the
# notification in Home Assistant's own sidebar, which every house has.
FALLBACK_NOTIFY: Final = "persistent_notification.create"

# What a draft for the companion app sends to take its notification back.
_CLEAR_NOTIFICATION: Final = "clear_notification"

_MOBILE_APP_PREFIX: Final = "mobile_app_"

# Where the companion app keeps the name of the phone, which names its
# notify action. Not imported: that would set up the companion app's
# integration in a house that has none.
_MOBILE_APP: Final = "mobile_app"
_DEVICE_NAME: Final = "device_name"

_NEED_SCHEMA: Final = probatio.Schema(
    {
        probatio.Required("what"): str,
        probatio.Required("domain"): str,
        probatio.Optional("device_class", default=[]): [str],
        probatio.Optional("unit", default=[]): [str],
        probatio.Optional("same_area", default=False): bool,
        probatio.Optional("pick", default="one"): probatio.In(("one", "all")),
        probatio.Optional("at_least", default=1): probatio.All(
            int, probatio.Range(min=1)
        ),
        probatio.Optional("diagnostic", default=False): bool,
        probatio.Optional("with_attribute"): str,
        probatio.Optional("holding", default=[]): [str],
        probatio.Optional("by_device_class", default=False): bool,
        probatio.Optional("not_named", default=[]): [str],
        probatio.Optional("of_the_building", default=False): bool,
        probatio.Optional("guess"): {
            probatio.Required("as"): str,
            probatio.Required("words"): [str],
        },
    }
)

_IDEA_SCHEMA: Final = probatio.Schema(
    {
        probatio.Required("title"): str,
        probatio.Required("summary"): str,
        probatio.Required("kind"): probatio.In(KINDS),
        probatio.Required("spook"): [str],
        probatio.Required("why_spook"): str,
        probatio.Required("needs"): probatio.All(
            {str: _NEED_SCHEMA}, probatio.Length(min=1)
        ),
        probatio.Optional("icon"): probatio.All(
            str, probatio.Match(r"^[a-z]+:[a-z0-9-]+$")
        ),
        probatio.Optional("covered_when_watching", default=[]): [str],
        probatio.Optional("own_counters"): str,
        probatio.Exclusive("draft", "what"): dict,
        probatio.Exclusive("helper", "what"): {
            probatio.Required("domain"): str,
            probatio.Required("options"): dict,
        },
    }
)


@dataclass(frozen=True, slots=True)
# All an idea file says about one need, in one place.
# pylint: disable-next=too-many-instance-attributes
class Need:
    """One thing an idea needs the house to have."""

    role: str
    what: str
    wanted: Wanted
    same_area: bool
    pick_all: bool
    at_least: int
    guess_as: str | None
    guess_words: tuple[str, ...]
    diagnostic: bool = False
    with_attribute: str | None = None
    holding: tuple[str, ...] = ()
    by_device_class: bool = False
    not_named: tuple[str, ...] = ()
    of_the_building: bool = False


@dataclass(frozen=True, slots=True)
# All an idea file says, in one place.
# pylint: disable-next=too-many-instance-attributes
class Idea:
    """One idea, as its file says it."""

    id: str
    title: str
    summary: str
    kind: str
    spook: tuple[str, ...]
    why_spook: str
    needs: tuple[Need, ...]
    template: dict[str, Any]
    helper: str | None
    icon: str | None = None
    covered_when_watching: tuple[str, ...] = ()
    own_counters: str | None = None

    @property
    def about_an_area(self) -> bool:
        """Return whether the idea is about one area at a time."""
        return any(need.same_area for need in self.needs)

    @property
    def notifies(self) -> bool:
        """Return whether the idea sends a notification."""
        return any(role == NOTIFY for role, _part in placeholders(self.template))

    def need(self, role: str) -> Need | None:
        """Return what the idea needs for a role, if it has that role."""
        return next((need for need in self.needs if need.role == role), None)


@dataclass(slots=True)
class AreaMatch:
    """What one area has of the needs about an area."""

    area_id: str
    name: str
    found: dict[str, list[State]]
    missing: list[str]


@dataclass(slots=True)
class Match:
    """What this house has of an idea, and what it lacks."""

    idea: Idea
    fit: Literal["full", "partial"]
    found: dict[str, list[State]] = field(default_factory=dict)
    named: dict[str, list[str]] = field(default_factory=dict)
    missing: list[str] = field(default_factory=list)
    areas: list[AreaMatch] = field(default_factory=list)

    @property
    def full_areas(self) -> list[AreaMatch]:
        """Return the areas that have all an idea about an area needs."""
        return [area for area in self.areas if not area.missing]


class IdeaFileError(Exception):
    """An idea file Spook cannot use."""


def placeholders(value: Any) -> set[tuple[str, str | None]]:
    """Return every placeholder in a draft, as its role and part."""
    if isinstance(value, dict):
        return set().union(*map(placeholders, value.values()), set())
    if isinstance(value, list):
        return set().union(*map(placeholders, value), set())
    if isinstance(value, str):
        return {
            (found["role"], found["part"]) for found in _PLACEHOLDER.finditer(value)
        }
    return set()


def _read_idea(path: Path) -> Idea:
    """Return the idea in a file, or raise why it is no idea Spook can use."""
    try:
        config = _IDEA_SCHEMA(load_yaml_dict(path))
    except (probatio.Invalid, ValueError) as err:
        message = f"{path.name}: {err}"
        raise IdeaFileError(message) from err

    if config["kind"] == "helper" and "helper" not in config:
        message = f"{path.name}: a helper idea needs a helper"
        raise IdeaFileError(message)
    if config["kind"] != "helper" and "draft" not in config:
        message = f"{path.name}: an {config['kind']} idea needs a draft"
        raise IdeaFileError(message)

    needs = tuple(
        Need(
            role=role,
            what=str(need["what"]),
            wanted=Wanted(
                need["domain"],
                frozenset(need["device_class"]),
                frozenset(need["unit"]),
            ),
            same_area=need["same_area"],
            pick_all=need["pick"] == "all",
            at_least=need["at_least"],
            guess_as=need["guess"]["as"] if "guess" in need else None,
            guess_words=tuple(
                word.casefold() for word in need.get("guess", {}).get("words", [])
            ),
            diagnostic=need["diagnostic"],
            with_attribute=need.get("with_attribute"),
            holding=tuple(need["holding"]),
            by_device_class=need["by_device_class"],
            not_named=tuple(word.casefold() for word in need["not_named"]),
            of_the_building=need["of_the_building"],
        )
        for role, need in config["needs"].items()
    )
    idea = Idea(
        id=path.stem,
        title=str(config["title"]),
        summary=str(config["summary"]),
        kind=config["kind"],
        spook=tuple(config["spook"]),
        why_spook=str(config["why_spook"]),
        needs=needs,
        template=config.get("draft") or config["helper"]["options"],
        helper=config["helper"]["domain"] if "helper" in config else None,
        icon=config.get("icon"),
        covered_when_watching=tuple(
            word.casefold() for word in config["covered_when_watching"]
        ),
        own_counters=config.get("own_counters"),
    )

    if idea.own_counters is not None and idea.need(idea.own_counters) is None:
        message = f"{path.name}: own_counters names no role: {idea.own_counters}"
        raise IdeaFileError(message)

    # A placeholder nothing fills in would end up in the draft as it is.
    known = {need.role for need in needs} | {NOTIFY}
    if idea.about_an_area:
        known.add(AREA)
    leaves_out = {need.role for need in needs if need.not_named}
    for role, part in placeholders(idea.template):
        if (
            role not in known
            or (role == NOTIFY and part)
            or (part == LEFT_OUT and role not in leaves_out)
        ):
            message = f"{path.name}: nothing fills in ${{{role}}}"
            raise IdeaFileError(message)

    return idea


def load_ideas(path: Path = IDEAS_PATH) -> tuple[Idea, ...]:
    """Return every idea there is. Reads files, so not on the event loop."""
    return tuple(_read_idea(file) for file in sorted(path.glob("*.yaml")))


async def async_ideas(hass: HomeAssistant) -> tuple[Idea, ...]:
    """Return every idea, read once."""
    if (ideas := hass.data.get(_DATA_IDEAS)) is None:
        ideas = await hass.async_add_executor_job(load_ideas)
        hass.data[_DATA_IDEAS] = ideas
    return ideas


def _says_so(
    hass: HomeAssistant,
    state: State,
    words: tuple[str, ...],
    also_called: Mapping[str, list[str]],
) -> bool:
    """Return whether what the user calls an entity names what it is guessed to be.

    Its name, its device, its entity ID, its icon, and the name it has on
    the energy dashboard: that is all there is. Whole words only: a lamp in
    the laundry room is no washing machine.
    """
    said = " ".join(
        part
        for part in (
            state.name,
            device_name_of(hass, state.entity_id),
            state.entity_id.replace("_", " "),
            str(state.attributes.get(ATTR_ICON, "")).replace("-", " "),
            *also_called.get(state.entity_id, []),
        )
        if part
    )
    return _has_a_word(said, words)


def _has_a_word(text: str, words: tuple[str, ...]) -> bool:
    """Return whether a text holds one of the words, as a whole word."""
    text = text.casefold()
    return any(re.search(rf"\b{re.escape(word)}\b", text) for word in words)


def _named_as_not_it(
    hass: HomeAssistant, need: Need, entity_id: str, name: str | None
) -> bool:
    """Return whether what an entity is called, or where it is, says it is not it.

    Its name, device, entity ID, area and floor: a moisture sensor in the
    garden, or one called rain sensor, tells the weather, not a leak. Whole
    words only, like a guess. Unlike a guess, the area counts: a lamp in the
    laundry room is no washing machine, but a sensor in the garden is
    outdoors.
    """
    if not need.not_named:
        return False

    parts = [
        name,
        device_name_of(hass, entity_id),
        entity_id.replace("_", " "),
    ]
    if (area_id := area_id_of(hass, entity_id)) and (
        area := ar.async_get(hass).async_get_area(area_id)
    ):
        parts.append(area.name)
        if area.floor_id and (
            floor := fr.async_get(hass).async_get_floor(area.floor_id)
        ):
            parts.append(floor.name)

    return _has_a_word(" ".join(part for part in parts if part), need.not_named)


def _counts(hass: HomeAssistant, need: Need, state: State) -> bool:
    """Return whether an entity that is what a need wants counts for it."""
    return (
        _is_one(hass, need, state)
        and not _named_as_not_it(hass, need, state.entity_id, state.name)
        and not (need.of_the_building and is_not_of_the_building(hass, state.entity_id))
    )


def _is_one(hass: HomeAssistant, need: Need, state: State) -> bool:
    """Return whether an entity is what a need wants, whatever it is called.

    Not one of the entities of a device that are about the device itself,
    like its signal strength, nor a setting of it. An idea is about what the
    device does.
    """
    entry = er.async_get(hass).async_get(state.entity_id)
    category = entry.entity_category if entry else None
    if category is not None and not (
        need.diagnostic and category == EntityCategory.DIAGNOSTIC
    ):
        return False

    # A person without a device tracker is never home nor away: nothing to
    # go by.
    held = state.attributes.get(need.with_attribute) if need.with_attribute else None
    if need.with_attribute and not held:
        return False

    # A thermostat that only cools is never heating, whatever a draft about
    # heating waits for. One that heats in heat_cool or auto does.
    if need.holding and not set(need.holding) & set(held or ()):
        return False

    # Picked by device class, Spook's state trigger reads it from the entity
    # registry, and an entity that is not in it is never picked.
    if need.by_device_class:
        return entry is not None and (
            (entry.device_class or entry.original_device_class)
            in need.wanted.device_classes
        )

    return True


def _candidates(
    hass: HomeAssistant, need: Need, also_called: Mapping[str, list[str]]
) -> tuple[list[State], list[str]]:
    """Return what fits a need, those named for it first, and those named."""
    found = _by_name(
        state
        for state in wanted_states(hass, need.wanted)
        if _counts(hass, need, state)
    )
    if not need.guess_words:
        return found, []

    named = [
        state for state in found if _says_so(hass, state, need.guess_words, also_called)
    ]
    rest = [state for state in found if state not in named]
    return named + rest, [state.entity_id for state in named]


def _by_name(states: Iterable[State]) -> list[State]:
    """Return entities the way a person reads them: by name."""
    return sorted(states, key=lambda state: (state.name.casefold(), state.entity_id))


def left_out_of(hass: HomeAssistant, need: Need) -> list[str]:
    """Return what a draft would take for a need, but for what it is called.

    Every one a draft can come across, not only those that count as a pick:
    one left out too many does no harm, one too few lets a shower set off a
    leak alert. Those with a state that says they are one, the way a
    template of the draft finds them, unavailable right now included. For a
    draft that picks by device class also every one the entity registry
    says is one, with a state or without, and of every entity category,
    the way Spook's state trigger picks them when it is given a domain.
    """
    names = {
        state.entity_id: state.name
        for state in wanted_states(hass, need.wanted, also_unavailable=True)
    }
    if need.by_device_class:
        for entry in er.async_get(hass).entities.values():
            if (
                entry.domain == need.wanted.domain
                and (entry.device_class or entry.original_device_class)
                in need.wanted.device_classes
            ):
                names.setdefault(entry.entity_id, entry.name or entry.original_name)

    return sorted(
        entity_id
        for entity_id, name in names.items()
        if _named_as_not_it(hass, need, entity_id, name)
    )


def every_one_of(hass: HomeAssistant, need: Need, area_id: str | None) -> list[State]:
    """Return every entity a draft names for a role that takes them all.

    Unavailable right now included: one that is down while the draft is
    made comes back, and then it is watched too. Only whether an idea fits
    goes by what is there now.
    """
    return _by_name(
        state
        for state in wanted_states(hass, need.wanted, also_unavailable=True)
        if _counts(hass, need, state)
        and (not need.same_area or area_id_of(hass, state.entity_id) == area_id)
    )


async def async_energy_names(hass: HomeAssistant) -> dict[str, list[str]]:
    """Return what the energy dashboard calls the entities of each device on it.

    A device on the energy dashboard can have a name of its own, like
    "Washing machine", for a plug that is called anything. It names the
    meters it counts, and nothing else: another entity on the same device
    can be another channel, with another appliance on it.
    """
    if ENERGY_DOMAIN not in hass.config.components:
        return {}

    preferences = (await async_get_manager(hass)).data or {}
    names: dict[str, list[str]] = defaultdict(list)
    for device in preferences.get("device_consumption") or []:
        if not (name := device.get("name")):
            continue
        for key, entity_id in device.items():
            if not key.startswith("stat_") or not isinstance(entity_id, str):
                continue
            names[entity_id].append(name)

    return names


def match_idea(
    hass: HomeAssistant, idea: Idea, also_called: Mapping[str, list[str]]
) -> Match | None:
    """Return what this house has of an idea, or None when it has nothing of it.

    `also_called` holds other names of entities, from the energy dashboard.
    """
    found: dict[str, list[State]] = {}
    named: dict[str, list[str]] = {}
    for need in idea.needs:
        found[need.role], names = _candidates(hass, need, also_called)
        if names:
            named[need.role] = names

    house_needs = [need for need in idea.needs if not need.same_area]
    present = {
        need.role for need in house_needs if len(found[need.role]) >= need.at_least
    }
    missing = [need.what for need in house_needs if need.role not in present]

    if not idea.about_an_area:
        if not present:
            return None
        return Match(
            idea,
            "partial" if missing else "full",
            found={role: found[role] for role in present},
            named=named,
            missing=missing,
        )

    areas = _area_matches(hass, idea, found)
    if not present and not areas:
        return None

    full = not missing and any(not area.missing for area in areas)
    return Match(
        idea,
        "full" if full else "partial",
        found={role: found[role] for role in present},
        named=named,
        missing=missing,
        areas=areas,
    )


def _area_matches(
    hass: HomeAssistant, idea: Idea, found: dict[str, list[State]]
) -> list[AreaMatch]:
    """Return the areas that have any of what an idea about an area needs."""
    area_needs = [need for need in idea.needs if need.same_area]
    by_area: dict[str, dict[str, list[State]]] = defaultdict(lambda: defaultdict(list))
    for need in area_needs:
        for state in found[need.role]:
            if area_id := area_id_of(hass, state.entity_id):
                by_area[area_id][need.role].append(state)

    area_registry = ar.async_get(hass)
    matches = []
    for area_id, in_area in by_area.items():
        if (area := area_registry.async_get_area(area_id)) is None:
            continue
        has = {
            need.role: in_area[need.role]
            for need in area_needs
            if len(in_area[need.role]) >= need.at_least
        }
        if not has:
            continue
        matches.append(
            AreaMatch(
                area_id,
                area.name,
                has,
                [need.what for need in area_needs if need.role not in has],
            )
        )

    # The areas that have it all first, then by name, as a person reads them.
    return sorted(matches, key=lambda area: (bool(area.missing), area.name.casefold()))


def notify_actions(hass: HomeAssistant) -> list[str]:
    """Return the actions that notify a phone, or the one every house has.

    The phones of people first. The companion app runs on a wall tablet or
    a display at a desk too, and a warning on one of those reaches nobody
    who is out. A phone that follows a person goes where that person goes.
    """
    of_people = _notify_actions_of_people(hass)
    phones = sorted(
        (
            f"notify.{service}"
            for service in hass.services.async_services_for_domain("notify")
            if service.startswith(_MOBILE_APP_PREFIX)
        ),
        key=lambda action: (action not in of_people, action),
    )
    return phones or [FALLBACK_NOTIFY]


def _notify_actions_of_people(hass: HomeAssistant) -> set[str]:
    """Return the notify actions of the companion apps that follow a person.

    A person follows device trackers. One of the companion app belongs to
    the entry of that app, whose device name names its notify action.
    """
    entity_registry = er.async_get(hass)
    actions = set()
    for person in hass.states.async_all("person"):
        for tracker in person.attributes.get("device_trackers") or ():
            entry = entity_registry.async_get(tracker)
            if (
                entry is None
                or entry.platform != _MOBILE_APP
                or entry.config_entry_id is None
                or (
                    config_entry := hass.config_entries.async_get_entry(
                        entry.config_entry_id
                    )
                )
                is None
                or not (device_name := config_entry.data.get(_DEVICE_NAME))
            ):
                continue
            actions.add(f"notify.{slugify(f'{_MOBILE_APP_PREFIX}{device_name}')}")
    return actions


def notify_fallback(hass: HomeAssistant) -> dict[str, str] | None:
    """Return that a notification goes to the sidebar, and why, or None.

    Said as a fact, so the assistant can tell the person a phone would hear
    about a leak sooner than a sidebar nobody is looking at.
    """
    if notify_actions(hass) != [FALLBACK_NOTIFY]:
        return None
    return {
        "via": "persistent_notification",
        "why": (
            "No phone has the Home Assistant companion app, so the "
            "notification goes to Home Assistant's own notifications, in its "
            "sidebar."
        ),
    }


@dataclass(frozen=True, slots=True)
class Filling:
    """What goes into the placeholders of one draft."""

    picks: dict[str, list[State]]
    pick_all: frozenset[str]
    left_out: dict[str, list[str]] = field(default_factory=dict)
    area_id: str | None = None
    area_name: str | None = None
    notify: str | None = None
    #: The fields of the person's own notification script, when the draft
    #: notifies through that; None when it notifies directly.
    notify_fields: frozenset[str] | None = None

    def value(self, role: str, part: str | None) -> Any:
        """Return what a placeholder stands for."""
        if role == AREA:
            return self.area_name if part else self.area_id
        if role == NOTIFY:
            return self.notify

        if part == LEFT_OUT:
            return self.left_out.get(role, [])

        states = self.picks[role]
        if part:
            return plain_name(states[0]) or states[0].name
        if role in self.pick_all:
            return [state.entity_id for state in states]
        return states[0].entity_id


def _for_the_sidebar(step: dict[str, Any]) -> dict[str, Any]:
    """Return a notify step of a draft, written for Home Assistant's own notifications.

    A draft is written for the companion app: a `tag` in `data` replaces the
    notification with that tag, and the message `clear_notification` takes
    it away. A persistent notification does both by its ID instead, and
    takes no `data` at all.
    """
    data = step.get("data")
    if not isinstance(data, dict):
        return step

    inner = data.get("data")
    tag = inner.get("tag") if isinstance(inner, dict) else None
    if data.get("message") == _CLEAR_NOTIFICATION:
        return {
            **step,
            "action": "persistent_notification.dismiss",
            "data": {"notification_id": tag},
        }

    written = {key: value for key, value in data.items() if key != "data"}
    if tag is not None:
        written["notification_id"] = tag
    return {**step, "data": written}


def _for_the_script(step: dict[str, Any], fields: frozenset[str]) -> dict[str, Any]:
    """Return a notify step of a draft, written for the person's own script.

    Only what the script takes: its message, its title when it has one. The
    `data` of the companion app is the script's own business.
    """
    data = step.get("data")
    if not isinstance(data, dict):
        return step
    return {**step, "data": {key: data[key] for key in data if key in fields}}


def clears_notifications(template: Any) -> bool:
    """Return whether a draft takes its notification back once all is well.

    A script of the person's own cannot be asked to: it only sends.
    """
    if isinstance(template, list):
        return any(map(clears_notifications, template))
    if not isinstance(template, dict):
        return False

    data = template.get("data")
    if (
        template.get("action") == f"${{{NOTIFY}}}"
        and isinstance(data, dict)
        and data.get("message") == _CLEAR_NOTIFICATION
    ):
        return True
    return any(map(clears_notifications, template.values()))


def fill(template: Any, filling: Filling) -> Any:
    """Return the draft with its placeholders filled in."""
    if isinstance(template, dict):
        if template.get("action") == f"${{{NOTIFY}}}":
            if filling.notify_fields is not None:
                template = _for_the_script(template, filling.notify_fields)
            elif filling.notify == FALLBACK_NOTIFY:
                template = _for_the_sidebar(template)
        return {str(key): fill(value, filling) for key, value in template.items()}
    if isinstance(template, list):
        return [fill(value, filling) for value in template]
    if not isinstance(template, str):
        return template

    # A placeholder on its own takes a list as a list: a list of entity IDs.
    if (whole := _PLACEHOLDER.fullmatch(template)) is not None:
        return filling.value(whole["role"], whole["part"])

    def _text(found: re.Match[str]) -> str:
        value = filling.value(found["role"], found["part"])
        return ", ".join(value) if isinstance(value, list) else str(value)

    return _PLACEHOLDER.sub(_text, str(template))
