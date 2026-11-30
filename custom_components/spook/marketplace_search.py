"""Spook - Your homie. Finding something to install in the Marketplace.

The catalog holds thousands of repositories, and a model asks for them the
way a person would: a word or two, sometimes three ways of saying the same
thing. This ranks them. Plain functions over plain data, so it is tested
without a Home Assistant, and runs off the event loop without one.
"""

from __future__ import annotations

from bisect import bisect_left
from dataclasses import dataclass
import math
import re
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from collections.abc import Iterable, Iterator, Sequence

# Letters and digits make a word, everything else sits between words: a
# space, and just as well a `-`, `_`, `.` or `/`.
_WORD = re.compile(r"[^\W_]+")

# The end of the first sentence: a full stop, question or exclamation mark
# followed by a space. A version like `1.2` has none, so it stays whole.
_SENTENCE_END = re.compile(r"(?<=[.!?])\s")

# A query word may run across this many words of a name or a topic, so
# `homeassistant` finds `home-assistant` and `zigbee2mqtt` finds
# `zigbee-2-mqtt`. A description is matched word by word, it is prose.
_MAX_JOINED_WORDS = 3

# Joining adjacent query words is tried for a phrasing of up to this many
# words. With runs of up to three words, that is at most 81 ways to split
# one, and phrasings this long are rare. A longer one matches word by word.
_MAX_SEGMENTED_WORDS = 8

# A word this long or shorter is not tried as a plural.
_PLURAL_MIN_LENGTH = 3

# A word on `ies` this long or shorter is not tried with a `y`: `ties` and
# `pies` have nothing of the kind.
_PLURAL_IES_MIN_LENGTH = 4

# What a word ends in when its plural takes `es`: a bus, a box, a switch.
_PLURAL_ES_STEMS = ("s", "x", "z", "ch", "sh")

# A word shorter than this only matches a whole word: `ai` is not an `air`
# purifier, and a `car` is not one of the catalog's thousand cards.
_PREFIX_MIN_LENGTH = 4

# How well a word matched, by where, with 1 for a whole word in the name. A
# name says what a repository is, a topic what it is about, a description is
# prose that mentions things. Topics are below the name by a good bit: they
# are free to fill in, and some fill in everything.
_NAME = 1.0
_TOPICS = 0.7
_DESCRIPTION = 0.5
_AUTHORS = 0.25

# A word that only starts a longer one counts for less: `light` is a `light`
# more than it is a `lightning`.
_PREFIX = 0.7

# A word that also matched in other fields than its best one: a little
# more, for each. Small, so a repository repeating a word everywhere does
# not outrank the one people mean.
_ALSO = 0.1

# A word naming what kind of thing a repository is, matched by its category
# rather than its texts: `mushroom card` is the Mushroom cards, whether or
# not their texts say card. Low, it only decides between near equals.
_KIND = 0.3

# Naming a repository exactly, separators aside, counts three times. That
# puts it first among what matches as well. It does not put a repository
# nobody uses above one with a hundred stars that has every word in its name
# too: being called `Weather` is not being the weather card people mean.
_EXACT = 3

# The words a person uses for each kind, per category of the Marketplace.
_KIND_WORDS = {
    "plugin": frozenset(
        {"card", "dashboard", "lovelace", "frontend", "resource", "plugin"}
    ),
    "integration": frozenset({"integration", "component"}),
    "theme": frozenset({"theme", "skin"}),
    "template": frozenset({"template", "macro", "jinja"}),
}

# Words that say nothing in this catalog: nearly every repository is for
# Home Assistant, custom, and found through HACS. They count when they
# match, they never leave a repository out.
_OPTIONAL_WORDS = frozenset(
    {
        "home",
        "assistant",
        "homeassistant",
        "ha",
        "hass",
        "hacs",
        "custom",
        "for",
        "the",
        "a",
        "an",
        "my",
        "with",
        "and",
    }
)

# What a word that says nothing weighs in a phrasing, next to 1 for a word
# that says something.
_OPTIONAL = 0.25

# One sentence fits a row, a paragraph does not.
DESCRIPTION_LIMIT = 200


