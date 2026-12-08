"""Spook - Your homie. Finding what Home Assistant can do, by what people call it.

A model asks to dim the lights, or what to use for "when the sun sets", and
has to land on `light.turn_on` or the `sun.sunset` trigger. This searches
every action, trigger and condition Home Assistant has in this house, by
their names and descriptions in the house's language and in English, the
integration they come from, and their fields. The classic triggers and
conditions, like `state` or `time`, and the building blocks of a script,
like `delay`, Home Assistant only describes in its frontend. Those come
from a short list kept by hand. So do the helpers, Home Assistant's and
Spook's, found by the needs each one answers: `ui_helpers/needs.py`.

The words are matched by the engine the home search runs on, in
`word_search`, with words of its own: `catalog_search_words`.

The index is built at the first search: read on the event loop, made ready
off it. It is built again when actions come or go, when an integration
loads, and when the house's language changes. Never when Spook sets up.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
import itertools
import re
from types import MappingProxyType
from typing import TYPE_CHECKING, Any, Final

from homeassistant.const import (
    EVENT_COMPONENT_LOADED,
    EVENT_CORE_CONFIG_UPDATE,
    EVENT_SERVICE_REGISTERED,
    EVENT_SERVICE_REMOVED,
)
from homeassistant.core import callback
from homeassistant.helpers import (
    condition as condition_helper,
    service as service_helper,
    translation,
    trigger as trigger_helper,
)
from homeassistant.loader import Integration, async_get_integrations
from homeassistant.util.hass_dict import HassKey

from ..ui_helpers.needs import HELPER_EQUIVALENTS, HELPERS
from .catalog_search_words import (
    ACTION,
    CATALOG_EQUIVALENTS,
    CATALOG_FILLER,
    CATALOG_GENERIC,
    CATALOG_SYNONYMS,
    CLASSICS,
    CONDITION,
    DOMAIN_KINDS,
    HELPER,
    ITEM_KINDS,
    NUMBER_WORDS,
    RECURRING,
    TRIGGER,
    Classic,
)
from .word_matching import forms, words
from .word_search import (
    DETAILS,
    NAMED,
    NEAR,
    Entry,
    Hit,
    KeptIndex,
    Place,
    Vocabulary,
    WordIndex,
    as_key,
    fold,
)

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable, Iterator, Sequence

    from homeassistant.core import CALLBACK_TYPE, HomeAssistant

DATA_CATALOG_SEARCH: HassKey[CatalogSearch] = HassKey("spook_catalog_search")

# What the search finds, in the order a tie is settled in.
KINDS: Final = (ACTION, TRIGGER, CONDITION, HELPER)

_ENGLISH = "en"

# How well a word matched, by where, with 1 for a whole word of the name. The
# name in English counts as much as the one in the house's language: models
# often ask in English whatever the house speaks. Then the words people use
# for a classic one, the ID, the integration and what it does. The fields
# are details.
_NAME = 1.0
_OTHER_WORDS = 0.9
_ID = 0.8
_INTEGRATION = 0.5
_DESCRIPTION = 0.5
_FIELD = 0.4
_FIELD_DESCRIPTION = 0.3

# A question that reads as a command wants an action, one that starts with
# "when" a trigger, with "if" a condition: that kind counts this much more.
# A tilt, not a filter: "lights on" still finds the trigger for a light
# turning on, after the actions. A word like "when" also counts against the
# other kinds, the way a word for a kind of thing does, unless an item is
# named exactly.
_TILT = 1.2

# A question that names every word of an item's name names that item more
# than its siblings with a word more: "select an option" is Select option
# before Select next option. Up to this much more, by the share of the
# name the question has.
_WHOLE_NAME = 0.2

# Words that name what kind of item is wanted, or when, not what it is about.
_NOT_ABOUT_A_THING = frozenset({*KINDS, RECURRING})

# A description is cut at the end of its first sentence, or at this length.
_SHORT_DESCRIPTION = 160
_SENTENCE_END = re.compile(r"(?<=[.!?])\s")

# What an item or a field without more to say holds: nothing, shared.
_NOTHING: Mapping[str, Any] = MappingProxyType({})

_VOCABULARY = Vocabulary.from_tables(
    synonyms=CATALOG_SYNONYMS,
    generic=CATALOG_GENERIC,
    equivalents=(*CATALOG_EQUIVALENTS, *HELPER_EQUIVALENTS),
    filler=CATALOG_FILLER,
)


@dataclass(frozen=True, slots=True, kw_only=True)
class Field:
    """A field of an action, or an option of a trigger or a condition."""

    key: str
    required: bool = False
    #: Its name and description, in the house's language and in English.
    names: tuple[str, ...] = ()
    descriptions: tuple[str, ...] = ()
    #: What Home Assistant describes of it, as it does: its selector,
    #: default, example and filter. Shown in detail, never searched.
    config: Mapping[str, Any] = _NOTHING
    #: The section of the form it is in, by key, if any.
    section: str | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class Section:
    """A group of fields of an action, folded away or not in the editor."""

    key: str
    name: str
    collapsed: bool = False


@dataclass(frozen=True, slots=True, kw_only=True)
# Everything the search looks at, or shows, in one place.
# pylint: disable-next=too-many-instance-attributes
class CatalogItem:
    """An action, trigger, condition or helper Home Assistant has in this house."""

    #: One of KINDS.
    kind: str
    #: What an automation calls it: `light.turn_on`, `sun.sunset`, `state`.
    id: str
    #: The integration it comes from, by domain and by name.
    domain: str
    integration: str
    name: str
    description: str = ""
    #: The same, in English, when the house speaks another language.
    english_name: str = ""
    english_description: str = ""
    #: Other words for it, of one kept by hand.
    other_words: tuple[str, ...] = ()
    fields: tuple[Field, ...] = ()
    #: What it acts on, as Home Assistant describes it, or None for nothing.
    target: Mapping[str, Any] | None = None
    #: Whether an action answers, and whether it has to be asked to.
    response: str | None = None
    #: A step of a script, written as a key: `delay`, `repeat`.
    building_block: bool = False
    #: The kinds of entity a helper makes, like `sensor` or `switch`.
    makes: tuple[str, ...] = ()
    #: The sections its fields are grouped in, in their order.
    sections: tuple[Section, ...] = ()
    #: A trigger or condition Home Assistant describes, written with its
    #: options under `options:`. A classic one has them next to its ID.
    described: bool = False


@dataclass(frozen=True, slots=True)
# All Home Assistant hands over, in one place.
# pylint: disable-next=too-many-instance-attributes
class CatalogSource:
    """What the catalog is read from, as Home Assistant hands it over."""

    actions: Mapping[str, Mapping[str, Any]]
    #: Triggers and conditions, by key, with the integration each is of.
    triggers: Mapping[str, Mapping[str, Any] | None]
    trigger_domains: Mapping[str, str]
    conditions: Mapping[str, Mapping[str, Any] | None]
    condition_domains: Mapping[str, str]
    #: The texts of each, in the house's language and in English.
    translations: Mapping[str, Mapping[str, str]]
    english: Mapping[str, Mapping[str, str]]
    #: What is loaded, and the name of each integration.
    components: frozenset[str]
    integration_names: Mapping[str, str]


def short(text: str) -> str:
    """Return the first sentence of a text, or its start when that is long."""
    text = " ".join(text.split())
    sentence = _SENTENCE_END.split(text, maxsplit=1)[0]
    if len(sentence) <= _SHORT_DESCRIPTION:
        return sentence
    return f"{sentence[: _SHORT_DESCRIPTION - 1].rstrip()}…"


def _as_list(value: Any) -> list[Any]:
    """Return a value of a description that may be one or a list, as a list."""
    if value is None:
        return []
    if isinstance(value, list):
        return value
    return [value]


def target_summary(target: Mapping[str, Any]) -> dict[str, list[str]]:
    """Return what a target takes, short: domains, device classes, integrations.

    Home Assistant writes a filter as one or a list, and a value in it as
    one or a list too. Empty for a target that takes anything.
    """
    summary: dict[str, list[str]] = {}
    for selector in ("entity", "device"):
        for entity_filter in _as_list(target.get(selector)):
            if not isinstance(entity_filter, Mapping):
                continue
            for key, name in (
                ("domain", "domains"),
                ("device_class", "device_classes"),
                ("integration", "integrations"),
            ):
                found = summary.setdefault(name, [])
                found.extend(
                    value
                    for value in _as_list(entity_filter.get(key))
                    if value not in found
                )
    return {name: values for name, values in summary.items() if values}


def _flat_fields(
    fields: Mapping[str, Any], section: str | None = None
) -> Iterator[tuple[str, Mapping[str, Any], str | None]]:
    """Yield the fields of a description, including those inside sections.

    Each with the section it is in: a section only groups fields in the
    editor, the action takes them all side by side.
    """
    for key, config in fields.items():
        if not isinstance(config, Mapping):
            continue
        if "fields" in config:
            yield from _flat_fields(config["fields"], key)
        else:
            yield key, config, section


# What a classic trigger is listed under by Home Assistant, where that is not
# its own ID: `homeassistant` has `state`, `time` and more, and
# `device_automation` has `device`.
_CLASSIC_PLATFORMS = frozenset(
    classic.needs for classic in CLASSICS if classic.needs is not None
)


def _filled(text: str, placeholders: Mapping[str, str]) -> str:
    """Return a text with the placeholders an action gave filled in."""
    for placeholder, value in placeholders.items():
        text = text.replace(f"{{{placeholder}}}", value)
    return text


def _response(description: Mapping[str, Any]) -> str | None:
    """Return whether an action answers: always, when asked, or None."""
    if (answers := description.get("response")) is None:
        return None
    return "optional" if answers.get("optional") else "always"


def _texts(*texts: str) -> tuple[str, ...]:
    """Return the texts that say something, each once."""
    return tuple(dict.fromkeys(text for text in texts if text))


class _Reader:
    """Reads the items of a catalog source, in two languages at once."""

    def __init__(self, source: CatalogSource) -> None:
        """Get ready to read the source."""
        self._source = source

    def _text(
        self,
        category: str,
        key: str,
        own: str | None,
        placeholders: Mapping[str, str],
    ) -> tuple[str, str]:
        """Return a text in the house's language and in English.

        The translations first, the way the automation editor has it: what
        a description says itself is in English, if anything. A script has
        no translations, and names itself and its fields.
        """
        english = self._source.english[category].get(key) or own or ""
        translated = self._source.translations[category].get(key) or english
        return _filled(translated, placeholders), _filled(english, placeholders)

    def _name(self, domain: str) -> str:
        """Return the name of an integration, or its domain if it has none."""
        return self._source.integration_names.get(domain, domain)

    def _fields(
        self,
        category: str,
        prefix: str,
        description: Mapping[str, Any],
        placeholders: Mapping[str, str],
    ) -> tuple[Field, ...]:
        """Return the fields of a description, with their texts."""
        fields = []
        for key, config, section in _flat_fields(description.get("fields") or {}):
            names = self._text(
                category,
                f"{prefix}.fields.{key}.name",
                config.get("name"),
                placeholders,
            )
            descriptions = self._text(
                category,
                f"{prefix}.fields.{key}.description",
                config.get("description"),
                placeholders,
            )
            fields.append(
                Field(
                    key=key,
                    required=bool(config.get("required")),
                    names=_texts(*names),
                    descriptions=_texts(*descriptions),
                    config=config,
                    section=section,
                )
            )
        return tuple(fields)

    def _sections(
        self,
        category: str,
        prefix: str,
        description: Mapping[str, Any],
        placeholders: Mapping[str, str],
    ) -> tuple[Section, ...]:
        """Return the sections of a description, named in the house's language."""
        return tuple(
            Section(
                key=key,
                name=self._text(
                    category,
                    f"{prefix}.sections.{key}.name",
                    config.get("name"),
                    placeholders,
                )[0]
                or key,
                collapsed=bool(config.get("collapsed")),
            )
            for key, config in (description.get("fields") or {}).items()
            if isinstance(config, Mapping) and "fields" in config
        )

    # pylint: disable-next=too-many-arguments
    def _item(  # noqa: PLR0913
        self,
        kind: str,
        item_id: str,
        domain: str,
        *,
        category: str,
        prefix: str,
        description: Mapping[str, Any],
        described: bool = False,
    ) -> CatalogItem:
        """Return an item of a description Home Assistant has of it."""
        placeholders = description.get("description_placeholders", {})
        name, english_name = self._text(
            category, f"{prefix}.name", description.get("name"), placeholders
        )
        about, english_about = self._text(
            category,
            f"{prefix}.description",
            description.get("description"),
            placeholders,
        )

        # A classic trigger nobody describes is only its platform: the
        # integration it is of.
        fallback = self._name(domain) if item_id == domain else item_id
        target = description.get("target")
        return CatalogItem(
            kind=kind,
            id=item_id,
            domain=domain,
            integration=self._name(domain),
            name=name or fallback,
            description=about,
            english_name=english_name,
            english_description=english_about,
            fields=self._fields(category, prefix, description, placeholders),
            target=target if isinstance(target, Mapping) else None,
            response=_response(description),
            sections=self._sections(category, prefix, description, placeholders),
            described=described,
        )

    def actions(self) -> Iterator[CatalogItem]:
        """Yield every action, with its translations."""
        for domain, actions in self._source.actions.items():
            for action, description in actions.items():
                yield self._item(
                    ACTION,
                    f"{domain}.{action}",
                    domain,
                    category="services",
                    prefix=f"component.{domain}.services.{action}",
                    description=description,
                )

    def described(
        self,
        kind: str,
        category: str,
        descriptions: Mapping[str, Mapping[str, Any] | None],
        domains: Mapping[str, str],
    ) -> Iterator[CatalogItem]:
        """Yield the triggers or conditions Home Assistant describes.

        The key of a newer one is its integration and a name, like
        `sun.sunset`. A classic one is only its platform, and has no
        description: those come from the list kept by hand. One that list
        does not know is still found, by its integration.
        """
        known = {classic.id for classic in CLASSICS if classic.kind == kind}
        for key, description in descriptions.items():
            domain = domains.get(key, key.partition(".")[0])
            if description is None and (key in known or key in _CLASSIC_PLATFORMS):
                continue

            relative = key.removeprefix(f"{domain}.")
            yield self._item(
                kind,
                key,
                domain,
                category=category,
                prefix=f"component.{domain}.{category}.{relative}",
                description=description or {},
                described=description is not None,
            )

    def classics(self) -> Iterator[CatalogItem]:
        """Yield the classic triggers, conditions and building blocks there are."""
        for classic in CLASSICS:
            if classic.needs is not None and not self._there(classic):
                continue
            domain = classic.needs or "homeassistant"
            yield CatalogItem(
                kind=classic.kind,
                id=classic.id,
                domain=domain,
                integration=self._name(domain),
                name=classic.name,
                description=classic.description,
                other_words=classic.words,
                fields=tuple(
                    [Field(key=key, required=True) for key in classic.required]
                    + [Field(key=key) for key in classic.optional]
                ),
                building_block=classic.kind == ACTION,
            )

    def _there(self, classic: Classic) -> bool:
        """Return whether what a classic one needs is there.

        Home Assistant lists a classic trigger under the integration that
        has it, a classic condition under its own name.
        """
        if classic.kind == TRIGGER:
            return classic.needs in self._source.trigger_domains
        if classic.kind == CONDITION:
            return classic.id in self._source.condition_domains
        return classic.needs in self._source.components


