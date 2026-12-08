"""Spook - Your homie. The engine of the searches for assistants.

A model asks the way a person would, and what it means is rarely the exact
name of anything. This matches a question against things that each have a
few places to look in, like a name, an alias, what it is part of, and what
kind of thing it is. A word matches better in one place than in another.
A short list of synonyms bridges what people say to what Home Assistant
calls it.

The words are matched the way the Marketplace search matches them, with the
same shared parts: whole words, the start of longer ones, plurals, words
typed together or apart, a few phrasings at once with the best one counting.
On top of that, a small typo is forgiven in a longer word.

What a thing is, and where to look in it, is up to each search: the home
search reads the registries, the catalog search what Home Assistant can do.
The matching and the ranking are the same for both, and so is how an index
is built when it is first needed and kept up to date after.

Plain classes over plain data, so the index is built and searched off the
event loop.
"""

from __future__ import annotations

from abc import ABC, abstractmethod
import asyncio
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any, NamedTuple
import unicodedata

from homeassistant.core import callback
from homeassistant.helpers.event import async_call_later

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
    from collections.abc import Callable, Collection, Iterable, Mapping, Sequence

    from homeassistant.core import CALLBACK_TYPE, HomeAssistant
    from homeassistant.util.hass_dict import HassKey

# What a place a word matched in is, for whether that match says something:
# a name or an alias, where a thing is, what it is near, or a detail.
NAMED = "named"
WHERE = "where"
NEAR = "near"
DETAILS = "details"

# How well a word names the kind of thing this is: by the kind itself, or by
# a synonym for it.
_KIND = 0.8
_SYNONYM = 0.75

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

# A question of a few words where one is not in the index at all, like a
# "cozy lamp", still finds the lamps: for this much less for each word that
# matched nothing, and only when nothing matched every word. A word that
# matched has to say something, a name or a place or a kind of thing, and
# at most half the words may match nothing.
_MISSING = 0.5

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
# the name of a place it may, when the index does not know it as a word of
# its own: `Bad` is the Badezimmer, `gar` is not the garage door.
_STEM_LENGTH = 3

# A word typed as one, like `keukenlamp` or `Wohnzimmerlicht`, is tried as
# two known words when it is this long. Each part is at least this long.
_COMPOUND_MIN_LENGTH = 6
_COMPOUND_PART_MIN_LENGTH = 3
_COMPOUND_KIND_MIN_LENGTH = 5

# Wait this long after the last change before building an index again. A
# reload or an integration setting up changes a lot at once.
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


def as_key(text: str) -> str:
    """Return a text as one word, without accents or separators."""
    return "".join(words(fold(text)))


@dataclass(frozen=True, slots=True)
class Vocabulary:
    """The words a search knows beyond what it indexes, as keys.

    What a word stands for, which kinds say next to nothing, words that mean
    the very same, and words that say little in a question.
    """

    #: The kinds a word is a synonym for.
    synonyms: Mapping[str, tuple[str, ...]]
    #: Kinds so broad that naming one says next to nothing.
    generic: frozenset[str]
    #: The other words that mean the very same as a word.
    equivalents: Mapping[str, tuple[str, ...]]
    #: Words that count when they match, and never leave a thing out.
    filler: frozenset[str]

    @classmethod
    def from_tables(
        cls,
        *,
        synonyms: Mapping[str, Iterable[str]],
        generic: Iterable[str],
        equivalents: Iterable[Iterable[str]],
        filler: Iterable[str],
    ) -> Vocabulary:
        """Return the vocabulary of tables as people write them.

        Accents and separators off, once.
        """
        # A word may be in more than one group, and means the same as the
        # words of each.
        same: dict[str, dict[str, None]] = {}
        for group in map(tuple, equivalents):
            for word in group:
                same.setdefault(as_key(word), {}).update(
                    dict.fromkeys(as_key(other) for other in group if other != word)
                )

        return cls(
            synonyms={
                as_key(word): tuple(as_key(target) for target in targets)
                for word, targets in synonyms.items()
            },
            generic=frozenset(map(as_key, generic)),
            equivalents={word: tuple(others) for word, others in same.items()},
            filler=frozenset(map(as_key, filler)),
        )


