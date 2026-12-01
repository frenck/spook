"""Spook - Your homie. Finding things in the home by what people call them.

A model asks the way a person would: "kitchen light", "the plug in the
office", "temperatuur boven". What it means is rarely the exact name of
anything. It is a light in the kitchen, a switch that powers something, the
temperature sensors upstairs. So this reads the home as a graph: an entity
matches on its own name first, and then, for less, on its area, the floor
that area is on, its labels, its device, its integration, and the kind of
thing it is. A short list of synonyms bridges what people say to what Home
Assistant calls it.

The words are matched the way the Marketplace search matches them, with the
same shared parts: whole words, the start of longer ones, plurals, words
typed together or apart, a few phrasings at once with the best one counting.
On top of that, a small typo is forgiven in a longer word.

The index is built from a snapshot of the registries, read on the event loop
and split up off it. Lazily, at the first search, and again in the
background when the home changes. Never when Spook sets up.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any, Final
import unicodedata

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
from homeassistant.helpers.event import async_call_later
from homeassistant.util.hass_dict import HassKey

from .core_compat import async_get_child_devices, async_get_device_entries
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
from .word_matching import (
    PREFIX_MIN_LENGTH,
    WordField,
    best_cover,
    best_partial_cover,
    forms,
    joined_runs,
    words,
)

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable, Mapping, Sequence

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
# alias is a name too, just not the first one. Then what the thing is, and
# where it is: "kitchen light" is a light in the kitchen, nearly as much as
# a light called Kitchen Light. Labels, devices and integrations are a step
# further out, the maker and model of a device further still.
_NAME = 1.0
_ALIAS = 0.9
_ENTITY_ID = 0.8
_KIND = 0.8
_SYNONYM = 0.75
_AREA = 0.75
_DEVICE = 0.7
_FLOOR = 0.65
_LABEL = 0.65
_INTEGRATION = 0.5
_DETAIL = 0.4

# A word that only starts a longer one counts for less: `light` is a `light`
# more than it is a `lightstrip`.
_PREFIX = 0.7

# A word that means the very same, like `tv` for a Television, counts for
# nearly as much as the word itself.
_EQUIVALENT = 0.9

# A word read as a close one, typed wrong, counts for less still. Below a
# real match anywhere near the name, above nothing at all.
_TYPO = 0.6

# A word that also matched in other places than its best one: a little more,
# for each. Small, so a thing named after its own room does not run off.
_ALSO = 0.05

# Naming a thing exactly counts three times, an alias of it a bit less.
_EXACT = 3
_EXACT_ALIAS = 2.5

# A phrasing that names a kind of thing, like `light` or `thermostat`, and a
# thing that is not of that kind: half, for each such word. "kitchen light"
# wants the lights in the kitchen, more than the light level sensor called
# Kitchen Light Level. "motion sensor" wants the motion sensor, more than the
# temperature sensor in the Motion Sensor device.
_OTHER_KIND = 0.5

# A question of a few words where one is not in the home at all, like a
# "cozy lamp", still finds the lamps: for this much less for each word that
# matched nothing, and only when nothing matched every word. A word that
# matched has to say something, a name or a place or a kind of thing, and
# at most half the words may match nothing.
_MISSING = 0.5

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

# What a word that says little weighs, next to 1 for one that says something.
_FILLER_WEIGHT = 0.25

# Only a word this long is read as a typo of another. In a shorter one a
# single letter is too much of the word: `lamp` is not a `ramp`.
_TYPO_MIN_LENGTH = 5

# How alike two words have to be to read one as the other: the share of
# their three letter pieces they have in common, from 0 to 1.
_TYPO_SIMILARITY = 0.55

# A word read as a typo is read as one at most this many letters longer or
# shorter, and as at most this many words.
_TYPO_LENGTH_DIFFERENCE = 2
_TYPO_FIXES = 3

# Dutch and German make a plural with `en` or `n`: lampen, deuren,
# Steckdosen. A word this long or longer is tried without it, as a whole
# word only. As the start of a word, `garden` would find a `garage`.
_PLURAL_EN_MIN_LENGTH = 5

# A word of three letters is too short to match the start of any word. Of
# the name of a place it may, when the home does not know it as a word of
# its own: `Bad` is the Badezimmer, `gar` is not the garage door.
_STEM_LENGTH = 3

# A word typed as one, like `keukenlamp` or `Wohnzimmerlicht`, is tried as
# two known words when it is this long. Each part is at least this long.
_COMPOUND_MIN_LENGTH = 6
_COMPOUND_PART_MIN_LENGTH = 3
_COMPOUND_KIND_MIN_LENGTH = 5

# Wait this long after the last change in the home before building the
# index again. A reload or an integration setting up changes a lot at once.
_COOLDOWN = timedelta(seconds=10)


def fold(text: str) -> str:
    """Return a text without its accents: `Tür` is `Tur`, `scène` a `scene`.

    People type a word with and without them, and some keyboards have none.
    """
    return "".join(
        character
        for character in unicodedata.normalize("NFKD", text)
        if not unicodedata.combining(character)
    )


def _key(text: str) -> str:
    """Return a text as one word, without accents or separators."""
    return "".join(words(fold(text)))


# Accents off the synonyms too, once.
_SYNONYMS: dict[str, tuple[str, ...]] = {
    _key(word): tuple(_key(target) for target in targets)
    for word, targets in SYNONYMS.items()
}
_GENERIC = frozenset(map(_key, GENERIC))
_EQUIVALENTS: dict[str, tuple[str, ...]] = {
    _key(word): tuple(_key(other) for other in group if other != word)
    for group in EQUIVALENTS
    for word in group
}

# What a place a word matched in is, for whether that match says something:
# a name or an alias, where a thing is, what it is near, or a detail.
_NAMED = "named"
_WHERE = "where"
_NEAR = "near"
_DETAILS = "details"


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
class Hit:
    """A thing a search found, how well, and why."""

    thing: Thing
    score: float
    why: tuple[str, ...]
    #: Whether a word of the question matched nothing of it.
    partial: bool = False


@dataclass(frozen=True, slots=True)
class Found:
    """What a search found, best first, and how much it left out."""

    hits: list[Hit]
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


@dataclass(slots=True)
# All a word may mean, in one place.
# pylint: disable-next=too-many-instance-attributes
class _Word:
    """A word of a phrasing, or a run of them joined, with all it may mean."""

    #: The word, and its plurals taken off, matched as whole words.
    whole: tuple[str, ...]
    #: What may start a longer word.
    prefixes: tuple[str, ...]
    #: Known words it is a typo of, most alike first.
    fixes: tuple[str, ...] = ()
    #: Words that mean the very same thing.
    equivalents: tuple[str, ...] = ()
    #: A word of three letters the home does not know, that may start the
    #: name of a place: `bad` for a Badezimmer.
    stems: tuple[str, ...] = ()
    #: The kinds the word is a synonym for, and the synonym, by kind.
    synonyms: dict[str, str] = field(default_factory=dict)
    #: The same, of the words it is a typo of.
    fix_synonyms: dict[str, str] = field(default_factory=dict)
    #: Whether it names a kind of thing: a domain, a device class, or one of
    #: the synonyms for them.
    names_kind: bool = False
    #: What is in a thing's texts, separators out, whenever the word matches
    #: it, whatever way. For the quick look before the scoring.
    needles: tuple[str, ...] = ()


def _whole_forms(word: str) -> tuple[str, ...]:
    """Return a word and the words it may be the plural of.

    English through the shared plural rules, and the `en` and `n` of Dutch
    and German on top.
    """
    found = list(forms(word))
    if len(word) >= _PLURAL_EN_MIN_LENGTH:
        if word.endswith("en"):
            found.extend((word[:-2], word[:-1]))
        elif word.endswith("n"):
            found.append(word[:-1])
    return tuple(dict.fromkeys(found))


def _needle(target: str) -> str:
    """Return what is in a text that has a word, or a plural of it.

    Every plural starts with its word, `switches` with `switch`, except
    one: `batteries` has no `battery` in it, only `batter`.
    """
    return target.removesuffix("y")


def _trigrams(word: str) -> frozenset[str]:
    """Return the pieces of three letters of a word, its edges marked."""
    padded = f"  {word} "
    return frozenset(padded[index : index + 3] for index in range(len(padded) - 2))


def _similarity(one: frozenset[str], other: frozenset[str]) -> float:
    """Return how alike two words are, by their pieces: 1 for the same."""
    return 2 * len(one & other) / (len(one) + len(other))


def _field_texts(thing: Thing) -> list[tuple[float, list[str], str, str]]:
    """Return the places the search looks in: weight, texts, why, and role.

    Its names, then what it is part of: its device, its area and that
    area's floor, its labels and integration, the maker and model. The
    names of an area or a floor are where it is, as much as its names.
    """
    own = _WHERE if thing.kind in (AREA, FLOOR) else _NAMED
    places: list[tuple[float, list[str], str, str]] = [
        (_NAME, [thing.name], "name", own)
    ]
    places.extend((_ALIAS, [alias], f"alias '{alias}'", own) for alias in thing.aliases)
    if thing.domain is not None:
        places.append((_ENTITY_ID, [thing.id.partition(".")[2]], "entity ID", _NAMED))
    if thing.device:
        places.append((_DEVICE, [thing.device], f"device '{thing.device}'", _NEAR))
    if thing.area and thing.kind != AREA:
        places.append(
            (
                _AREA,
                [thing.area, *thing.area_aliases],
                f"area '{thing.area}'",
                _WHERE,
            )
        )
    if thing.floor and thing.kind != FLOOR:
        places.append(
            (
                _FLOOR,
                [thing.floor, *thing.floor_aliases],
                f"floor '{thing.floor}'",
                _WHERE,
            )
        )
    places.extend(
        (_LABEL, [label], f"label '{label}'", _NEAR) for label in thing.labels
    )
    if thing.integration:
        places.append(
            (
                _INTEGRATION,
                [thing.integration],
                f"integration '{thing.integration}'",
                _DETAILS,
            )
        )
    places.extend(
        (_DETAIL, [text], f"{what} '{text}'", _DETAILS) for what, text in thing.details
    )
    return places


def _kinds(thing: Thing) -> dict[str, str]:
    """Return what a thing is, as the words a person uses, and why.

    Its domain and device class, or the kind of thing it is. A device is
    what it has entities of, too.
    """
    kinds = {thing.kind: thing.kind}
    if thing.domain is not None:
        kinds.setdefault(_key(thing.domain), f"domain '{thing.domain}'")
    if thing.device_class is not None:
        kinds.setdefault(
            _key(thing.device_class), f"device class '{thing.device_class}'"
        )
    for kind in thing.device_kinds:
        kinds.setdefault(_key(kind), f"has a {kind.replace('_', ' ')}")
    return kinds


# The how and why of matching, nothing to show for itself.
# pylint: disable-next=too-few-public-methods
class _Indexed:
    """One thing, ready for the places the search looks in."""

    __slots__ = ("_fields", "exact", "exact_aliases", "haystack", "kinds", "thing")

    def __init__(self, thing: Thing) -> None:
        """Get the thing ready, leaving the splitting up for when it matters.

        Of thousands of things, a search looks closer at a handful. Those
        are split up when first looked at, and kept that way.
        """
        self.thing = thing
        self.kinds = _kinds(thing)
        self._fields: list[tuple[float, WordField, str, str]] | None = None

        # What a phrasing has to be, separators aside, to name it exactly.
        self.exact = {
            form
            for text in (thing.name, thing.id if thing.domain else "")
            for form in forms(_key(text))
        } - {""}
        self.exact_aliases = {
            form for alias in thing.aliases for form in forms(_key(alias))
        } - {""}

        # Every text in one, without separators, to skip a thing quickly
        # when a word is nowhere in it.
        texts = [text for _, place, _, _ in _field_texts(thing) for text in place]
        self.haystack = " ".join(_key(text) for text in (*texts, *self.kinds))

    @property
    def fields(self) -> list[tuple[float, WordField, str, str]]:
        """Return the places the search looks in, split into words."""
        if self._fields is None:
            self._fields = [
                (weight, WordField(map(fold, texts), join=True), why, role)
                for weight, texts, why, role in _field_texts(self.thing)
            ]
        return self._fields

    def _place_quality(self, word: _Word) -> dict[str, tuple[float, bool]]:
        """Return how well a word matches each place it is in, by why.

        A whole word is looked for first, in every form of the word, then
        the start of a longer one, then a word that means the same, then
        the words it may be a typo of. Each with whether that match says
        something: not for a detail, and not for a word that names a kind,
        like the `sensor` in half the names of a home.
        """
        found: dict[str, tuple[float, bool]] = {}
        for weight, word_field, why, role in self.fields:
            says = role != _DETAILS and not word.names_kind
            if any(word_field.whole(form) for form in word.whole):
                found[why] = (weight, says)
            elif any(word_field.matches(form) for form in word.prefixes):
                found[why] = (weight * _PREFIX, says)
            elif same := next(
                (same for same in word.equivalents if word_field.whole(same)), None
            ):
                found[f"{why} (as '{same}')"] = (weight * _EQUIVALENT, says)
            elif role == _WHERE and any(
                word_field.matches(stem) for stem in word.stems
            ):
                found[why] = (weight * _PREFIX, says)
            elif fix := next(
                (fix for fix in word.fixes if word_field.whole(fix)), None
            ):
                found[f"{why} (as '{fix}')"] = (weight * _TYPO, says)
        return found

    def _kind_quality(self, word: _Word) -> dict[str, tuple[float, bool]]:
        """Return how well a word names the kind of thing this is, by why.

        With whether that says something: not for a kind as broad as a
        sensor.
        """
        found: dict[str, tuple[float, bool]] = {}
        for form in word.whole:
            if (why := self.kinds.get(form)) is not None:
                found[why] = (_KIND, form not in _GENERIC)
        for kind, synonym in word.synonyms.items():
            if kind in self.kinds:
                found[f"synonym '{synonym}' for {kind}"] = (
                    _SYNONYM,
                    kind not in _GENERIC,
                )
        for fix in word.fixes:
            if (why := self.kinds.get(fix)) is not None:
                found.setdefault(
                    f"{why} (as '{fix}')", (_KIND * _TYPO, fix not in _GENERIC)
                )
        for kind, synonym in word.fix_synonyms.items():
            if kind in self.kinds:
                found.setdefault(
                    f"synonym '{synonym}' for {kind}",
                    (_SYNONYM * _TYPO, kind not in _GENERIC),
                )
        return found

    def quality(self, word: _Word) -> tuple[float, tuple[str, bool]]:
        """Return how well a word matches, why, and whether that says something.

        The best place counts in full, every other place it is in adds a
        little. 0 if it does not match at all.
        """
        found = self._place_quality(word) | self._kind_quality(word)
        if not found:
            return 0, ("", False)

        why = max(found, key=lambda why: found[why][0])
        score = found[why][0] + _ALSO * (len(found) - 1)
        return score, (why, any(says for _, says in found.values()))

    def is_kind(self, word: _Word) -> bool:
        """Return whether the word names the kind of thing this is."""
        return any(form in self.kinds for form in word.whole) or any(
            kind in self.kinds for kind in word.synonyms
        )

    def holds(self, needles: tuple[str, ...]) -> bool:
        """Return whether one of the needles is in the thing's texts."""
        return any(needle in self.haystack for needle in needles)