def _helpers() -> Iterator[CatalogItem]:
    """Yield the helpers there are, Home Assistant's and Spook's.

    Every one of them can be made in any house, so all of them, from the
    list of needs kept by hand. Found by what people need them for.
    """
    for helper in HELPERS:
        yield CatalogItem(
            kind=HELPER,
            id=helper.domain,
            domain=helper.domain,
            integration=helper.made_by,
            name=helper.name,
            description=helper.why,
            other_words=(*helper.needs, *helper.words),
            makes=helper.makes,
        )


def read_items(source: CatalogSource) -> list[CatalogItem]:
    """Return every item of a catalog source. Plain work, off the event loop."""
    reader = _Reader(source)
    return [
        *reader.actions(),
        *reader.described(TRIGGER, "triggers", source.triggers, source.trigger_domains),
        *reader.described(
            CONDITION, "conditions", source.conditions, source.condition_domains
        ),
        *reader.classics(),
        *_helpers(),
    ]


def _places(item: CatalogItem) -> list[Place]:
    """Return the places the search looks in: weight, texts, why, and role.

    Its names, the ID, other words for it, its integration and what it
    does. Then the names and descriptions of its fields, as details.
    """
    places = [Place(_NAME, [item.name], "name", NAMED)]
    if item.english_name and item.english_name != item.name:
        places.append(Place(_NAME, [item.english_name], "English name", NAMED))
    places.append(Place(_ID, [item.id], "ID", NAMED))
    places.extend(
        Place(_OTHER_WORDS, [word], f"also called '{word}'", NAMED)
        for word in item.other_words
    )
    places.append(
        Place(
            _INTEGRATION,
            _texts(item.integration, item.domain),
            f"integration '{item.integration}'",
            NEAR,
        )
    )
    if about := _texts(item.description, item.english_description):
        places.append(Place(_DESCRIPTION, about, "description", NEAR))

    field_names = [text for field in item.fields for text in (field.key, *field.names)]
    if field_names:
        places.append(Place(_FIELD, field_names, "a field", DETAILS))
    field_descriptions = [text for field in item.fields for text in field.descriptions]
    if field_descriptions:
        places.append(
            Place(
                _FIELD_DESCRIPTION, field_descriptions, "a field's description", DETAILS
            )
        )
    return places


