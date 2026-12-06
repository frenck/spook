"""Spook - Your homie. Finding an icon by what it shows.

An assistant that sets an icon guesses its name, and a guessed `mdi:` name
is drawn as nothing at all. This finds the real names by the words people
use: in the name, and in the keywords the icon picker searches.

Three sets. The person's own `my:` icons, the SVG files in `spook/icons/`,
by their name only: they have no keywords yet. Spook's own `spook:` icons, a file a family in `icon_sets/spook/`
with their English keywords, and the keywords Weblate translates in
`icon_sets/keywords/`. That folder is a link to `design/icons/keywords/`,
where Weblate writes: the release zip follows the link, so the files ship
with the integration without a copy that can go stale. And the `mdi:` icons
of the frontend Home Assistant has installed, from the list its own icon
picker reads, so a name found is a name drawn, at the version drawn.

Plain functions over plain data, so it is read and searched off the event
loop.
"""

from __future__ import annotations

from dataclasses import dataclass
import json
from pathlib import Path
import re
from typing import TYPE_CHECKING, Final

from .const import LOGGER
from .icon_checking import MDI_PREFIX, SPOOK_PREFIX, frontend_static_folder
from .local_icons import LOCAL_PREFIX
from .word_matching import (
    PREFIX_MIN_LENGTH,
    WordField,
    best_cover,
    best_partial_cover,
    forms,
    phrasings,
    words,
)

if TYPE_CHECKING:
    from collections.abc import Iterable, Mapping, Sequence

    from .local_icons import LocalIcon

_ICON_SETS: Final = Path(__file__).parent / "icon_sets"

# Spook's icons, a file a family. The family is the group of the icon
# browser on the website.
_SPOOK_FAMILIES: Final = _ICON_SETS / "spook"

# The keywords per language, as Weblate writes them: a name and one string
# of words. English is in the families already, with the same words.
_KEYWORDS: Final = _ICON_SETS / "keywords"
_ENGLISH: Final = "en"

# The keywords of a translation are split on the comma of the language too,
# the way the dashboard bundle splits them: the full width comma and
# semicolon and the ideographic comma of Chinese and Japanese, the comma of
# Arabic.
_KEYWORD_SEPARATORS: Final = re.compile("[,;\uff0c\uff1b\u3001\u060c]")

# A subtag of four letters, like `Latn` in `sr-Latn`, is a script. That is
# another way of writing, not a variant of its base language.
_SCRIPT: Final = re.compile(r"^[A-Z][a-z]{3}$")

# How well a word matched, by where, with 1 for a whole word in the name.
# A name says what an icon shows. A keyword in the language asked is what a
# person in that language searches with, English is what everybody has.
_NAME = 1.0
_KEYWORD = 0.9
_ENGLISH_KEYWORD = 0.8

# A word that only starts a longer one counts for less: `fan` is a `fan`
# more than it is a `fancy`.
_PREFIX = 0.7

# Naming an icon exactly, separators aside, counts three times: `heat pump`
# is `heat-pump`, before `heat-pump-off`.
_EXACT = 3

# A word that matched nothing halves the score of a partial match, the way
# the search of the catalog weighs one. Only when nothing matched every
# word, and at most half the words may match nothing.
_MISSING = 0.5


@dataclass(frozen=True, slots=True)
class Icon:
    """One icon, as a model gets to see it, and the words it is found by."""

    prefix: str
    name: str

    # Spook's family of the icon, the group of the icon browser. Material
    # Design Icons has no groups in the list Home Assistant ships.
    group: str | None

    # In the language asked where there are any, else English.
    keywords: tuple[str, ...]

    # Only to search with, next to the keywords in the language asked.
    english: tuple[str, ...]

    @property
    def icon(self) -> str:
        """Return the icon as an `icon` field takes it."""
        return f"{self.prefix}:{self.name}"


@dataclass(frozen=True, slots=True)
class IconSets:
    """The icons that can be searched, and which sets could not be read."""

    icons: tuple[Icon, ...]
    has_spook: bool
    has_mdi: bool

    # Every text of each icon run together, in the same order as the icons.
    # Worked out once, so a search rules out most icons with a lookup.
    haystacks: tuple[str, ...]


