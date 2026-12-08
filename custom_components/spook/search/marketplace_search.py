"""Spook - Your homie. Finding something to install in the Marketplace.

The catalog holds thousands of repositories, and a model asks for them the
way a person would: a word or two, sometimes three ways of saying the same
thing. This ranks them. Plain functions over plain data, so it is tested
without a Home Assistant, and runs off the event loop without one.
"""

from __future__ import annotations

from dataclasses import dataclass
import math
import re
from typing import TYPE_CHECKING

from .word_matching import (
    PREFIX_MIN_LENGTH,
    WordField,
    best_cover,
    forms,
    phrasings,
    words,
)

if TYPE_CHECKING:
    from collections.abc import Iterable, Sequence

# The end of the first sentence: a full stop, question or exclamation mark
# followed by a space. A version like `1.2` has none, so it stays whole.
_SENTENCE_END = re.compile(r"(?<=[.!?])\s")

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
            for form in forms("".join(words(text)))
        } - {""}
        self.kinds = _KIND_WORDS.get(candidate.category, frozenset())
        # Each with its weight, and whether a run of query words, joined, may
        # match it: a name or a topic, where `HomeAssistant` and `home
        # assistant` mean the same.
        self.fields = (
            (_NAME, WordField(name_texts, join=True), True),
            (_TOPICS, WordField(candidate.topics, join=True), True),
            (_DESCRIPTION, WordField([candidate.description], join=False), False),
            (_AUTHORS, WordField(_author_texts(candidate), join=True), False),
        )

    def _quality(self, word: str, *, joined: bool = False) -> float:
        """Return how well a word, or a run of words joined, matches; 0 if not.

        The best field counts in full, every other field it is in adds a
        little. A word for the kind of thing this is matches its category.

        A whole word is looked for first, in every form of the word. Else
        `lights` would count as the start of a `lightstrip` in a field that
        also has a `light`.
        """
        word_forms = forms(word)
        found: list[float] = []
        for weight, field, joinable in self.fields:
            if joined and not joinable:
                continue
            if any(field.whole(form) for form in word_forms):
                found.append(weight)
            elif any(
                len(form) >= PREFIX_MIN_LENGTH and field.matches(form)
                for form in word_forms
            ):
                found.append(weight * _PREFIX)

        if not joined and any(form in self.kinds for form in word_forms):
            found.append(_KIND)

        if not found:
            return 0
        return max(found) + _ALSO * (len(found) - 1)

    def _match(self, word: str, joined: bool) -> tuple[float, None]:  # noqa: FBT001
        """Return how well a word, or a run of words joined, matches."""
        return self._quality(word, joined=joined), None

    def score(self, phrasing: list[str]) -> float | None:
        """Return how well a phrasing matches, or None when it does not.

        Every word of the phrasing has to match somewhere, on its own or
        joined with its neighbours, except the words that say nothing. Of
        all the ways it matches, the best counts: the average over its
        words, 1 when each is a whole word of the name. So the best of
        several phrasings is the best match, not the longest.
        """
        if (
            covered := best_cover(
                phrasing,
                self._match,
                optional=_OPTIONAL_WORDS,
                optional_weight=_OPTIONAL,
            )
        ) is None:
            return None
        best = covered[0]

        # Exactly, separators, plurals and the words that say nothing aside:
        # `weather cards` names the Weather Card.
        meaningful = [word for word in phrasing if word not in _OPTIONAL_WORDS]
        if any(
            form in self.exact
            for joined in ("".join(phrasing), "".join(meaningful))
            for form in forms(joined)
        ):
            best *= _EXACT
        return best


def _can_match(candidate: Candidate, split: list[list[str]]) -> bool:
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
        word_forms = forms(word)
        # The one plural that does not hold its word: a text that says
        # `batteries` has no `battery` in it.
        if word.endswith("y"):
            word_forms = (*word_forms, f"{word[:-1]}ies")
        return any(form in haystack or form in kinds for form in word_forms)

    for phrasing in split:
        needed = [word for word in phrasing if word not in _OPTIONAL_WORDS]
        if (
            all(_found(word) for word in needed)
            if needed
            else any(_found(word) for word in phrasing)
        ):
            return True
    return False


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
    split = phrasings(queries)
    ranked: list[tuple[tuple[float, int, str, str], Candidate]] = []

    for candidate in candidates:
        if candidate.hidden and not candidate.installed:
            continue
        if category is not None and candidate.category != category:
            continue
        if installed is not None and candidate.installed is not installed:
            continue
        if not _can_match(candidate, split):
            continue

        indexed = _Indexed(candidate)
        scores = [
            score
            for phrasing in split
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