def _kinds(item: CatalogItem) -> dict[str, str]:
    """Return what an item is, and what it acts on, as words, and why.

    An action is an action, and of its integration: `light.turn_on` is a
    light action. What its target takes counts too, and the kinds of thing
    that domain covers: an action on a cover opens a garage door. A helper
    is of the kinds of entity it makes: an inverse is about a switch.
    """
    kinds = {item.kind: item.kind}
    kinds.update((kind, kind) for kind in ITEM_KINDS.get((item.kind, item.id), ()))
    domains = [item.domain, *item.makes]
    if item.target is not None:
        summary = target_summary(item.target)
        domains.extend(summary.get("domains", []))
        for device_class in summary.get("device_classes", []):
            kinds.setdefault(as_key(device_class), f"acts on {device_class}")

    for domain in dict.fromkeys(domains):
        kinds.setdefault(as_key(domain), f"acts on {domain}")
        for kind in DOMAIN_KINDS.get(domain, ()):
            kinds.setdefault(as_key(kind), f"acts on {kind}")
    return kinds


def _entry(item: CatalogItem) -> Entry[CatalogItem]:
    """Return an item, ready for the places the search looks in.

    Named exactly by its names or its ID. Not by its other words: those
    are words people use for it, like `night` for the sun, not names.
    """
    return Entry(
        item,
        _places(item),
        _kinds(item),
        exact=(item.name, item.english_name, item.id),
    )