@dataclass(frozen=True, slots=True, kw_only=True)
# Everything a search looks at, or ranks by, in one place.
# pylint: disable-next=too-many-instance-attributes
class Candidate:
    """What the search knows of one repository in the catalog."""

    #: What the caller finds the repository back by.
    key: str
    #: `owner/name`, as on GitHub.
    full_name: str
    #: The name the Marketplace shows.
    name: str
    category: str
    description: str = ""
    topics: tuple[str, ...] = ()
    authors: tuple[str, ...] = ()
    #: The domain of an integration, None for anything else.
    domain: str | None = None
    installed: bool = False
    hidden: bool = False
    stars: int = 0
    downloads: int = 0


def words(text: str) -> list[str]:
    """Return the words of a text, in lower case, without separators."""
    return _WORD.findall(text.casefold())


def short_description(text: str, limit: int = DESCRIPTION_LIMIT) -> str:
    """Return the first sentence of a description, cut to fit a row."""
    text = " ".join(text.split())
    if (end := _SENTENCE_END.search(text)) is not None:
        text = text[: end.start()]
    if len(text) <= limit:
        return text

    # Cut between words, a word cut in half reads as a typo.
    cut = text[: limit - 1]
    if " " in cut:
        cut = cut.rsplit(" ", 1)[0]
    return f"{cut.rstrip(',;:')}…"


# Matching is all it does.
# pylint: disable-next=too-few-public-methods
class _Field:
    """The words of one field of a repository, ready to be matched."""

    __slots__ = ("_prefixes", "_runs")

    def __init__(self, texts: Iterable[str], *, join: bool) -> None:
        """Split the texts, and keep every run of words sorted for lookup."""
        prefixes: set[str] = set()
        for text in texts:
            split = words(text)
            longest = _MAX_JOINED_WORDS if join else 1
            for start in range(len(split)):
                for length in range(1, longest + 1):
                    if start + length <= len(split):
                        prefixes.add("".join(split[start : start + length]))

            # The whole of it too, however many words: a name typed without
            # its separators is still that name, also when it has four.
            if join:
                prefixes.add("".join(split))

        # A plural in the texts is the word too: `themes` is a whole `theme`.
        self._runs = frozenset(form for run in prefixes for form in _forms(run))
        self._prefixes = sorted(prefixes)

    def whole(self, word: str) -> bool:
        """Return whether a word of the field, or a run of them, is the word."""
        return word in self._runs

    def matches(self, word: str) -> bool:
        """Return whether a word of the field, or a run of them, starts with it.

        Sorted, the first entry not smaller than the word is the only one
        that can start with it.
        """
        index = bisect_left(self._prefixes, word)
        return index < len(self._prefixes) and self._prefixes[index].startswith(word)


def _forms(word: str) -> tuple[str, ...]:
    """Return a query word, and the word it is the plural of.

    `cards` is `card` too, `switches` is `switch`. Short words are left
    alone, and so is a word on `ss`: a `bus` and a `glass` are no plurals.

    Only an `s` comes off, unless what is left ends the way a word that
    takes `es` does. Then both are tried, as `houses` are a `house` and
    `buses` a `bus`. Taking `es` off any word makes `notes` a `not`, and
    `modes` a `mod`. A word on `ies` is tried with a `y` too: `batteries`
    are a `battery`, where `movies` are a `movie`.
    """
    if len(word) <= _PLURAL_MIN_LENGTH or not word.endswith("s"):
        return (word,)
    if word.endswith("ss"):
        return (word,)
    if word.endswith("ies") and len(word) > _PLURAL_IES_MIN_LENGTH:
        return (word, f"{word[:-3]}y", word[:-1])
    if word.endswith("es") and word[:-2].endswith(_PLURAL_ES_STEMS):
        return (word, word[:-1], word[:-2])
    return (word, word[:-1])


def _weight(word: str) -> float:
    """Return what a word of a phrasing weighs in how well it matched."""
    return _OPTIONAL if word in _OPTIONAL_WORDS else 1


