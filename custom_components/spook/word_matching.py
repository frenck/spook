"""Spook - Your homie. Matching what a person types against what things are called.

Shared by the searches of the Marketplace and of the home. Both take a few
phrasings of the same wish, and match them word by word: a whole word, the
start of a longer one, a plural, words typed together or apart. How much a
match is worth, and where, is up to each search.

Plain functions over plain data, so they are tested without a Home
Assistant, and run off the event loop without one.
"""

from __future__ import annotations

from bisect import bisect_left
import re
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from collections.abc import Callable, Collection, Iterable, Iterator, Sequence

# Letters and digits make a word, everything else sits between words: a
# space, and just as well a `-`, `_`, `.` or `/`.
_WORD = re.compile(r"[^\W_]+")

# A field may join this many of its words into one by default, so
# `homeassistant` finds `home-assistant` and `zigbee2mqtt` finds
# `zigbee-2-mqtt`. Prose is matched word by word, it does not join.
MAX_JOINED_WORDS = 3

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
PREFIX_MIN_LENGTH = 4


def words(text: str) -> list[str]:
    """Return the words of a text, in lower case, without separators."""
    return _WORD.findall(text.casefold())


def forms(word: str) -> tuple[str, ...]:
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


# Matching is all it does.
# pylint: disable-next=too-few-public-methods
class WordField:
    """The words of one field, ready to be matched."""

    __slots__ = ("_prefixes", "_runs")

    def __init__(
        self, texts: Iterable[str], *, join: bool, longest: int = MAX_JOINED_WORDS
    ) -> None:
        """Split the texts, and keep every run of words sorted for lookup."""
        prefixes: set[str] = set()
        for text in texts:
            split = words(text)
            run_length = longest if join else 1
            for start in range(len(split)):
                for length in range(1, run_length + 1):
                    if start + length <= len(split):
                        prefixes.add("".join(split[start : start + length]))

            # The whole of it too, however many words: a name typed without
            # its separators is still that name, also when it has four.
            if join:
                prefixes.add("".join(split))

        # A plural in the texts is the word too: `themes` is a whole `theme`.
        self._runs = frozenset(form for run in prefixes for form in forms(run))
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

    @property
    def runs(self) -> frozenset[str]:
        """Return every word and run of words in the field, plurals as words."""
        return self._runs


def phrasings(queries: Sequence[str]) -> list[list[str]]:
    """Return the words of every phrasing, and of every phrasing run together.

    Written apart, `home assistant` misses what writes it as one word. Run
    together, it does not.
    """
    found: list[list[str]] = []
    for query in queries:
        if not (split := words(query)):
            continue
        found.append(split)
        if len(split) > 1:
            found.append(["".join(split)])
    return found


def has_words(queries: Sequence[str]) -> bool:
    """Return whether any of the phrasings has a word to search for."""
    return any(words(query) for query in queries)


def joined_runs(phrasing: Sequence[str]) -> Iterator[tuple[int, int]]:
    """Yield the runs of adjacent words best_cover tries as one: start, end.

    So a quick look before it can let through what it would match joined.
    """
    for start in range(len(phrasing)):
        for end in _joined_ends(len(phrasing), start):
            yield start, end


def _joined_ends(length: int, start: int) -> range:
    """Return where a run of words joined, from `start` on, may end."""
    if length > _MAX_SEGMENTED_WORDS:
        return range(0)
    return range(start + 2, min(start + MAX_JOINED_WORDS, length) + 1)


def _parts[Why](
    phrasing: list[str],
    start: int,
    match: Callable[[str, bool], tuple[float, Why]],
    weight: Callable[[str], float],
    optional: Collection[str],
) -> Iterator[tuple[int, float, Why | None]]:
    """Yield every way a part of the phrasing from `start` on can match.

    A word on its own, and a run of adjacent words joined. A word that says
    nothing may also match nothing. Each comes as where the part ends, how
    well it matched, weighed by the words it covers, and why.
    """
    word = phrasing[start]
    quality, why = match(word, False)  # noqa: FBT003
    if quality:
        yield start + 1, quality * weight(word), why
    elif word in optional:
        yield start + 1, 0, None

    for end in _joined_ends(len(phrasing), start):
        run = phrasing[start:end]
        quality, why = match("".join(run), True)  # noqa: FBT003
        if quality:
            yield end, quality * sum(map(weight, run)), why


def best_cover[Why](
    phrasing: list[str],
    match: Callable[[str, bool], tuple[float, Why]],
    *,
    optional: Collection[str],
    optional_weight: float,
) -> tuple[float, list[Why]] | None:
    """Return how well a phrasing matches, and why, or None when it does not.

    Every word of the phrasing has to match, on its own or joined with its
    neighbours: `home assistant` finds `HomeAssistant`. A word that says
    nothing, one of `optional`, may also match nothing. A phrasing of only
    those has to match something all the same. `match` says how well a word
    matches, or a run of words joined when its second argument is true, with
    0 for not at all, and why.

    Of all the ways the words can be split up, the best counts. The answer
    is the average over the words, each weighed by what it says: 1 when each
    is a whole word of the name. So a long phrasing and a short one compare.
    """

    def weight(word: str) -> float:
        return optional_weight if word in optional else 1

    # The best way to match the words before each position, built up from
    # the front, so it adds up in the order the words were typed.
    best: list[tuple[float, list[Why]] | None] = [None] * (len(phrasing) + 1)
    best[0] = (0.0, [])

    for start in range(len(phrasing)):
        if (before := best[start]) is None:
            continue

        for end, part, why in _parts(phrasing, start, match, weight, optional):
            reached = before[0] + part
            if (current := best[end]) is None or reached > current[0]:
                best[end] = (reached, before[1] if why is None else [*before[1], why])

    if (done := best[-1]) is None or not done[0]:
        return None
    return done[0] / sum(map(weight, phrasing)), done[1]
