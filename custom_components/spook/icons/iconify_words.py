"""Spook - Your homie. Searching Iconify word by word, when the whole finds little.

Iconify searches the words of a query together. "Pellet stove" finds
nothing, while "stove" finds plenty. So when the whole query finds little,
each of its words is searched too: the last first, because that is the
thing itself in English ("stove"), and what comes before only says which
kind ("pellet"). What the whole query found stays in front.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
import re
from typing import TYPE_CHECKING, Final

from .iconify import PAGE_SIZE, async_search

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

# Fewer icons than this for the whole query is little: worth the words too.
FEW: Final = 8

# No more words than these are searched one by one: each is a question.
_MAX_WORDS: Final = 4

# Words that find everything, or nothing that helps.
_LEFT_OUT: Final = frozenset(
    {"a", "an", "and", "for", "icon", "in", "of", "on", "or", "the", "to", "with"}
)

_WORD: Final = re.compile(r"[^\W_]+")


@dataclass(frozen=True, slots=True)
class WordSearch:
    """What a search found, and which of the words found it."""

    #: Each icon, and what was searched for that found it first.
    found_by: dict[str, str]
    #: How many icons each search found, the whole query first, by what
    #: was searched for. Only the searches made.
    matched: dict[str, int]

    @property
    def icons(self) -> tuple[str, ...]:
        """Return the icons found, in order."""
        return tuple(self.found_by)


def words_to_try(query: str) -> list[str]:
    """Return the words of a query to search one by one, most telling first.

    The last word first, then back to the front: "pellet stove" is
    ["stove", "pellet"]. A query of one word has none to try, unless the
    words left out made it one: "icon of a heater" tries "heater".
    """
    all_words = _WORD.findall(query.casefold())
    words = [word for word in all_words if word not in _LEFT_OUT]
    unique = list(dict.fromkeys(reversed(words)))
    if not unique or (len(unique) == 1 and len(words) == len(all_words)):
        return []
    return unique[:_MAX_WORDS]


async def async_search_with_words(
    hass: HomeAssistant,
    query: str,
    *,
    prefixes: list[str] | None = None,
    include_brands: bool = True,
) -> WordSearch:
    """Search for the whole query, and for its words when that finds little.

    A page at most, each icon once, in the order: the whole query, then
    each word, most telling first.
    """
    whole = await async_search(
        hass, query, prefixes=prefixes, include_brands=include_brands
    )
    found_by = dict.fromkeys(whole.icons, query)
    matched = {query: len(whole.icons)}
    words = words_to_try(query)
    if len(whole.icons) >= FEW or not words:
        return WordSearch(found_by, matched)

    pages = await asyncio.gather(
        *(
            async_search(hass, word, prefixes=prefixes, include_brands=include_brands)
            for word in words
        )
    )

    for word, page in zip(words, pages, strict=True):
        matched[word] = len(page.icons)
        for icon in page.icons:
            found_by.setdefault(icon, word)
    return WordSearch(dict(list(found_by.items())[:PAGE_SIZE]), matched)