def _wanted_kinds(queries: Sequence[str]) -> frozenset[str]:
    """Return the kinds a question reads as asking for.

    A trigger for "when" or "wanneer", a condition for "if" or "only", and
    both for the Dutch "als" and the German "wenn". Without any of those, it
    reads as a command, which wants an action.
    """
    wanted = {
        kind
        for query in queries
        for word in words(fold(query))
        for kind in _VOCABULARY.synonyms.get(word, ())
        if kind in (TRIGGER, CONDITION)
    }
    return frozenset(wanted or {ACTION})


def _name_share(name: str, asked: frozenset[str]) -> float:
    """Return the share of the words of a name the question asked for.

    Every word counts, the little ones too: Turn on for is not named by
    "turn on" as fully as Turn on is. Two words joined count both: `Turn
    on` is `turnon`.
    """
    named = words(fold(name))
    if not named:
        return 0.0

    covered: set[int] = set()
    for position, word in enumerate(named):
        if word in asked or any(form in asked for form in forms(word)):
            covered.add(position)
        if "".join(named[position : position + 2]) in asked:
            covered.update(range(position, min(position + 2, len(named))))
    return len(covered) / len(named)


# An ID like `light.turn_on` or `script.bedroom_lights_2`, as typed.
_AN_ID: Final = re.compile(r"[a-z0-9_]+\.[a-z0-9_]+", re.IGNORECASE)