def keyword_language(language: str, available: Iterable[str]) -> str | None:
    """Return the translation of the keywords for a language, if there is one.

    The language itself, like `pt-BR`, or else the language it is a variant
    of, like `de` for `de-CH`. Not across a script: `sr-Latn` is not `sr`,
    which is written in Cyrillic. English has none: it is in the families.
    """
    languages = set(available) - {_ENGLISH}
    if language in languages:
        return language

    base, _, variant = language.partition("-")
    if _SCRIPT.match(variant) or base not in languages:
        return None
    return base


def split_keywords(keywords: str) -> tuple[str, ...]:
    """Return the keywords of a translation, one string an icon, as a list."""
    return tuple(
        keyword
        for part in _KEYWORD_SEPARATORS.split(keywords)
        if (keyword := part.strip().casefold())
    )


def _read_translation(language: str) -> dict[str, tuple[str, ...]]:
    """Return the translated keywords of every icon, or none for English."""
    try:
        available = [file.stem for file in _KEYWORDS.glob("*.json")]
        if (found := keyword_language(language, available)) is None:
            return {}
        translation = json.loads((_KEYWORDS / f"{found}.json").read_text("utf-8"))
    except OSError, ValueError:
        LOGGER.debug("Spook could not read the %s keywords of its icons", language)
        return {}

    return {
        name: split_keywords(keywords)
        for name, keywords in translation.items()
        if isinstance(keywords, str) and not name.startswith("_")
    }


def _read_spook_icons(language: str) -> list[Icon] | None:
    """Return Spook's own icons, or None when they cannot be read."""
    translation = _read_translation(language)
    icons: list[Icon] = []
    try:
        for family in sorted(_SPOOK_FAMILIES.glob("*.json")):
            names = json.loads(family.read_text("utf-8"))
            # The notice that the file is generated is no icon: a name never
            # starts with an underscore.
            for name, english in names.items():
                if name.startswith("_"):
                    continue
                english_keywords = tuple(english)
                icons.append(
                    Icon(
                        prefix=SPOOK_PREFIX,
                        name=name,
                        group=family.stem,
                        keywords=translation.get(name) or english_keywords,
                        english=english_keywords,
                    )
                )
    except OSError, ValueError, AttributeError, TypeError:
        LOGGER.debug("Spook could not read its own icons to search them")
        return None

    return icons or None


def _read_mdi_icons() -> list[Icon] | None:
    """Return the icons the installed frontend draws, or None if it cannot say.

    From the list Home Assistant's own icon picker searches: each name with
    its keywords, in English. A frontend built for development has none.
    """
    if (static := frontend_static_folder()) is None:
        return None

    try:
        listed = json.loads((static / "mdi" / "iconList.json").read_text("utf-8"))
        icons = [
            Icon(
                prefix=MDI_PREFIX,
                name=item["name"],
                group=None,
                keywords=tuple(item.get("keywords") or ()),
                english=(),
            )
            for item in listed
        ]
    except OSError, ValueError, KeyError, TypeError, AttributeError:
        LOGGER.debug("Spook could not read the icons of the frontend to search them")
        return None

    return icons or None


def read_icon_sets(language: str, *, with_spook: bool) -> IconSets:
    """Read every icon that can be searched, with keywords in a language.

    Spook's own only when something draws them: without the dashboard
    bundle, a `spook:` icon is an empty spot like any unknown one.
    """
    spook = _read_spook_icons(language) if with_spook else None
    mdi = _read_mdi_icons()
    icons = (*(spook or ()), *(mdi or ()))
    return IconSets(
        icons=icons,
        has_spook=spook is not None,
        has_mdi=mdi is not None,
        haystacks=tuple(map(_haystack, icons)),
    )


def with_local_icons(icon_sets: IconSets, icons: Mapping[str, LocalIcon]) -> IconSets:
    """Return the icons to search, with these `my:` icons first.

    Found by name and by the keywords in their files. Read every time, not
    with the rest: a file can come or go at any moment.
    """
    local = tuple(
        Icon(LOCAL_PREFIX, name, None, icon.keywords, icon.keywords)
        for name, icon in sorted(icons.items())
    )
    return IconSets(
        icons=(*local, *icon_sets.icons),
        has_spook=icon_sets.has_spook,
        has_mdi=icon_sets.has_mdi,
        haystacks=(*map(_haystack, local), *icon_sets.haystacks),
    )


