"""Spook - Your homie. Whether a house has an idea already, more or less.

An idea of the catalogue can be one the house has already: a leak alert
somebody wrote by hand years ago, a view of the energy, a helper that
counts down to cleaning the vacuum. Suggesting it as new is noise, and
building it next to the old one sends every warning twice.

It is a judgement, never a fact: nothing says what an automation is for.
So it is said with how sure it is, and an idea is never hidden for it. It
goes by four things, each of which says little on its own:

- The same entities: an automation that triggers on, or a script, helper or
  view that works with, an entity this house has for what the idea needs.
- The same job: an automation or script that calls an action of the same
  kind as the idea does. Of the same domain, or one that says something (a
  notification, speech, the person's own notification script, a repair)
  when the idea says something too. A helper of the same kind.
- The same name: its name says much of what the title of the idea, or one
  of the other names people use for it, says.
- What the idea says does its job too, by the words in what an automation
  triggers on or the type of the event it waits for: a washing machine
  that reports its own operation state needs no power sensor read.

A name or those words count twice: they say what it is for. An automation
on the same lights that also turns lights on is one of a dozen lighting
ideas, so the same entities and job alone stay a maybe.

A trigger watches what it names, and what its target holds: an area, a
floor, a label or a device stands for their entities, the way Home
Assistant works them out. Templates are not read: what they render to is
only known once they run.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field
import re
from typing import TYPE_CHECKING, Any, Final, Literal

from homeassistant.components.automation import DOMAIN as AUTOMATION_DOMAIN
from homeassistant.const import (
    ATTR_ENTITY_ID,
    CONF_ACTION,
    CONF_DEVICE_ID,
    CONF_SERVICE,
    CONF_TARGET,
)
from homeassistant.core import valid_entity_id
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.entity_component import DATA_INSTANCES
from homeassistant.helpers.target import (
    TargetSelection,
    async_extract_referenced_entity_ids,
)
from homeassistant.helpers.template import is_template_string

from ..dry_run.verdicts import says_something
from ..search.word_matching import forms, words
from .finding import IDEA_EQUIVALENTS, IDEA_FILLER
from .notification_scripts import named_as_notifying

if TYPE_CHECKING:
    from collections.abc import Iterable, Iterator, Mapping

    from homeassistant.core import HomeAssistant

    from .finding import CatalogueIdea, CatalogueMatch

type Sure = Literal["low", "medium", "high"]

# What every action that only says something is, as a kind.
_SAYS_SOMETHING: Final = "says something"

# What says something to the person too, besides what the dry run counts:
# a repair raised for them to fix, and their own notification script.
_RAISES_A_REPAIR: Final = ("repairs", "create")
_SCRIPT: Final = "script"

# What a target can name. An area, device, floor or label stands for its
# entities.
_TARGET_KEYS: Final = ("area_id", "device_id", "entity_id", "floor_id", "label_id")

# What an event trigger waits for.
_EVENT_TYPE: Final = "event_type"

# Where a step holds more steps. Anything else, like data or event_data,
# is a payload: an "action" in there is a value, not a call.
_HOLDS_STEPS: Final = frozenset(
    {"choose", "default", "else", "parallel", "repeat", "sequence", "then"}
)

# How much each thing found counts. A name, or what the idea says does its
# job too, says what something is for; the same entities or job only that
# it is about the same.
_NAME: Final = 2
_WATCHING: Final = 2
_ENTITIES: Final = 1
_JOB: Final = 1

# How sure, by how much was found together. Below the lowest, nothing.
_SURE: Final[tuple[tuple[int, Sure], ...]] = ((4, "high"), (3, "medium"), (2, "low"))

# A name says the same when it shares this much of a title, and at least
# two words of it.
_NAME_SHARE: Final = 0.6
_NAME_WORDS: Final = 2

# Enough to say what was found, not every automation of the house.
_MOST_FOUND: Final = 3

# What an idea says that tells it says something to the person.
_SAYS_WORDS: Final = re.compile(
    r"\b(notif\w*|alert\w*|remind\w*|tells?|announc\w*|speaks?|says?|message)\b",
    re.IGNORECASE,
)

# The domains of what an idea makes or acts on, by what its need or building
# block names. Not what it only reads, like a sensor.
_ACTS_ON: Final = frozenset(
    {
        "alarm_control_panel",
        "climate",
        "cover",
        "fan",
        "humidifier",
        "lawn_mower",
        "light",
        "lock",
        "media_player",
        "scene",
        "siren",
        "switch",
        "vacuum",
        "valve",
        "water_heater",
    }
)

# Integrations that make helpers in a config entry. Spook's own start with
# spook_.
_HELPER_INTEGRATIONS: Final = frozenset(
    {
        "derivative",
        "filter",
        "generic_hygrostat",
        "generic_thermostat",
        "group",
        "history_stats",
        "integration",
        "min_max",
        "mold_indicator",
        "statistics",
        "switch_as_x",
        "template",
        "threshold",
        "tod",
        "trend",
        "utility_meter",
    }
)

# The helpers that live in a storage collection, and are entities of their
# own domain.
_UI_HELPERS: Final = frozenset(
    {
        "counter",
        "input_boolean",
        "input_button",
        "input_datetime",
        "input_number",
        "input_select",
        "input_text",
        "schedule",
        "timer",
    }
)

_NAME_PATTERN: Final = re.compile(r"\b([a-z_]+)\.([a-z_]+)\b")


def _entity_ids(value: Any) -> set[str]:
    """Return the entity IDs written out in a value, a string or a list.

    Home Assistant also takes one string with the IDs split by commas.
    """
    values = value if isinstance(value, list) else [value]
    return {
        entity_id.strip().lower()
        for found in values
        if isinstance(found, str) and not is_template_string(found)
        for entity_id in found.split(",")
        if entity_id.strip()
    }


def _triggers(config: dict[str, Any]) -> Iterator[dict[str, Any]]:
    """Yield the triggers of an automation, the ones nested in a list too."""
    pending = list(_as_list(config.get("triggers", config.get("trigger"))))
    while pending:
        trigger = pending.pop()
        if not isinstance(trigger, dict) or trigger.get("enabled") is False:
            continue
        if "triggers" in trigger and not ({"trigger", "platform"} & set(trigger)):
            pending.extend(_as_list(trigger["triggers"]))
            continue
        yield trigger


def _as_list(value: Any) -> list[Any]:
    """Return a value as a list, the way a configuration may hold one item."""
    if value is None:
        return []
    return value if isinstance(value, list) else [value]


def _in_target(hass: HomeAssistant, target: dict[str, Any]) -> set[str]:
    """Return the entities a target stands for: named, or by area, floor, label or device.

    Worked out by Home Assistant's own helper. Template values are left out:
    what they render to is only known once they run.
    """
    written = {
        key: sorted(_entity_ids(target[key])) for key in _TARGET_KEYS if key in target
    }
    try:
        selected = async_extract_referenced_entity_ids(
            hass, TargetSelection(written), expand_group=False
        )
    except AttributeError, KeyError, TypeError, ValueError:
        return set(written.get(ATTR_ENTITY_ID, []))
    return selected.referenced | selected.indirectly_referenced


def _of_a_device_trigger(hass: HomeAssistant, trigger: dict[str, Any]) -> set[str]:
    """Return the entity a device trigger watches.

    The editor writes the entity's registry ID there, not its entity ID.
    """
    if CONF_DEVICE_ID not in trigger or not isinstance(
        written := trigger.get(ATTR_ENTITY_ID), str
    ):
        return set()
    resolved = er.async_resolve_entity_id(er.async_get(hass), written)
    return {resolved} if resolved else set()


def watched(hass: HomeAssistant, config: dict[str, Any]) -> set[str]:
    """Return the entities the triggers of an automation watch.

    Those named, and those their target stands for.
    """
    found: set[str] = set()
    for trigger in _triggers(config):
        found |= _entity_ids(trigger.get(ATTR_ENTITY_ID))
        found |= _of_a_device_trigger(hass, trigger)
        if isinstance(target := trigger.get(CONF_TARGET), dict):
            found |= _in_target(hass, target)
    return found


def _event_types(config: dict[str, Any]) -> set[str]:
    """Return the types of the events the triggers of an automation wait for."""
    found: set[str] = set()
    for trigger in _triggers(config):
        found |= _entity_ids(trigger.get(_EVENT_TYPE))
    return found


def _says_the_same(watching: set[str], said: tuple[str, ...]) -> list[str]:
    """Return what is watched that an idea says does its job too, by its words.

    Whole words in the entity ID or event type, underscores read as spaces.
    """
    return sorted(
        found
        for found in watching
        if any(
            re.search(rf"\b{re.escape(word)}\b", found.replace("_", " "))
            for word in said
        )
    )


def _actions(value: Any) -> Iterator[str]:
    """Yield every action an automation calls, as written, wherever it sits."""
    if isinstance(value, list):
        for item in value:
            yield from _actions(item)
        return
    if not isinstance(value, dict) or value.get("enabled") is False:
        return

    action = value.get(CONF_ACTION, value.get(CONF_SERVICE))
    if isinstance(action, str) and "." in action and not is_template_string(action):
        yield action.strip().lower()
    for key, nested in value.items():
        if key in _HOLDS_STEPS:
            yield from _actions(nested)


def kinds_of(actions: Iterable[str]) -> set[str]:
    """Return the kinds of actions: their domain, or that they say something."""
    kinds = set()
    for action in actions:
        domain, _, service = action.partition(".")
        says = (
            says_something(domain, service)
            or (domain, service) == _RAISES_A_REPAIR
            or (domain == _SCRIPT and named_as_notifying(service))
        )
        kinds.add(_SAYS_SOMETHING if says else domain)
    return kinds


def _targets(value: Any) -> Iterator[dict[str, Any]]:
    """Yield what every step of an automation or script targets, as a target.

    The target of an action, or the entity ID it was handed in its data,
    the way older configurations write it.
    """
    if isinstance(value, list):
        for item in value:
            yield from _targets(item)
        return
    if not isinstance(value, dict) or value.get("enabled") is False:
        return

    if CONF_ACTION in value or CONF_SERVICE in value:
        if isinstance(target := value.get(CONF_TARGET), dict):
            yield target
        for holder in (value, value.get("data")):
            if isinstance(holder, dict) and ATTR_ENTITY_ID in holder:
                yield {ATTR_ENTITY_ID: holder[ATTR_ENTITY_ID]}
    for key, nested in value.items():
        if key in _HOLDS_STEPS:
            yield from _targets(nested)


def _acted_on(hass: HomeAssistant, steps: Any) -> set[str]:
    """Return the entities the steps of an automation or script act on."""
    found: set[str] = set()
    for target in _targets(steps):
        found |= _in_target(hass, target)
    return found


def _mentioned(value: Any) -> set[str]:
    """Return every entity ID written anywhere in a value, like helper options."""
    if isinstance(value, dict):
        return set().union(*map(_mentioned, value.values()), set())
    if isinstance(value, list):
        return set().union(*map(_mentioned, value), set())
    if isinstance(value, str) and valid_entity_id(value.strip().lower()):
        return {value.strip().lower()}
    return set()


# Single words that mean the same, each to the first of its group. A word
# of a few, like "washing machine", is left to the search.
_SAME_WORD: Final = {
    word: group[0] for group in IDEA_EQUIVALENTS for word in group if " " not in word
}


def name_words(text: str) -> frozenset[str]:
    """Return the words of a name that say something, the same ones made one.

    Plurals made single, and a word that means the same as another made
    that one: "lamp" is "light", "melding" is "notification".
    """
    found = set()
    for word in words(text.replace("_", " ")):
        if word in IDEA_FILLER or len(word) < 2:  # noqa: PLR2004
            continue
        single = forms(word)[-1]
        found.add(_SAME_WORD.get(single, _SAME_WORD.get(word, single)))
    return frozenset(found)


@dataclass(frozen=True, slots=True)
# All the judgement reads of one thing, in one place.
# pylint: disable-next=too-many-instance-attributes
class HouseThing:
    """An automation, script, helper or view of the house, as the judgement reads it."""

    #: automation, script, helper or dashboard: the kind of idea it can be.
    kind: str
    #: The entity ID, or for a view of a dashboard, the dashboard and view.
    id: str
    name: str
    words: frozenset[str]
    #: What its triggers watch, and the types of the events they wait for.
    watches: frozenset[str] = frozenset()
    #: What it works with: the entities its steps act on, the entities a
    #: helper is made of, or the entities a view shows.
    works_with: frozenset[str] = frozenset()
    #: The actions it calls, and their kinds; for a helper, its own domain.
    actions: frozenset[str] = frozenset()
    jobs: frozenset[str] = frozenset()


@dataclass(slots=True)
class HouseThings:
    """What a house has made, looked up once per answer, and found by word."""

    things: list[HouseThing] = field(default_factory=list)
    _by_entity: dict[str, list[int]] = field(default_factory=lambda: defaultdict(list))
    _by_word: dict[str, list[int]] = field(default_factory=lambda: defaultdict(list))

    def add(self, thing: HouseThing) -> None:
        """Add one thing of the house, and where to find it."""
        index = len(self.things)
        self.things.append(thing)
        for entity_id in thing.watches | thing.works_with:
            self._by_entity[entity_id].append(index)
        for word in thing.words:
            self._by_word[word].append(index)

    def near(
        self, entities: Iterable[str], phrases: Iterable[frozenset[str]]
    ) -> set[int]:
        """Return the things that share an entity, or a word of a phrase, by index."""
        found: set[int] = set()
        for entity_id in entities:
            found.update(self._by_entity.get(entity_id, ()))
        for phrase in phrases:
            for word in phrase:
                found.update(self._by_word.get(word, ()))
        return found


def _automation_things(hass: HomeAssistant) -> Iterator[HouseThing]:
    """Yield every automation of the house that can be read."""
    component = hass.data.get(DATA_INSTANCES, {}).get(AUTOMATION_DOMAIN)
    for automation in list(component.entities) if component else []:
        config = getattr(automation, "raw_config", None)
        if not isinstance(config, dict):
            continue
        steps = config.get("actions", config.get("action"))
        actions = frozenset(_actions(steps))
        yield HouseThing(
            kind="automation",
            id=automation.entity_id,
            name=str(automation.name or automation.entity_id),
            words=name_words(str(config.get("alias") or automation.name or "")),
            watches=frozenset(watched(hass, config) | _event_types(config)),
            works_with=frozenset(_acted_on(hass, steps)),
            actions=actions,
            jobs=frozenset(kinds_of(actions)),
        )


def _script_things(hass: HomeAssistant) -> Iterator[HouseThing]:
    """Yield every script of the house that can be read."""
    component = hass.data.get(DATA_INSTANCES, {}).get(_SCRIPT)
    for script in list(component.entities) if component else []:
        config = getattr(script, "raw_config", None)
        if not isinstance(config, dict):
            continue
        steps = config.get("sequence")
        actions = frozenset(_actions(steps))
        yield HouseThing(
            kind="script",
            id=script.entity_id,
            name=str(script.name or script.entity_id),
            words=name_words(str(config.get("alias") or script.name or "")),
            works_with=frozenset(_acted_on(hass, steps)),
            actions=actions,
            jobs=frozenset(kinds_of(actions)),
        )


def _helper_things(hass: HomeAssistant) -> Iterator[HouseThing]:
    """Yield every helper of the house: of a config entry, or of the UI.

    A helper of a config entry works with the entities its options name.
    """
    for entry in hass.config_entries.async_entries():
        if not (
            entry.domain.startswith("spook_") or entry.domain in _HELPER_INTEGRATIONS
        ):
            continue
        yield HouseThing(
            kind="helper",
            id=entry.entry_id,
            name=entry.title,
            words=name_words(entry.title),
            works_with=frozenset(_mentioned(dict(entry.options))),
            jobs=frozenset({entry.domain}),
        )

    for state in hass.states.async_all(tuple(_UI_HELPERS)):
        yield HouseThing(
            kind="helper",
            id=state.entity_id,
            name=state.name,
            words=name_words(state.name),
            jobs=frozenset({state.domain}),
        )


def _shown(value: Any, known: Mapping[str, Any]) -> set[str]:
    """Return the entities of the house a part of a dashboard shows."""
    if isinstance(value, dict):
        return set().union(*(_shown(nested, known) for nested in value.values()), set())
    if isinstance(value, list):
        return set().union(*(_shown(nested, known) for nested in value), set())
    if isinstance(value, str) and value in known:
        return {value}
    return set()


async def _async_view_things(hass: HomeAssistant) -> list[HouseThing]:
    """Return every view of every dashboard that can be read, as a thing.

    A view is what a dashboard idea is, mostly: its title, and what it shows.
    """
    # pylint: disable-next=import-outside-toplevel
    from ..ectoplasms.lovelace.dashboards import async_dashboard_configs  # noqa: PLC0415

    lovelace = hass.data.get("lovelace")
    if lovelace is None:
        return []

    known = {state.entity_id: state for state in hass.states.async_all()}
    things = []
    async for dashboard, url_path, config in async_dashboard_configs(
        lovelace.dashboards
    ):
        if not isinstance(config, dict):
            continue
        title = str((dashboard.config or {}).get("title") or url_path)
        for number, view in enumerate(config.get("views") or []):
            if not isinstance(view, dict):
                continue
            name = str(view.get("title") or view.get("path") or title)
            things.append(
                HouseThing(
                    kind="dashboard",
                    id=f"{url_path}/{view.get('path') or number}",
                    name=f"{title}: {name}" if name != title else title,
                    words=name_words(f"{title} {name}"),
                    works_with=frozenset(_shown(view, known)),
                )
            )
    return things


async def async_house_things(hass: HomeAssistant) -> HouseThings:
    """Return what the house has made that an idea could be, once per answer."""
    found = HouseThings()
    for thing in (
        *_automation_things(hass),
        *_script_things(hass),
        *_helper_things(hass),
        *await _async_view_things(hass),
    ):
        found.add(thing)
    return found


@dataclass(frozen=True, slots=True)
class IdeaJob:
    """What an idea does, as the judgement compares it."""

    #: The kinds of the actions it calls, or of the helper it makes.
    jobs: frozenset[str]
    #: Its title and the other names people use for it, each as its words.
    phrases: tuple[frozenset[str], ...]


def idea_job(idea: CatalogueIdea) -> IdeaJob:
    """Return what an idea does: the kinds of what it calls, and its names."""
    text = " ".join((*idea.building_blocks, *idea.spook))
    jobs: set[str] = set()
    for domain, service in _NAME_PATTERN.findall(text.casefold()):
        if domain in _ACTS_ON:
            jobs.add(domain)
        elif (
            says_something(domain, service)
            or (domain, service) == _RAISES_A_REPAIR
            or domain == "notify"
        ):
            jobs.add(_SAYS_SOMETHING)

    for need in idea.needs:
        jobs.update(
            kind.wanted.domain for kind in need.kinds if kind.wanted.domain in _ACTS_ON
        )
    if idea.category == "notifications" or _SAYS_WORDS.search(idea.what):
        jobs.add(_SAYS_SOMETHING)

    # A helper idea is the helper it makes: Spook's, or one of the UI.
    if idea.kind == "helper":
        jobs = {name for name in idea.spook if name.startswith("spook_")}
        jobs.update(
            domain
            for domain in (*_UI_HELPERS, *_HELPER_INTEGRATIONS)
            if re.search(rf"\b{domain}\b", text.casefold())
        )

    phrases = tuple(
        phrase
        for phrase in map(name_words, (idea.title, *idea.aliases))
        if len(phrase) >= _NAME_WORDS
    )
    return IdeaJob(frozenset(jobs), phrases)


def _same_name(thing: HouseThing, phrases: Iterable[frozenset[str]]) -> bool:
    """Return whether a name says much of what a title of the idea says."""
    for phrase in phrases:
        shared = len(phrase & thing.words)
        if shared >= _NAME_WORDS and shared / len(phrase) >= _NAME_SHARE:
            return True
    return False


@dataclass(frozen=True, slots=True)
class Covered:
    """Something of the house that may do what an idea does already."""

    thing: HouseThing
    sure: Sure
    strength: int
    why: str

    def as_dict(self) -> dict[str, Any]:
        """Return it for an answer."""
        return {
            "kind": self.thing.kind,
            "id": self.thing.id,
            "name": self.thing.name,
            "sure": self.sure,
            "why": self.why,
        }


def _judge(
    thing: HouseThing, idea: CatalogueIdea, job: IdeaJob, entities: set[str]
) -> Covered | None:
    """Return how sure a thing of the house does what an idea does, or None."""
    strength = 0
    why = []
    if _same_name(thing, job.phrases):
        strength += _NAME
        why.append(f"its name says much the same as {idea.title!r}")

    if idea.covered_when_watching and (
        said := _says_the_same(set(thing.watches), idea.covered_when_watching)
    ):
        strength += _WATCHING
        why.append(f"it triggers on {', '.join(said[:2])}, which does the same job")

    if shared := sorted((thing.watches | thing.works_with) & entities):
        strength += _ENTITIES
        more = f" and {len(shared) - 2} more" if len(shared) > 2 else ""  # noqa: PLR2004
        why.append(f"it works with {', '.join(shared[:2])}{more}")

    if job.jobs and (same := thing.jobs & job.jobs):
        strength += _JOB
        called = sorted(
            action for action in thing.actions if kinds_of([action]) & same
        ) or sorted(same)
        why.append(
            f"it {'is' if thing.kind == 'helper' else 'calls'} {', '.join(called[:2])}"
        )

    sure = next((sure for least, sure in _SURE if strength >= least), None)
    if sure is None:
        return None
    return Covered(thing, sure, strength, "; ".join(why).capitalize() + ".")


def already_covered_by(
    house: HouseThings, match: CatalogueMatch, job: IdeaJob | None = None
) -> list[Covered]:
    """Return what in the house may do what an idea does already, surest first.

    Only things of the kind the idea makes: an automation idea is judged
    against the automations of the house, a dashboard idea against its views.
    """
    idea = match.idea
    job = job or idea_job(idea)
    entities = match.entities
    found = [
        covered
        for index in house.near(entities, job.phrases)
        if (thing := house.things[index]).kind == idea.kind
        and (covered := _judge(thing, idea, job, entities)) is not None
    ]
    # Words that do the job too are only found by reading what is watched.
    if idea.covered_when_watching:
        seen = {covered.thing.id for covered in found}
        found += [
            covered
            for thing in house.things
            if thing.kind == idea.kind
            and thing.id not in seen
            and (covered := _judge(thing, idea, job, entities)) is not None
        ]

    found.sort(key=lambda covered: (-covered.strength, covered.thing.id))
    return found[:_MOST_FOUND]
