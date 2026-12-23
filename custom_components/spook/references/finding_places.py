"""Find where in a configuration something a repair found is written.

A repair says what it found, like an entity that is gone, and not where. To
open the right line of an automation in an editor, this looks the finding up
in the saved configuration.

Only a place that is certain is a place. An entity ID or a device ID is
written like nothing else, so the first one that runs is the finding. A word
like `kitchen` can be an area here and part of a message there, so that one
only has a place when nothing else is written the same way. Without a place
there is nothing to point at, and the caller has to say so.
"""

from __future__ import annotations

from dataclasses import dataclass
import re
from typing import TYPE_CHECKING, Any, Final

from ..templates.reading import is_template_string
from .extraction import VALUE_KEYS, is_switched_off

if TYPE_CHECKING:
    from collections.abc import Iterable, Iterator

    from ..issues.exclusions import FindingsKind

type Path = tuple[str | int, ...]

# What an editor takes: nobody writes deeper, or looks for more text.
_DEEPEST: Final = 64
_LONGEST: Final = 255

# IDs with a shape of their own. Anything else can be an ordinary word.
_IDS: Final = frozenset({"entity", "device"})

# Texts for people, which Home Assistant shows and never renders.
_NEVER_RENDERED: Final = frozenset({"alias", "description", "fields", "note"})
# Texts for people too, but these can hold a template.
_TITLES: Final = frozenset({"heading", "name", "title"})

# How a finding about an attribute or a state starts: with its entity.
_ENTITY_OF_A_FINDING: Final = re.compile(r"([a-z0-9_]+\.[a-z0-9_]+)[:\[]")

# What the repair about icons adds to the icon it found in a view.
_IN_A_VIEW: Final = " in a view"


@dataclass(frozen=True, slots=True)
class Place:
    """Where a finding is written: the way to it, and its text over there."""

    path: Path
    text: str


@dataclass(frozen=True, slots=True)
class _Text:
    """One text in a configuration, or a key of a mapping."""

    path: Path
    text: str
    is_key: bool = False


def find_place(
    config: Any,
    findings: Iterable[str],
    findings_kind: FindingsKind | None,
    *,
    has_steps: bool,
) -> Place | None:
    """Return where the first finding with a certain place is written.

    `has_steps` is for an automation or a script: what is switched off in
    there does not run, so no finding is about it. A dashboard has no steps.
    """
    texts = list(_texts(config, (), set(), is_value=not has_steps))

    for finding in findings:
        if findings_kind in _IDS:
            place = _first(texts, finding)
        else:
            place = _only(texts, finding.removesuffix(_IN_A_VIEW))

        if place is None and (entity := _ENTITY_OF_A_FINDING.match(finding)):
            place = _only(texts, entity[1])

        if place is not None:
            return place

    return None


def _texts(
    config: Any, path: Path, seen: set[int], *, is_value: bool
) -> Iterator[_Text]:
    """Go over the texts that do something, in the order they are written.

    `is_value` says this is data somebody hands over, where a key means
    whatever they want and `enabled: false` switches nothing off.
    """
    if isinstance(config, str):
        yield _Text(path, config)
        return

    # A YAML alias is the same object again. Once is enough, and it can even
    # hold itself.
    if (
        not isinstance(config, dict | list)
        or len(path) == _DEEPEST
        or id(config) in seen
    ):
        return
    seen.add(id(config))

    if isinstance(config, list):
        for index, item in enumerate(config):
            yield from _texts(item, (*path, index), seen, is_value=is_value)
        return

    if not is_value and is_switched_off(config):
        return

    for key, value in config.items():
        if not isinstance(key, str) or _is_for_people(key, value, is_value=is_value):
            continue

        yield _Text((*path, key), key, is_key=True)
        yield from _texts(
            value, (*path, key), seen, is_value=is_value or key in VALUE_KEYS
        )


def _is_for_people(key: str, value: Any, *, is_value: bool) -> bool:
    """Return whether this is a text like a name, that refers to nothing."""
    if key in _TITLES:
        return isinstance(value, str) and not is_template_string(value)

    return key in _NEVER_RENDERED and not is_value


def _written(text: _Text, wanted: str) -> str | None:
    """Return how a finding is written in a text, or `None` if it is not.

    The whole text, one item of a list with commas, or a word of its own in
    a template. Part of a sentence is not a use of it.
    """
    word = re.compile(rf"(?<!\w){re.escape(wanted)}(?!\w)", re.IGNORECASE)

    if not text.is_key and is_template_string(text.text):
        found = word.search(text.text)
        return found[0] if found else None

    for item in text.text.split(","):
        if item.strip().lower() == wanted.lower():
            return item.strip()

    return None


def _places(texts: list[_Text], wanted: str) -> Iterator[tuple[_Text, Place]]:
    """Go over every place a finding is written."""
    if not wanted or len(wanted) > _LONGEST:
        return

    for text in texts:
        if (written := _written(text, wanted)) is not None:
            yield text, Place(text.path, written)


def _first(texts: list[_Text], wanted: str) -> Place | None:
    """Return the first place of an ID, which can be nothing else."""
    return next((place for _, place in _places(texts, wanted)), None)


def _only(texts: list[_Text], wanted: str) -> Place | None:
    """Return the place of a word, when it cannot be about something else.

    Written once, or more often under the same field: two times the same
    `area_id` are both the finding.
    """
    places = [
        (text, place) for text, place in _places(texts, wanted) if not text.is_key
    ]
    if not places:
        return None

    if len(places) > 1:
        fields = {
            next((key for key in reversed(text.path) if isinstance(key, str)), None)
            for text, _ in places
        }
        if len(fields) > 1 or any(is_template_string(text.text) for text, _ in places):
            return None

    return places[0][1]