class HomeIndex:
    """Everything in the home, ready to be searched."""

    def __init__(self, things: Iterable[Thing]) -> None:
        """Get every thing ready, and learn the words of the home.

        Done once, off the event loop. The words are what a typo is read
        as, and what a word typed as one is split into.
        """
        self._indexed = [_Indexed(thing) for thing in things]

        # The texts of everything at once, to see whether something is in
        # the home at all before looking thing by thing.
        self.haystack = "\n".join(indexed.haystack for indexed in self._indexed)

        # The words that name a kind of thing: every domain and device class
        # in the home, and what the synonyms stand for.
        self._kinds = frozenset(
            {kind for indexed in self._indexed for kind in indexed.kinds}
            | {kind for kinds in _SYNONYMS.values() for kind in kinds}
        )
        self._vocabulary = WordField(
            [
                *(
                    fold(text)
                    for indexed in self._indexed
                    for _, texts, _, _ in _field_texts(indexed.thing)
                    for text in texts
                ),
                *self._kinds,
                *_SYNONYMS,
                *_EQUIVALENTS,
            ],
            join=True,
        )
        self._typo_targets: list[tuple[str, frozenset[str]]] | None = None

    def _known(self, word: str) -> bool:
        """Return whether a word, or a plural of it, is a word of the home."""
        return any(self._vocabulary.whole(form) for form in _whole_forms(word))

    def _fixes(self, word: str) -> tuple[str, ...]:
        """Return the words of the home the word may be a typo of.

        Not for a word the home knows, or the start of one, or two it knows
        typed as one. The pieces of the home's words are only worked out
        the first time a word is not known at all.
        """
        if (
            len(word) < _TYPO_MIN_LENGTH
            or self._known(word)
            or self._vocabulary.matches(word)
            or self.compound(word) is not None
        ):
            return ()

        if self._typo_targets is None:
            self._typo_targets = [
                (known, _trigrams(known))
                for known in self._vocabulary.runs
                if len(known) >= _TYPO_MIN_LENGTH - 1
            ]

        pieces = _trigrams(word)
        alike = sorted(
            (
                (similarity, other)
                for other, other_pieces in self._typo_targets
                if abs(len(other) - len(word)) <= _TYPO_LENGTH_DIFFERENCE
                and (similarity := _similarity(pieces, other_pieces))
                >= _TYPO_SIMILARITY
            ),
            reverse=True,
        )
        return tuple(other for _, other in alike[:_TYPO_FIXES])

    def word(self, text: str, *, typo: bool) -> _Word:
        """Return all a word, or a run of words joined, may mean.

        Only a word as it was typed may be a typo. Words run together are
        not: `bathrom fan`, joined, would read as a `bathroom` and swallow
        the fan.
        """
        whole = _whole_forms(text)
        prefixes = tuple(form for form in forms(text) if len(form) >= PREFIX_MIN_LENGTH)
        word = _Word(
            whole=whole,
            prefixes=prefixes,
            fixes=self._fixes(text) if typo else (),
            equivalents=tuple(
                dict.fromkeys(
                    same for form in whole for same in _EQUIVALENTS.get(form, ())
                )
            ),
            stems=(text,)
            if len(text) == _STEM_LENGTH and not self._known(text)
            else (),
        )

        for form in whole:
            for kind in _SYNONYMS.get(form, ()):
                word.synonyms.setdefault(kind, form)
        for fix in word.fixes:
            for kind in _SYNONYMS.get(fix, ()):
                word.fix_synonyms.setdefault(kind, fix)

        word.names_kind = bool(word.synonyms) or any(
            form in self._kinds for form in whole
        )

        # Every way the word matches ends in one of these, matched as a whole
        # word: the word, a typo's target, a word that means the same, or a
        # kind. Its start, or the start of a place, are in the word itself.
        word.needles = tuple(
            dict.fromkeys(
                _needle(target)
                for target in (
                    *whole,
                    *word.fixes,
                    *word.equivalents,
                    *word.synonyms,
                    *word.fix_synonyms,
                )
            )
        )
        return word

    def compound(self, word: str) -> list[str] | None:
        """Return a word typed as one as the two known words it is made of.

        `keukenlamp` is a `keuken` and a `lamp`, `wohnzimmerlicht` a
        `wohnzimmer` and a `licht`. The longest first part wins. Failing
        that, a word for a kind of thing at the end, and whatever is before.
        """
        if len(word) < _COMPOUND_MIN_LENGTH or self._known(word):
            return None

        splits = [
            (word[:split], word[split:])
            for split in range(
                len(word) - _COMPOUND_PART_MIN_LENGTH,
                _COMPOUND_PART_MIN_LENGTH - 1,
                -1,
            )
        ]
        for first, second in splits:
            if self._known(first) and self._known(second):
                return [first, second]

        # A measure or a kind at the end says what it is, whatever the start
        # is: a `Badtemperatur` is a temperature, of something.
        for first, second in splits:
            if len(second) >= _COMPOUND_KIND_MIN_LENGTH and self._names_kind(second):
                return [first, second]
        return None

    def _names_kind(self, word: str) -> bool:
        """Return whether a word names a kind of thing, a synonym included."""
        return any(
            form in self._kinds or form in _SYNONYMS for form in _whole_forms(word)
        )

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
        query = _Query(self, queries)
        candidates = [
            indexed
            for indexed in self._indexed
            if _passes(
                indexed.thing,
                kind=kind,
                domain=domain,
                area_id=area_id,
                floor_id=floor_id,
                device_class=device_class,
                include_disabled=include_disabled,
            )
        ]

        people: list[_Indexed] = []
        if leave_out_people:
            people = [indexed for indexed in candidates if _about_people(indexed.thing)]
            candidates = [
                indexed for indexed in candidates if not _about_people(indexed.thing)
            ]

        # Only when no phrasing matches anything in full: looking at every
        # thing again, word by word, is the slow part of a search, and what
        # it finds would come after every full match anyway.
        hits = [hit for indexed in candidates if (hit := query.hit(indexed))]
        partly = not hits
        if partly:
            hits = [
                hit for indexed in candidates if (hit := query.partial_hit(indexed))
            ]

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
                for indexed in people
                if query.hit(indexed) or (partly and query.partial_hit(indexed))
            ),
        )