def _cleaned(query: str) -> str:
    """Return a query without its numbers, and without Home Assistant named along.

    A number says how much, not what to do: "set the thermostat to 21
    degrees" is about a temperature, and no name has a 21 in it. Written
    out, "every five minutes", just as much.

    Everything here is Home Assistant's, so "turn on the lights in home
    assistant" is about the lights. Only the two words together: a `home`
    on its own is where people are. A query of nothing but Home Assistant
    keeps it, and finds Home Assistant's own.

    An ID asked for as it is stays whole: `script.bedroom_lights_2` is not
    its twin ending in 1.
    """
    if _AN_ID.fullmatch(query.strip()):
        return query.strip()

    kept = [
        word for word in words(query) if not word.isdigit() and word not in NUMBER_WORDS
    ]

    without: list[str] = []
    position = 0
    while position < len(kept):
        if kept[position : position + 2] == ["home", "assistant"]:
            position += 2
            continue
        without.append(kept[position])
        position += 1
    return " ".join(without or kept)


def _of_integration(item: CatalogItem, wanted: str) -> bool:
    """Return whether an item is of an integration, by domain or name, case aside.

    A helper by its domain only: its integration is who makes it, and
    "Home Assistant" is not an integration that has any one helper.
    """
    if item.kind == HELPER:
        return wanted == item.domain
    return wanted in (item.domain, item.integration.casefold())


