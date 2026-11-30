"""Spook - Your homie. Finding something to install in the Marketplace.

The catalog holds thousands of repositories, and a model asks for them the
way a person would: a word or two, sometimes three ways of saying the same
thing. This ranks them. Plain functions over plain data, so it is tested
without a Home Assistant, and runs off the event loop without one.
"""

from __future__ import annotations

from bisect import bisect_left
from dataclasses import dataclass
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

# Where a phrasing matched decides how high it ranks. Each weight is more
# than all the ones below it together, so a hit in the name always beats a
# repository that only mentions it in its topics, description and authors.
# Within that, more fields beat fewer.
_EXACT = 1000
_NAME = 100
_TOPICS = 30
_DESCRIPTION = 10
_AUTHORS = 5

# The fields a run of query words, joined, may match: the ones written as
# names, where `HomeAssistant` and `home assistant` mean the same.
_JOINED_FIELDS = frozenset({_NAME, _TOPICS})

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

    __slots__ = ("_prefixes", "words")

    def __init__(self, texts: Iterable[str], *, join: bool) -> None:
        """Split the texts, and keep every run of words sorted for lookup."""
        self.words: set[str] = set()
        prefixes: set[str] = set()
        for text in texts:
            split = words(text)
            self.words.update(split)
            longest = _MAX_JOINED_WORDS if join else 1
            for start in range(len(split)):
                for length in range(1, longest + 1):
                    if start + length <= len(split):
                        prefixes.add("".join(split[start : start + length]))

            # The whole of it too, however many words: a name typed without
            # its separators is still that name, also when it has four.
            if join:
                prefixes.add("".join(split))
        self._prefixes = sorted(prefixes)

    def matches(self, word: str) -> bool:
        """Return whether a word of the field, or a run of them, starts with it.

        Sorted, the first entry not smaller than the word is the only one
        that can start with it.
        """
        index = bisect_left(self._prefixes, word)
        return index < len(self._prefixes) and self._prefixes[index].startswith(word)


# Scoring is all it does.
# pylint: disable-next=too-few-public-methods
class _Indexed:
    """One candidate, split into the fields the search looks in."""

    __slots__ = ("candidate", "exact", "fields")

    def __init__(self, candidate: Candidate) -> None:
        """Split the candidate up."""
        self.candidate = candidate
        repository_name = candidate.full_name.rpartition("/")[2]
        name_texts = [candidate.name, candidate.full_name, repository_name]
        if candidate.domain:
            name_texts.append(candidate.domain)

        # What a phrasing has to be, separators aside, to name it exactly.
        self.exact = {"".join(words(text)) for text in name_texts} - {""}
        self.fields = (
            (_NAME, _Field(name_texts, join=True)),
            (_TOPICS, _Field(candidate.topics, join=True)),
            (_DESCRIPTION, _Field([candidate.description], join=False)),
            (_AUTHORS, _Field(candidate.authors, join=True)),
        )

    def _segments(
        self, phrasing: list[str], start: int
    ) -> Iterator[tuple[int, set[int], bool]]:
        """Yield every way a part of the phrasing from `start` on can match.

        A word on its own matches in any field. A run of adjacent words,
        joined, matches a name or a topic written as one word: `home
        assistant` finds `HomeAssistant`. Each comes as where the part ends,
        the fields it hit, and whether it matched a whole word.
        """
        word = phrasing[start]
        if hits := {weight for weight, field in self.fields if field.matches(word)}:
            yield start + 1, hits, any(word in field.words for _, field in self.fields)

        if len(phrasing) > _MAX_SEGMENTED_WORDS:
            return

        for end in range(start + 2, min(start + _MAX_JOINED_WORDS, len(phrasing)) + 1):
            joined = "".join(phrasing[start:end])
            if hits := {
                weight
                for weight, field in self.fields
                if weight in _JOINED_FIELDS and field.matches(joined)
            }:
                yield (
                    end,
                    hits,
                    any(joined in field.words for _, field in self.fields),
                )

    def score(self, phrasing: list[str]) -> tuple[int, int] | None:
        """Return how well a phrasing matches, or None when it does not.

        Every word of the phrasing has to match somewhere, on its own or
        joined with its neighbours. Of all the ways it matches, the best
        counts. The second number counts the parts that matched a whole
        word, so `light` ranks a `light` above a `lightning`.
        """
        best: tuple[int, int] | None = None
        # What is left to match, the fields hit so far, the whole words so far.
        pending: list[tuple[int, frozenset[int], int]] = [(0, frozenset(), 0)]
        while pending:
            start, matched, whole_words = pending.pop()
            if start == len(phrasing):
                found = (sum(matched), whole_words)
                best = found if best is None else max(best, found)
                continue
            pending.extend(
                (end, matched | hits, whole_words + whole)
                for end, hits, whole in self._segments(phrasing, start)
            )

        if best is None:
            return None

        score, whole_words = best
        if "".join(phrasing) in self.exact:
            score += _EXACT
        return score, whole_words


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

    A repository the catalog hides is left out, unless it is installed: what
    is in the house is always found. Ties go to the repository more people
    use, then to the name, so the same search gives the same order.
    """
    phrasings = _phrasings(queries)
    ranked: list[tuple[tuple[int, int, int, int, str, str], Candidate]] = []

    for candidate in candidates:
        if candidate.hidden and not candidate.installed:
            continue
        if category is not None and candidate.category != category:
            continue
        if installed is not None and candidate.installed is not installed:
            continue

        indexed = _Indexed(candidate)
        scores = [
            score
            for phrasing in phrasings
            if (score := indexed.score(phrasing)) is not None
        ]
        if not scores:
            continue

        best, whole_words = max(scores)
        ranked.append(
            (
                (
                    -best,
                    -whole_words,
                    -candidate.stars,
                    -candidate.downloads,
                    candidate.name.casefold(),
                    candidate.full_name.casefold(),
                ),
                candidate,
            )
        )

    ranked.sort(key=lambda entry: entry[0])
    return [candidate for _, candidate in ranked]