@dataclass(frozen=True, slots=True)
class _Phrasing:
    """One way to read a query: its words, and the words as they were typed.

    Run together, `kitchen light` is one word, `kitchenlight`. It still
    names a light, and neither of its words is a typo of anything.
    """

    words: list[str]
    typed: tuple[str, ...]


class _Query:
    """One search, its phrasings, and what each of their words may mean."""

    def __init__(self, index: HomeIndex, queries: Sequence[str]) -> None:
        """Read the queries: as typed, run together, and split up.

        A word typed as one is tried as the two words it is made of as well.
        """
        self._index = index
        self.phrasings: list[_Phrasing] = []
        for query in queries:
            if not (typed := words(fold(query))):
                continue
            self.phrasings.append(_Phrasing(typed, tuple(typed)))
            if len(typed) > 1:
                self.phrasings.append(_Phrasing(["".join(typed)], tuple(typed)))

            split: list[str] = []
            for word in typed:
                split.extend(index.compound(word) or [word])
            if split != typed:
                self.phrasings.append(_Phrasing(split, tuple(split)))

        self._words: dict[tuple[str, bool], _Word] = {}
        self._needles: dict[str, tuple[str, ...]] = {
            text: self.word(text, typo=True).needles
            for phrasing in self.phrasings
            for text in phrasing.words
        }
        self._covers = {
            tuple(phrasing.words): self._covers_of(phrasing)
            for phrasing in self.phrasings
        }

    def word(self, text: str, *, typo: bool) -> _Word:
        """Return what a word may mean, worked out once per search."""
        if (word := self._words.get((text, typo))) is None:
            word = self._words[text, typo] = self._index.word(text, typo=typo)
        return word

    def _covers_of(self, phrasing: _Phrasing) -> list[tuple[str, ...]]:
        """Return, for each word that says something, what can cover it.

        Its own needles, and those of every run of words around it the
        scoring tries as one: `washing machine` is a washer only as
        `washingmachine`. A run is never read as a typo, so neither are its
        needles. A run that is nowhere in the home is left out here, once,
        instead of looked for in every thing, and so is one that holds the
        word itself: `kitchenlight` is never in a text without `kitchen`. A
        phrasing of only words that say little gets one cover, of them all:
        one of them has to match.
        """
        covers = [list(self._needles[text]) for text in phrasing.words]
        for start, end in joined_runs(phrasing.words):
            joined = self.word("".join(phrasing.words[start:end]), typo=False)
            needles = [
                needle for needle in joined.needles if needle in self._index.haystack
            ]
            for position in range(start, end):
                own = self._needles[phrasing.words[position]]
                covers[position].extend(
                    needle
                    for needle in needles
                    if not any(word in needle for word in own)
                )

        needed = [
            tuple(dict.fromkeys(cover))
            for text, cover in zip(phrasing.words, covers, strict=True)
            if text not in _FILLER
        ]
        if needed:
            return needed
        return [tuple(dict.fromkeys(needle for cover in covers for needle in cover))]

    def _can_match(self, indexed: _Indexed, phrasing: _Phrasing) -> bool:
        """Return whether a thing can match a phrasing at all.

        A quick look before the scoring: every word that says something has
        to be in its texts somewhere, on its own or joined with the words
        next to it. What each word needs is worked out once, in _covers_of.
        """
        return all(
            indexed.holds(cover) for cover in self._covers[tuple(phrasing.words)]
        )

    def hit(self, indexed: _Indexed) -> Hit | None:
        """Return how well the best phrasing matches a thing, or None."""
        scored = [
            score
            for phrasing in self.phrasings
            if self._can_match(indexed, phrasing)
            and (score := self._score(indexed, phrasing)) is not None
        ]
        if not scored:
            return None
        return Hit(indexed.thing, *max(scored, key=lambda score: score[0]))

    def partial_hit(self, indexed: _Indexed) -> Hit | None:
        """Return how well the best phrasing matches, with words left over."""
        scored = [
            score
            for phrasing in self.phrasings
            if (score := self._partial_score(indexed, phrasing)) is not None
        ]
        if not scored:
            return None
        return Hit(
            indexed.thing, *max(scored, key=lambda score: score[0]), partial=True
        )

    def _partial_score(
        self, indexed: _Indexed, phrasing: _Phrasing
    ) -> tuple[float, tuple[str, ...]] | None:
        """Return how well a phrasing matches a thing with words left over.

        The way a full match does, words joined and all, with words that
        match nothing. At least two words that say something, at most half
        of them matching nothing, and one that matched has to say something
        on its own: a name, a place, a kind. Not a sensor, not a detail.
        """
        needed = [text for text in phrasing.words if text not in _FILLER]
        if len(needed) < 2 or not any(  # noqa: PLR2004
            indexed.holds(cover) for cover in self._covers[tuple(phrasing.words)]
        ):
            return None

        covered = best_partial_cover(
            phrasing.words,
            self._matcher(indexed, phrasing),
            optional=_FILLER,
            optional_weight=_FILLER_WEIGHT,
        )
        if covered is None:
            return None

        score, whys, missing = covered
        if (
            not missing
            or len(missing) * 2 > len(needed)
            or not any(said for _, said in whys)
        ):
            return None

        score *= _MISSING ** len(missing) * self._weight(indexed, phrasing)
        return score, tuple(
            dict.fromkeys(
                [
                    *(why for why, _ in whys),
                    *(f"no match for '{text}'" for text in missing),
                ]
            )
        )

    def _matcher(
        self, indexed: _Indexed, phrasing: _Phrasing
    ) -> Callable[[str, bool], tuple[float, tuple[str, bool]]]:
        """Return how a word, or words joined, match a thing, for a cover.

        Only a word as typed may be a typo. A word with none of its needles
        in the thing's texts matches nothing, and is not looked at further.
        """

        def match(text: str, joined: bool) -> tuple[float, tuple[str, bool]]:  # noqa: FBT001
            word = self.word(text, typo=not joined and text in phrasing.typed)
            if not indexed.holds(word.needles):
                return 0, ("", False)
            return indexed.quality(word)

        return match

    def _score(
        self, indexed: _Indexed, phrasing: _Phrasing
    ) -> tuple[float, tuple[str, ...]] | None:
        """Return how well a phrasing matches a thing, and why, or None."""
        covered = best_cover(
            phrasing.words,
            self._matcher(indexed, phrasing),
            optional=_FILLER,
            optional_weight=_FILLER_WEIGHT,
        )
        if covered is None:
            return None

        score, whys = covered
        score *= self._weight(indexed, phrasing)
        return score, tuple(dict.fromkeys(why for why, _ in whys))

    def _weight(self, indexed: _Indexed, phrasing: _Phrasing) -> float:
        """Return what a match counts for, on top of how well its words did.

        Naming a thing exactly counts for more, separators, plurals and
        words that say little aside, and a single word typed a little wrong
        too. Otherwise, each word for a kind the thing is not counts for
        less. And a hidden thing, or a device, comes behind.
        """
        weight = 1.0
        meaningful = [text for text in phrasing.words if text not in _FILLER]
        named = {
            form
            for joined in ("".join(phrasing.words), "".join(meaningful))
            for form in _whole_forms(joined)
        }
        if len(phrasing.typed) == 1 == len(phrasing.words):
            named.update(self.word(phrasing.words[0], typo=True).fixes)

        if named & indexed.exact:
            weight *= _EXACT
        elif named & indexed.exact_aliases:
            weight *= _EXACT_ALIAS
        else:
            for text in phrasing.typed:
                word = self.word(text, typo=True)
                if word.names_kind and not indexed.is_kind(word):
                    weight *= _OTHER_KIND

        if indexed.thing.hidden:
            weight *= _HIDDEN
        if indexed.thing.kind == DEVICE:
            weight *= _DEVICE_BEHIND
        return weight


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
            if (text := getattr(device, what, None))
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