def _name_texts(candidate: Candidate) -> list[str]:
    """Return everything a repository is called by."""
    texts = [candidate.name, candidate.full_name.rpartition("/")[2]]
    if candidate.domain:
        texts.append(candidate.domain)
    return texts


def _author_texts(candidate: Candidate) -> list[str]:
    """Return who a repository is by: its owner on GitHub, and its authors.

    The owner is not a part of its name. A search for `backup` is not after
    the repositories of someone called BackupFan.
    """
    return [candidate.full_name.partition("/")[0], *candidate.authors]


# Scoring is all it does.
# pylint: disable-next=too-few-public-methods
class _Indexed:
    """One candidate, split into the fields the search looks in."""

    __slots__ = ("exact", "fields", "kinds")

    def __init__(self, candidate: Candidate) -> None:
        """Split the candidate up."""
        name_texts = _name_texts(candidate)

        # What a phrasing has to be, separators aside, to name it exactly.
        # A name that is a plural is named by its word too, as a plural
        # asked for names the word: `battery` names the Batteries.
        self.exact = {
            form
            for text in (*name_texts, candidate.full_name)
            for form in _forms("".join(words(text)))
        } - {""}
        self.kinds = _KIND_WORDS.get(candidate.category, frozenset())
        # Each with its weight, and whether a run of query words, joined, may
        # match it: a name or a topic, where `HomeAssistant` and `home
        # assistant` mean the same.
        self.fields = (
            (_NAME, _Field(name_texts, join=True), True),
            (_TOPICS, _Field(candidate.topics, join=True), True),
            (_DESCRIPTION, _Field([candidate.description], join=False), False),
            (_AUTHORS, _Field(_author_texts(candidate), join=True), False),
        )

    def _quality(self, word: str, *, joined: bool = False) -> float:
        """Return how well a word, or a run of words joined, matches; 0 if not.

        The best field counts in full, every other field it is in adds a
        little. A word for the kind of thing this is matches its category.

        A whole word is looked for first, in every form of the word. Else
        `lights` would count as the start of a `lightstrip` in a field that
        also has a `light`.
        """
        forms = _forms(word)
        found: list[float] = []
        for weight, field, joinable in self.fields:
            if joined and not joinable:
                continue
            if any(field.whole(form) for form in forms):
                found.append(weight)
            elif any(
                len(form) >= _PREFIX_MIN_LENGTH and field.matches(form)
                for form in forms
            ):
                found.append(weight * _PREFIX)

        if not joined and any(form in self.kinds for form in forms):
            found.append(_KIND)

        if not found:
            return 0
        return max(found) + _ALSO * (len(found) - 1)

    def _segments(self, phrasing: list[str], start: int) -> Iterator[tuple[int, float]]:
        """Yield every way a part of the phrasing from `start` on can match.

        A word on its own matches in any field. A run of adjacent words,
        joined, matches a name or a topic written as one word: `home
        assistant` finds `HomeAssistant`. A word that says nothing may also
        match nothing. Each comes as where the part ends, and how well it
        matched, weighed by the words it covers.
        """
        word = phrasing[start]
        quality = self._quality(word)
        if quality or word in _OPTIONAL_WORDS:
            yield start + 1, quality * _weight(word)

        if len(phrasing) > _MAX_SEGMENTED_WORDS:
            return

        for end in range(start + 2, min(start + _MAX_JOINED_WORDS, len(phrasing)) + 1):
            run = phrasing[start:end]
            if quality := self._quality("".join(run), joined=True):
                yield end, quality * sum(_weight(word) for word in run)

    def score(self, phrasing: list[str]) -> float | None:
        """Return how well a phrasing matches, or None when it does not.

        Every word of the phrasing has to match somewhere, on its own or
        joined with its neighbours, except the words that say nothing. A
        phrasing of only those has to match something all the same. Of all
        the ways it matches, the best counts.

        The answer is the average over its words: 1 when each is a whole
        word of the name. So a long phrasing and a short one compare, and
        the best of several phrasings is the best match, not the longest.
        """
        best = 0.0
        pending: list[tuple[int, float]] = [(0, 0)]
        while pending:
            start, quality = pending.pop()
            if start == len(phrasing):
                best = max(best, quality)
                continue
            pending.extend(
                (end, quality + part) for end, part in self._segments(phrasing, start)
            )

        if not best:
            return None

        best /= sum(_weight(word) for word in phrasing)

        # Exactly, separators, plurals and the words that say nothing aside:
        # `weather cards` names the Weather Card.
        meaningful = [word for word in phrasing if word not in _OPTIONAL_WORDS]
        if any(
            form in self.exact
            for joined in ("".join(phrasing), "".join(meaningful))
            for form in _forms(joined)
        ):
            best *= _EXACT
        return best