class CatalogIndex:
    """Everything Home Assistant can do in the house, ready to be searched."""

    def __init__(self, items: Iterable[CatalogItem]) -> None:
        """Get every item ready, and learn the words. Off the event loop."""
        self._index = WordIndex(map(_entry, items), _VOCABULARY)

    @classmethod
    def from_source(cls, source: CatalogSource) -> CatalogIndex:
        """Return the index of a catalog source."""
        return cls(read_items(source))

    @property
    def items(self) -> list[CatalogItem]:
        """Return every item in the index."""
        return [entry.thing for entry in self._index.entries]

    def has_integration(self, integration: str) -> bool:
        """Return whether an integration, by domain or name, has any item."""
        wanted = integration.strip().casefold()
        return any(_of_integration(item, wanted) for item in self.items)

    def _asked_words(self, queries: Sequence[str]) -> frozenset[str]:
        """Return every word the queries ask for, the way the search reads it.

        Its forms, what means the same, the kinds it is a word for, and
        what it may be a typo of. Words
        next to each other joined too: `turn on` is `turnon`, which means
        the same as `aanzetten`.
        """
        asked: set[str] = set()
        for query in queries:
            typed = words(fold(query))
            joined = ["".join(pair) for pair in itertools.pairwise(typed)]
            for text, typo in (
                *((text, True) for text in typed),
                *((text, False) for text in joined),
            ):
                word = self._index.word(text, typo=typo)
                asked.update(
                    word.whole,
                    word.equivalents,
                    word.fixes,
                    word.synonyms,
                    word.fix_synonyms,
                )
        return frozenset(asked)

    def _concepts(self, queries: Sequence[str]) -> list[str]:
        """Return the words of the queries that name a kind of thing, like a light.

        Not a word for the kind of item, like "when" for a trigger.
        """
        concepts: list[str] = []
        for query in queries:
            for text in words(fold(query)):
                word = self._index.word(text, typo=False)
                kinds = set(word.synonyms) or set(word.whole)
                if (
                    word.names_kind
                    and not kinds <= _NOT_ABOUT_A_THING
                    and text not in concepts
                ):
                    concepts.append(text)
        return concepts

    def search(
        self,
        queries: Sequence[str],
        *,
        kind: str | None = None,
        integration: str | None = None,
    ) -> list[Hit[CatalogItem]]:
        """Return what matches any of the phrasings, best first.

        Every word of a phrasing has to match the item, in one place or
        another, except words that say little, numbers, and Home Assistant
        named along. Of the
        phrasings, the best counts. Only when nothing matches every word,
        what matches all but a word or so is found instead, marked partial.
        A question about two kinds of thing, like a light and motion, then
        has what is about each take turns.
        Ties go to the kind, in the order of KINDS, then the shorter name:
        the words matched more of it. "turn on" is Turn on switch more than
        it is Turn on switch for a while.

        The integration is its domain or its name, case aside.
        """
        queries = [_cleaned(query) for query in queries]
        query = self._index.query(queries)
        wanted = integration.strip().casefold() if integration else None
        candidates = [
            entry
            for entry in self._index.entries
            if kind in (None, entry.thing.kind)
            and (wanted is None or _of_integration(entry.thing, wanted))
        ]
        hits, partly = query.hits(candidates)
        wanted = _wanted_kinds(queries)
        asked = self._asked_words(queries)

        def weight(hit: Hit[CatalogItem]) -> float:
            item = hit.thing
            named = max(
                _name_share(item.name, asked), _name_share(item.english_name, asked)
            )
            return (
                hit.score
                * (1 + _WHOLE_NAME * named)
                * (_TILT if item.kind in wanted else 1.0)
            )

        def ranked(found: list[Hit[CatalogItem]]) -> list[Hit[CatalogItem]]:
            return sorted(
                found,
                key=lambda hit: (
                    -weight(hit),
                    KINDS.index(hit.thing.kind),
                    len(hit.thing.name),
                    hit.thing.name.casefold(),
                    hit.thing.id,
                ),
            )

        if not partly:
            return ranked(hits)
        return self._taking_turns(queries, candidates, hits, ranked)

    def _taking_turns(
        self,
        queries: Sequence[str],
        candidates: list[Entry[CatalogItem]],
        hits: list[Hit[CatalogItem]],
        ranked: Callable[[list[Hit[CatalogItem]]], list[Hit[CatalogItem]]],
    ) -> list[Hit[CatalogItem]]:
        """Return the partial hits, with what is about each kind of thing taking turns.

        "Keep the light on while there is motion" is about a light and about
        motion. What matches the most words is about one of them, the light,
        so what is about the other one takes turns with it.

        Only what comes first says what the partial hits are about. A motion
        item far down below the lights does not make them about motion. A
        thing in more than one turn comes once, the first time, and keeps
        the score and the why of its partial hit when it has one.
        """
        first = ranked(hits)
        turns = [first]
        concepts = self._concepts(queries)
        partial = {id(hit.thing): hit for hit in hits}
        for concept in concepts if len(concepts) > 1 else ():
            about, _ = self._index.query([concept]).hits(candidates)
            if first and any(hit.thing is first[0].thing for hit in about):
                continue

            missing = tuple(
                f"no match for '{other}'" for other in concepts if other != concept
            )
            turns.append(
                [
                    partial.get(id(hit.thing))
                    or Hit(hit.thing, hit.score, (*hit.why, *missing), partial=True)
                    for hit in ranked(about)
                ]
            )

        return _once_each(
            hit
            for hits_in_turn in itertools.zip_longest(*turns)
            for hit in hits_in_turn
            if hit is not None
        )