# Scoring is all it does.
# pylint: disable-next=too-few-public-methods
class _Indexed:
    """One icon, split into the fields the search looks in."""

    __slots__ = ("exact", "fields")

    def __init__(self, icon: Icon) -> None:
        """Split the icon up."""
        self.exact = set(forms("".join(words(icon.name))))
        self.fields = (
            (_NAME, WordField([icon.name], join=True)),
            (_KEYWORD, WordField(icon.keywords, join=True)),
            (_ENGLISH_KEYWORD, WordField(icon.english, join=True)),
        )

    def _match(self, word: str, joined: bool) -> tuple[float, None]:  # noqa: FBT001
        """Return how well a word, or a run of words joined, matches; 0 if not.

        Whole words first, in every form of the word: else `lights` would
        count as the start of a `lightstrip` in a field that also has a
        `light`. The best field counts.
        """
        del joined
        word_forms = forms(word)
        found = [0.0]
        for weight, field in self.fields:
            if any(field.whole(form) for form in word_forms):
                found.append(weight)
            elif any(
                len(form) >= PREFIX_MIN_LENGTH and field.matches(form)
                for form in word_forms
            ):
                found.append(weight * _PREFIX)
        return max(found), None

    def score(self, phrasing: list[str]) -> float | None:
        """Return how well a phrasing matches, or None when it does not."""
        covered = best_cover(phrasing, self._match, optional=(), optional_weight=0)
        if covered is None:
            return None

        best = covered[0]
        if any(form in self.exact for form in forms("".join(phrasing))):
            best *= _EXACT
        return best

    def partial_score(self, phrasing: list[str]) -> float | None:
        """Return how well a phrasing matches with words left over, or None.

        `pellet stove` still finds a `stove` where there is no pellet stove.
        """
        if len(phrasing) < 2:  # noqa: PLR2004
            return None

        covered = best_partial_cover(
            phrasing, self._match, optional=(), optional_weight=0
        )
        if covered is None:
            return None

        score, _whys, missing = covered
        if not missing or len(missing) * 2 > len(phrasing):
            return None
        return score * _MISSING ** len(missing)


def _haystack(icon: Icon) -> str:
    """Return every text of an icon run together, to rule it out quickly."""
    return "".join(words(" ".join((icon.name, *icon.keywords, *icon.english))))


def _can_match(haystack: str, split: list[list[str]], *, partly: bool = False) -> bool:
    """Return whether an icon can match any phrasing at all, or only partly.

    Splitting an icon into its fields is the slow part, and of thousands of
    icons a search matches a handful. Whatever way a word matches, it is
    somewhere in the texts with their separators taken out.
    """

    def _found(word: str) -> bool:
        word_forms = forms(word)
        # The one plural that does not hold its word: a text that says
        # `batteries` has no `battery` in it.
        if word.endswith("y"):
            word_forms = (*word_forms, f"{word[:-1]}ies")
        return any(form in haystack for form in word_forms)

    seen = any if partly else all
    return any(seen(_found(word) for word in phrasing) for phrasing in split)


def _scored(
    icon_sets: IconSets, split: list[list[str]], *, partly: bool
) -> list[tuple[float, Icon]]:
    """Return the icons matching any phrasing, in full or partly, with their score."""
    scored: list[tuple[float, Icon]] = []
    for icon, haystack in zip(icon_sets.icons, icon_sets.haystacks, strict=True):
        if not _can_match(haystack, split, partly=partly):
            continue

        indexed = _Indexed(icon)
        score_of = indexed.partial_score if partly else indexed.score
        scores = [
            score for phrasing in split if (score := score_of(phrasing)) is not None
        ]
        if scores:
            scored.append((max(scores), icon))
    return scored


def search(icon_sets: IconSets, queries: Sequence[str]) -> tuple[list[Icon], bool]:
    """Return the icons matching any of the phrasings, best first, and whether partly.

    An icon scores by its best phrasing. Of two that score the same, the
    shorter name first: `lamp` before `lamp-outline`. Only when nothing
    matches every word of a phrasing, what matches all but a word or so is
    found instead.
    """
    split = phrasings(queries)
    partly = False
    if not (scored := _scored(icon_sets, split, partly=False)):
        partly = True
        scored = _scored(icon_sets, split, partly=True)

    scored.sort(key=lambda hit: (-hit[0], len(hit[1].name), hit[1].icon))
    return [icon for _, icon in scored], partly