def _can_match(candidate: Candidate, phrasings: list[list[str]]) -> bool:
    """Return whether a candidate can match any phrasing at all.

    Splitting a candidate into its fields is the slow part, and of thousands
    of candidates a search matches a handful. Whatever way a word matches,
    it is then somewhere in the texts with their separators taken out. So a
    candidate without one of the words in there is skipped unsplit.
    """
    texts = " ".join(
        (
            *_name_texts(candidate),
            *candidate.topics,
            candidate.description,
            *_author_texts(candidate),
        )
    )
    haystack = "".join(words(texts))
    kinds = _KIND_WORDS.get(candidate.category, frozenset())

    def _found(word: str) -> bool:
        forms = _forms(word)
        # The one plural that does not hold its word: a text that says
        # `batteries` has no `battery` in it.
        if word.endswith("y"):
            forms = (*forms, f"{word[:-1]}ies")
        return any(form in haystack or form in kinds for form in forms)

    for phrasing in phrasings:
        needed = [word for word in phrasing if word not in _OPTIONAL_WORDS]
        if (
            all(_found(word) for word in needed)
            if needed
            else any(_found(word) for word in phrasing)
        ):
            return True
    return False


def _phrasings(queries: Sequence[str]) -> list[list[str]]:
    """Return the words of every phrasing, and of every phrasing run together.

    Written apart, `home assistant` misses a repository that writes it as
    one word. Run together, it does not.
    """
    phrasings: list[list[str]] = []
    for query in queries:
        if not (split := words(query)):
            continue
        phrasings.append(split)
        if len(split) > 1:
            phrasings.append(["".join(split)])
    return phrasings


def has_words(queries: Sequence[str]) -> bool:
    """Return whether any of the phrasings has a word to search for."""
    return any(words(query) for query in queries)


def search(
    candidates: Iterable[Candidate],
    queries: Sequence[str],
    *,
    category: str | None = None,
    installed: bool | None = None,
) -> list[Candidate]:
    """Return the candidates matching any of the phrasings, best first.

    A repository scores by how well its best phrasing matched, times how
    much it is used: its stars, on a log scale. Each tenfold of stars adds
    as much as the tenfold before it, and a thousand stars count four times
    none. So among repositories matching as well, the one people use comes
    first, and a small one with the word in its name still comes before a
    big one that only mentions it.

    A repository the catalog hides is left out, unless it is installed: what
    is in the house is always found. Ties go to more downloads, then to the
    name, so the same search gives the same order.
    """
    phrasings = _phrasings(queries)
    ranked: list[tuple[tuple[float, int, str, str], Candidate]] = []

    for candidate in candidates:
        if candidate.hidden and not candidate.installed:
            continue
        if category is not None and candidate.category != category:
            continue
        if installed is not None and candidate.installed is not installed:
            continue
        if not _can_match(candidate, phrasings):
            continue

        indexed = _Indexed(candidate)
        scores = [
            score
            for phrasing in phrasings
            if (score := indexed.score(phrasing)) is not None
        ]
        if not scores:
            continue

        popularity = 1 + math.log10(1 + max(candidate.stars, 0))
        ranked.append(
            (
                (
                    -max(scores) * popularity,
                    -candidate.downloads,
                    candidate.name.casefold(),
                    candidate.full_name.casefold(),
                ),
                candidate,
            )
        )

    ranked.sort(key=lambda entry: entry[0])
    return [candidate for _, candidate in ranked]