def _once_each(hits: Iterable[Hit[CatalogItem]]) -> list[Hit[CatalogItem]]:
    """Return the hits in their order, each thing only the first time."""
    seen: set[int] = set()
    once: list[Hit[CatalogItem]] = []
    for hit in hits:
        if id(hit.thing) in seen:
            continue

        seen.add(id(hit.thing))
        once.append(hit)
    return once


async def _async_integration_names(
    hass: HomeAssistant, domains: Iterable[str]
) -> dict[str, str]:
    """Return the name of each integration that has one."""
    found = await async_get_integrations(hass, domains)
    return {
        domain: integration.name
        for domain, integration in found.items()
        if isinstance(integration, Integration)
    }


async def _async_translations(
    hass: HomeAssistant, language: str, integrations: dict[str, set[str]]
) -> dict[str, dict[str, str]]:
    """Return the texts of actions, triggers and conditions in a language."""
    return {
        category: await translation.async_get_translations(
            hass, language, category, domains
        )
        for category, domains in integrations.items()
    }


async def async_read_source(hass: HomeAssistant) -> CatalogSource:
    """Return what Home Assistant knows of what it can do, as plain data.

    Read on the event loop, where it lives. Home Assistant keeps the
    descriptions and translations it loaded, so after the first time
    this is quick.
    """
    language = hass.config.language
    actions = await service_helper.async_get_all_descriptions(hass)
    triggers = await trigger_helper.async_get_all_descriptions(hass)
    conditions = await condition_helper.async_get_all_descriptions(hass)
    trigger_domains = dict(hass.data.get(trigger_helper.TRIGGERS, {}))
    condition_domains = dict(hass.data.get(condition_helper.CONDITIONS, {}))

    integrations = {
        "services": set(actions),
        "triggers": set(trigger_domains.values()),
        "conditions": set(condition_domains.values()),
    }
    english = await _async_translations(hass, _ENGLISH, integrations)
    translations = (
        english
        if language == _ENGLISH
        else await _async_translations(hass, language, integrations)
    )

    return CatalogSource(
        actions=actions,
        triggers=triggers,
        trigger_domains=trigger_domains,
        conditions=conditions,
        condition_domains=condition_domains,
        translations=translations,
        english=english,
        components=frozenset(hass.config.components),
        integration_names=await _async_integration_names(
            hass,
            set().union(*integrations.values())
            | {classic.needs or "homeassistant" for classic in CLASSICS},
        ),
    )