class HomeSearch:
    """The index of the home, built when first needed, kept up to date."""

    def __init__(self, hass: HomeAssistant) -> None:
        """Get ready, without reading or building anything yet."""
        self.hass = hass
        self._index: HomeIndex | None = None
        self._stale = True
        self._lock = asyncio.Lock()
        self._unsubscribe: list[CALLBACK_TYPE] = []
        self._cancel_rebuild: CALLBACK_TYPE | None = None

    @callback
    def async_start(self) -> None:
        """Start following the home, to know when the index is out of date."""
        self._unsubscribe = [
            self.hass.bus.async_listen(event, self._async_changed)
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
        self._unsubscribe.append(
            self.hass.bus.async_listen(
                EVENT_STATE_CHANGED,
                self._async_changed,
                event_filter=_changes_what_is_found,
            )
        )

    @callback
    def async_stop(self) -> None:
        """Stop following the home, for Spook going."""
        for unsubscribe in self._unsubscribe:
            unsubscribe()
        self._unsubscribe = []
        if self._cancel_rebuild is not None:
            self._cancel_rebuild()
            self._cancel_rebuild = None
        self._index = None
        if self.hass.data.get(DATA_HOME_SEARCH) is self:
            del self.hass.data[DATA_HOME_SEARCH]

    @property
    def built(self) -> bool:
        """Return whether there is an index, up to date or not."""
        return self._index is not None

    async def async_index(self) -> HomeIndex:
        """Return the index, built or built again first if it is out of date."""
        async with self._lock:
            if self._index is None or self._stale:
                return await self._async_build()
            return self._index

    async def _async_build(self) -> HomeIndex:
        """Read the home now, and get it ready off the event loop.

        Marked up to date before reading: a change while it builds marks it
        out of date again, and the next search builds again.
        """
        self._stale = False
        things = async_snapshot(self.hass)
        self._index = await self.hass.async_add_executor_job(HomeIndex, things)
        return self._index

    async def _async_rebuild(self, _: datetime) -> None:
        """Build the index again in the background, if it is still needed."""
        self._cancel_rebuild = None
        async with self._lock:
            if self._stale and self._index is not None:
                await self._async_build()

    @callback
    def _async_changed(self, *_: Any) -> None:
        """Mark the index out of date, and build it again in a while.

        Each change starts the wait over: a reload changes a lot at once,
        and the index is built once, after the last of it.
        """
        self._stale = True
        if self._index is None:
            return

        if self._cancel_rebuild is not None:
            self._cancel_rebuild()
        self._cancel_rebuild = async_call_later(
            self.hass, _COOLDOWN, self._async_rebuild
        )