class Place(NamedTuple):
    """A place the search looks in: its weight, texts, why, and role."""

    weight: float
    texts: Sequence[str]
    why: str
    role: str


@dataclass(frozen=True, slots=True)
class Hit[T]:
    """A thing a search found, how well, and why."""

    thing: T
    score: float
    why: tuple[str, ...]
    #: Whether a word of the question matched nothing of it.
    partial: bool = False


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
    #: A word of three letters the index does not know, that may start the
    #: name of a place: `bad` for a Badezimmer.
    stems: tuple[str, ...] = ()
    #: The kinds the word is a synonym for, and the synonym, by kind.
    synonyms: dict[str, str] = field(default_factory=dict)
    #: The same, of the words it is a typo of.
    fix_synonyms: dict[str, str] = field(default_factory=dict)
    #: Whether it names a kind of thing: a kind any thing in the index is,
    #: or one of the synonyms for them.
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


# The how and why of matching, nothing to show for itself.
# pylint: disable-next=too-few-public-methods,too-many-instance-attributes
class Entry[T]:
    """One thing, ready for the places the search looks in."""

    __slots__ = (
        "_fields",
        "_places",
        "behind",
        "exact",
        "exact_aliases",
        "haystack",
        "kinds",
        "thing",
    )

    # pylint: disable-next=too-many-arguments
    def __init__(  # noqa: PLR0913
        self,
        thing: T,
        places: list[Place],
        kinds: dict[str, str],
        *,
        exact: Iterable[str],
        exact_aliases: Iterable[str] = (),
        behind: tuple[float, ...] = (),
    ) -> None:
        """Get the thing ready, leaving the splitting up for when it matters.

        Of thousands of things, a search looks closer at a handful. Those
        are split up when first looked at, and kept that way.

        The kinds are what the thing is, as the words a person uses, and
        why. Exact are the texts a phrasing names it exactly by, separators
        aside, exact aliases a bit less so. Behind is what a match counts
        for less, each, like a thing that is out of sight.
        """
        self.thing = thing
        self.kinds = kinds
        self.behind = behind
        self._places = places
        self._fields: list[tuple[float, WordField, str, str]] | None = None

        self.exact = {form for text in exact for form in forms(as_key(text))} - {""}
        self.exact_aliases = {
            form for text in exact_aliases for form in forms(as_key(text))
        } - {""}

        # Every text in one, without separators, to skip a thing quickly
        # when a word is nowhere in it.
        texts = [text for _, place, _, _ in places for text in place]
        self.haystack = " ".join(as_key(text) for text in (*texts, *self.kinds))

    @property
    def places(self) -> list[Place]:
        """Return the places the search looks in, as texts."""
        return self._places

    @property
    def fields(self) -> list[tuple[float, WordField, str, str]]:
        """Return the places the search looks in, split into words."""
        if self._fields is None:
            self._fields = [
                (weight, WordField(map(fold, texts), join=True), why, role)
                for weight, texts, why, role in self._places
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
            says = role != DETAILS and not word.names_kind
            if any(word_field.whole(form) for form in word.whole):
                found[why] = (weight, says)
            elif any(word_field.matches(form) for form in word.prefixes):
                found[why] = (weight * _PREFIX, says)
            elif same := next(
                (same for same in word.equivalents if word_field.whole(same)), None
            ):
                found[f"{why} (as '{same}')"] = (weight * _EQUIVALENT, says)
            elif role == WHERE and any(word_field.matches(stem) for stem in word.stems):
                found[why] = (weight * _PREFIX, says)
            elif fix := next(
                (fix for fix in word.fixes if word_field.whole(fix)), None
            ):
                found[f"{why} (as '{fix}')"] = (weight * _TYPO, says)
        return found

    def _kind_quality(
        self, word: _Word, generic: Collection[str]
    ) -> dict[str, tuple[float, bool]]:
        """Return how well a word names the kind of thing this is, by why.

        With whether that says something: not for a kind as broad as a
        sensor.
        """
        found: dict[str, tuple[float, bool]] = {}
        for form in word.whole:
            if (why := self.kinds.get(form)) is not None:
                found[why] = (_KIND, form not in generic)
        for kind, synonym in word.synonyms.items():
            if kind in self.kinds:
                found[f"synonym '{synonym}' for {kind}"] = (
                    _SYNONYM,
                    kind not in generic,
                )
        for fix in word.fixes:
            if (why := self.kinds.get(fix)) is not None:
                found.setdefault(
                    f"{why} (as '{fix}')", (_KIND * _TYPO, fix not in generic)
                )
        for kind, synonym in word.fix_synonyms.items():
            if kind in self.kinds:
                found.setdefault(
                    f"synonym '{synonym}' for {kind}",
                    (_SYNONYM * _TYPO, kind not in generic),
                )
        return found

    def quality(
        self, word: _Word, generic: Collection[str]
    ) -> tuple[float, tuple[str, bool]]:
        """Return how well a word matches, why, and whether that says something.

        The best place counts in full, every other place it is in adds a
        little. 0 if it does not match at all.
        """
        found = self._place_quality(word) | self._kind_quality(word, generic)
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


class WordIndex[T]:
    """Things, ready to be matched word by word."""

    def __init__(self, entries: Iterable[Entry[T]], vocabulary: Vocabulary) -> None:
        """Learn the words of every thing.

        Done once, off the event loop. The words are what a typo is read
        as, and what a word typed as one is split into.
        """
        self.entries = list(entries)
        self.vocabulary = vocabulary

        # The texts of everything at once, to see whether something is in
        # the index at all before looking thing by thing.
        self.haystack = "\n".join(entry.haystack for entry in self.entries)

        # The words that name a kind of thing: every kind of every thing,
        # and what the synonyms stand for.
        self._kinds = frozenset(
            {kind for entry in self.entries for kind in entry.kinds}
            | {kind for kinds in vocabulary.synonyms.values() for kind in kinds}
        )
        self._vocabulary = WordField(
            [
                *(
                    fold(text)
                    for entry in self.entries
                    for _, texts, _, _ in entry.places
                    for text in texts
                ),
                *self._kinds,
                *vocabulary.synonyms,
                *vocabulary.equivalents,
            ],
            join=True,
        )
        self._typo_targets: list[tuple[str, frozenset[str]]] | None = None

    def query(self, queries: Sequence[str]) -> Query[T]:
        """Return a search for the phrasings, ready to match things."""
        return Query(self, queries)

    def _known(self, word: str) -> bool:
        """Return whether a word, or a plural of it, is a word of the index."""
        return any(self._vocabulary.whole(form) for form in _whole_forms(word))

    def _fixes(self, word: str) -> tuple[str, ...]:
        """Return the words of the index the word may be a typo of.

        Not for a word it knows, or the start of one, or two it knows typed
        as one. The pieces of the known words are only worked out the first
        time a word is not known at all.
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
                    same
                    for form in whole
                    for same in self.vocabulary.equivalents.get(form, ())
                )
            ),
            stems=(text,)
            if len(text) == _STEM_LENGTH and not self._known(text)
            else (),
        )

        for form in whole:
            for kind in self.vocabulary.synonyms.get(form, ()):
                word.synonyms.setdefault(kind, form)
        for fix in word.fixes:
            for kind in self.vocabulary.synonyms.get(fix, ()):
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
            form in self._kinds or form in self.vocabulary.synonyms
            for form in _whole_forms(word)
        )


@dataclass(frozen=True, slots=True)
class _Phrasing:
    """One way to read a query: its words, and the words as they were typed.

    Run together, `kitchen light` is one word, `kitchenlight`. It still
    names a light, and neither of its words is a typo of anything.
    """

    words: list[str]
    typed: tuple[str, ...]


class Query[T]:
    """One search, its phrasings, and what each of their words may mean."""

    def __init__(self, index: WordIndex[T], queries: Sequence[str]) -> None:
        """Read the queries: as typed, run together, and split up.

        A word typed as one is tried as the two words it is made of as well.
        """
        self._index = index
        self._filler = index.vocabulary.filler
        self._generic = index.vocabulary.generic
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
        needles. A run that is nowhere in the index is left out here, once,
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
            if text not in self._filler
        ]
        if needed:
            return needed
        return [tuple(dict.fromkeys(needle for cover in covers for needle in cover))]

    def _can_match(self, entry: Entry[T], phrasing: _Phrasing) -> bool:
        """Return whether a thing can match a phrasing at all.

        A quick look before the scoring: every word that says something has
        to be in its texts somewhere, on its own or joined with the words
        next to it. What each word needs is worked out once, in _covers_of.
        """
        return all(entry.holds(cover) for cover in self._covers[tuple(phrasing.words)])

    def hits(self, entries: Iterable[Entry[T]]) -> tuple[list[Hit[T]], bool]:
        """Return what matches any phrasing, and whether only partly.

        Only when no phrasing matches anything in full: looking at every
        thing again, word by word, is the slow part of a search, and what
        it finds would come after every full match anyway.
        """
        entries = list(entries)
        hits = [hit for entry in entries if (hit := self.hit(entry))]
        if hits:
            return hits, False
        return [hit for entry in entries if (hit := self.partial_hit(entry))], True

    def hit(self, entry: Entry[T]) -> Hit[T] | None:
        """Return how well the best phrasing matches a thing, or None."""
        scored = [
            score
            for phrasing in self.phrasings
            if self._can_match(entry, phrasing)
            and (score := self._score(entry, phrasing)) is not None
        ]
        if not scored:
            return None
        return Hit(entry.thing, *max(scored, key=lambda score: score[0]))

    def partial_hit(self, entry: Entry[T]) -> Hit[T] | None:
        """Return how well the best phrasing matches, with words left over."""
        scored = [
            score
            for phrasing in self.phrasings
            if (score := self._partial_score(entry, phrasing)) is not None
        ]
        if not scored:
            return None
        return Hit(entry.thing, *max(scored, key=lambda score: score[0]), partial=True)

    def _partial_score(
        self, entry: Entry[T], phrasing: _Phrasing
    ) -> tuple[float, tuple[str, ...]] | None:
        """Return how well a phrasing matches a thing with words left over.

        The way a full match does, words joined and all, with words that
        match nothing. At least two words that say something, at most half
        of them matching nothing, and one that matched has to say something
        on its own: a name, a place, a kind. Not a sensor, not a detail.
        """
        needed = [text for text in phrasing.words if text not in self._filler]
        if len(needed) < 2 or not any(  # noqa: PLR2004
            entry.holds(cover) for cover in self._covers[tuple(phrasing.words)]
        ):
            return None

        covered = best_partial_cover(
            phrasing.words,
            self._matcher(entry, phrasing),
            optional=self._filler,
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

        score *= _MISSING ** len(missing) * self._weight(entry, phrasing)
        return score, tuple(
            dict.fromkeys(
                [
                    *(why for why, _ in whys),
                    *(f"no match for '{text}'" for text in missing),
                ]
            )
        )

    def _matcher(
        self, entry: Entry[T], phrasing: _Phrasing
    ) -> Callable[[str, bool], tuple[float, tuple[str, bool]]]:
        """Return how a word, or words joined, match a thing, for a cover.

        Only a word as typed may be a typo. A word with none of its needles
        in the thing's texts matches nothing, and is not looked at further.
        """

        def match(text: str, joined: bool) -> tuple[float, tuple[str, bool]]:  # noqa: FBT001
            word = self.word(text, typo=not joined and text in phrasing.typed)
            if not entry.holds(word.needles):
                return 0, ("", False)
            return entry.quality(word, self._generic)

        return match

    def _score(
        self, entry: Entry[T], phrasing: _Phrasing
    ) -> tuple[float, tuple[str, ...]] | None:
        """Return how well a phrasing matches a thing, and why, or None."""
        covered = best_cover(
            phrasing.words,
            self._matcher(entry, phrasing),
            optional=self._filler,
            optional_weight=_FILLER_WEIGHT,
        )
        if covered is None:
            return None

        score, whys = covered
        score *= self._weight(entry, phrasing)
        return score, tuple(dict.fromkeys(why for why, _ in whys))

    def _weight(self, entry: Entry[T], phrasing: _Phrasing) -> float:
        """Return what a match counts for, on top of how well its words did.

        Naming a thing exactly counts for more, separators, plurals and
        words that say little aside, and a single word typed a little wrong
        too. Otherwise, each word for a kind the thing is not counts for
        less. And a thing that comes behind, like a hidden one, does.
        """
        weight = 1.0
        meaningful = [text for text in phrasing.words if text not in self._filler]
        named = {
            form
            for joined in ("".join(phrasing.words), "".join(meaningful))
            for form in _whole_forms(joined)
        }
        if len(phrasing.typed) == 1 == len(phrasing.words):
            named.update(self.word(phrasing.words[0], typo=True).fixes)

        if named & entry.exact:
            weight *= _EXACT
        elif named & entry.exact_aliases:
            weight *= _EXACT_ALIAS
        else:
            for text in phrasing.typed:
                word = self.word(text, typo=True)
                if word.names_kind and not entry.is_kind(word):
                    weight *= _OTHER_KIND

        for factor in entry.behind:
            weight *= factor
        return weight


class KeptIndex[IndexT](ABC):
    """An index, built when first needed, and kept up to date after.

    Never built when Spook sets up: what is never searched gets no index,
    and nothing that keeps it up to date.
    """

    def __init__(self, hass: HomeAssistant, key: HassKey[Any]) -> None:
        """Get ready, without reading or building anything yet."""
        self.hass = hass
        self._key = key
        self._index: IndexT | None = None
        self._stale = True
        self._lock = asyncio.Lock()
        self._unsubscribe: list[CALLBACK_TYPE] = []
        self._cancel_rebuild: CALLBACK_TYPE | None = None

    @abstractmethod
    def _async_follow(self) -> list[CALLBACK_TYPE]:
        """Start following what the index is made of, calling async_changed."""

    @abstractmethod
    async def _async_build_index(self) -> IndexT:
        """Read what the index is made of, and build it off the event loop."""

    @callback
    def async_start(self) -> None:
        """Start following, to know when the index is out of date."""
        self._unsubscribe = self._async_follow()

    @callback
    def async_stop(self) -> None:
        """Stop following, for Spook going."""
        for unsubscribe in self._unsubscribe:
            unsubscribe()
        self._unsubscribe = []
        if self._cancel_rebuild is not None:
            self._cancel_rebuild()
            self._cancel_rebuild = None
        self._index = None
        if self.hass.data.get(self._key) is self:
            del self.hass.data[self._key]

    @property
    def built(self) -> bool:
        """Return whether there is an index, up to date or not."""
        return self._index is not None

    async def async_index(self) -> IndexT:
        """Return the index, built or built again first if it is out of date."""
        async with self._lock:
            if self._index is None or self._stale:
                return await self._async_build()
            return self._index

    async def _async_build(self) -> IndexT:
        """Build the index now.

        Marked up to date before reading: a change while it builds marks it
        out of date again, and the next search builds again.
        """
        self._stale = False
        try:
            self._index = await self._async_build_index()
        except BaseException:
            # Not built, so still out of date: the next search tries again.
            self._stale = True
            raise
        return self._index

    async def _async_rebuild(self, _: datetime) -> None:
        """Build the index again in the background, if it is still needed."""
        self._cancel_rebuild = None
        async with self._lock:
            if self._stale and self._index is not None:
                await self._async_build()

    @callback
    def async_changed(self, *_: Any) -> None:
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