@callback
def _language_changed(event_data: Mapping[str, Any]) -> bool:
    """Return whether a change of the core configuration is of the language."""
    return "language" in event_data


class CatalogSearch(KeptIndex[CatalogIndex]):
    """The index of the catalog, built when first needed, kept up to date."""

    def __init__(self, hass: HomeAssistant) -> None:
        """Get ready, without reading or building anything yet."""
        super().__init__(hass, DATA_CATALOG_SEARCH)

    @callback
    def _async_follow(self) -> list[CALLBACK_TYPE]:
        """Follow actions coming and going, integrations, and the language.

        A trigger or condition of an integration comes when it loads. Home
        Assistant reads its platform a moment later, and says so too.
        """

        async def _async_platforms_added(_: set[str]) -> None:
            self.async_changed()

        return [
            *(
                self.hass.bus.async_listen(event, self.async_changed)
                for event in (
                    EVENT_SERVICE_REGISTERED,
                    EVENT_SERVICE_REMOVED,
                    EVENT_COMPONENT_LOADED,
                )
            ),
            self.hass.bus.async_listen(
                EVENT_CORE_CONFIG_UPDATE,
                self.async_changed,
                event_filter=_language_changed,
            ),
            trigger_helper.async_subscribe_platform_events(
                self.hass, _async_platforms_added
            ),
            condition_helper.async_subscribe_platform_events(
                self.hass, _async_platforms_added
            ),
        ]

    async def _async_build_index(self) -> CatalogIndex:
        """Read the catalog now, and get it ready off the event loop."""
        source = await async_read_source(self.hass)
        return await self.hass.async_add_executor_job(CatalogIndex.from_source, source)
