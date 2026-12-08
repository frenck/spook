"""Spook - Your homie. Where the cards of a view are, and which ones show.

A card is addressed by its position path: the keys and indexes from the
view down to it, like `cards.2`, `sections.1.cards.0`, `header.card`, or
`cards.0.cards.1` for a card in a stack.

Which places a view draws depends on its layout, picked the way the
frontend picks it, with the same reader the repairs use. A masonry or
sidebar view draws its `cards`, a panel view only the first of those, and
a sections view its sections, the sections of its sidebar, and the card in
its header and footer. A view drawn by a strategy shows none of what is
stored in it: the strategy makes the view as it opens.
"""

from __future__ import annotations

import re
from typing import TYPE_CHECKING, Any, Final

from .dashboard_extraction import view_layout

if TYPE_CHECKING:
    from collections.abc import Iterator

SECTIONS: Final = "sections"
PANEL: Final = "panel"

# The keys a position path walks through, from a view down to a card.
_CARD_LISTS: Final = frozenset({"cards", "sections"})
_ONE_CARD: Final = "card"
# The parts of a sections view, besides its sections, that hold cards.
_VIEW_PARTS: Final = frozenset({"header", "footer", "sidebar"})
_VIEW_PARTS_WITH_A_CARD: Final = ("header", "footer")

# A card the view itself places, rather than one in a stack.
_PLACED_BY_THE_VIEW: Final = re.compile(
    r"cards\.\d+|(sidebar\.)?sections\.\d+\.cards\.\d+|(header|footer)\.card"
)


def view_type(view: dict[str, Any]) -> str:
    """Return the layout the frontend draws a view with."""
    return str(view_layout(view))


def is_card_position(segments: list[str | int]) -> bool:
    """Return whether a position ends in a card, not in a section.

    A card sits at an index of a `cards` list, or is the one `card` a
    card or a header wraps. `sections.0` is a section: it holds cards, it
    is none.
    """
    match segments:
        case [*_, "cards", int()] | [*_, "card"]:
            return True
    return False


def parse_position(position: str) -> list[str | int] | None:
    """Return the keys and indexes of a position path, None if it is no path.

    Only the ways a view holds its cards: `cards` and `sections` lists, the
    one `card` a card like a conditional card wraps, and the header, footer
    and sidebar of a sections view.
    """
    segments: list[str | int] = []
    expects_index = False
    for number, part in enumerate(position.strip().strip(".").split(".")):
        if expects_index:
            # Only the digits 0 to 9: `isdigit` also takes a superscript
            # two, which no int() reads.
            if not (part.isascii() and part.isdigit()):
                return None
            segments.append(int(part))
            expects_index = False
        elif part in _CARD_LISTS:
            segments.append(part)
            expects_index = True
        elif part == _ONE_CARD or (number == 0 and part in _VIEW_PARTS):
            segments.append(part)
        else:
            return None

    return None if expects_index or not segments else segments


def node_at(view: dict[str, Any], segments: list[str | int]) -> Any:
    """Return what sits at a position in a view, None when nothing does."""
    node: Any = view
    for segment in segments:
        if isinstance(segment, int):
            if not isinstance(node, list) or segment >= len(node):
                return None
        elif not isinstance(node, dict):
            return None
        node = node.get(segment) if isinstance(node, dict) else node[segment]
    return node


def replaced(node: Any, segments: list[str | int], value: Any) -> Any:
    """Return a copy of the node with only what sits at the position replaced.

    Only the lists and mappings on the way down are copied. Everything next
    to them is the very same object as before: a change of one card leaves
    every other card exactly as it was.
    """
    if not segments:
        return value

    head, *rest = segments
    if isinstance(head, int):
        copy = list(node)
        copy[head] = replaced(node[head], rest, value)
        return copy

    copy = dict(node)
    copy[head] = replaced(node.get(head), rest, value)
    return copy


def position_of(segments: list[str | int]) -> str:
    """Return a position path as written."""
    return ".".join(str(segment) for segment in segments)


def _walk_cards(cards: Any, prefix: str) -> Iterator[tuple[str, dict[str, Any]]]:
    """Yield every card in a list of cards, and the cards in those, in order."""
    if not isinstance(cards, list):
        return

    for index, card in enumerate(cards):
        if not isinstance(card, dict):
            continue
        position = f"{prefix}.{index}"
        yield position, card
        yield from _walk_card(card, position)


def _walk_card(
    card: dict[str, Any], position: str
) -> Iterator[tuple[str, dict[str, Any]]]:
    """Yield the cards a card holds: a stack its cards, a conditional its card."""
    yield from _walk_cards(card.get("cards"), f"{position}.cards")
    if isinstance(inner := card.get(_ONE_CARD), dict):
        inner_position = f"{position}.{_ONE_CARD}"
        yield inner_position, inner
        yield from _walk_card(inner, inner_position)


def _walk_sections(sections: Any, prefix: str) -> Iterator[tuple[str, dict[str, Any]]]:
    """Yield the cards in a list of sections."""
    if not isinstance(sections, list):
        return

    for index, section in enumerate(sections):
        # A section drawn by a strategy makes its cards as it opens, and a
        # section of a type other than grid draws them its own way, if at
        # all. What is stored in either is not what shows, the way the
        # repairs read it too.
        if (
            isinstance(section, dict)
            and "strategy" not in section
            and (section.get("type") or "grid") == "grid"
        ):
            yield from _walk_cards(section.get("cards"), f"{prefix}.{index}.cards")


def cards_in(view: dict[str, Any]) -> Iterator[tuple[str, dict[str, Any]]]:
    """Yield every card in the places the layout of a view draws, by position.

    Cards stored in a place the layout does not draw, like `cards` left in
    a sections view, are not part of the view anyone sees.
    """
    if "strategy" in view:
        return

    if view_type(view) != SECTIONS:
        yield from _walk_cards(view.get("cards"), "cards")
        return

    yield from _walk_sections(view.get("sections"), "sections")
    if isinstance(sidebar := view.get("sidebar"), dict):
        yield from _walk_sections(sidebar.get("sections"), "sidebar.sections")
    for part in _VIEW_PARTS_WITH_A_CARD:
        if isinstance(holder := view.get(part), dict) and isinstance(
            card := holder.get(_ONE_CARD), dict
        ):
            yield f"{part}.{_ONE_CARD}", card
            yield from _walk_card(card, f"{part}.{_ONE_CARD}")


def stored(view: dict[str, Any]) -> set[str]:
    """Return the positions of every card a view stores, drawn or not.

    Every place a card can be kept, whatever the layout: the cards of the
    view, of its sections and its sidebar, and its header and footer.
    """
    places: list[tuple[str, dict[str, Any]]] = [
        *_walk_cards(view.get("cards"), "cards")
    ]
    for prefix, sections in (
        ("sections", view.get("sections")),
        ("sidebar.sections", _part_of(view, "sidebar", "sections")),
    ):
        if isinstance(sections, list):
            for index, section in enumerate(sections):
                if isinstance(section, dict):
                    places.extend(
                        _walk_cards(section.get("cards"), f"{prefix}.{index}.cards")
                    )
    for part in _VIEW_PARTS_WITH_A_CARD:
        if isinstance(card := _part_of(view, part, _ONE_CARD), dict):
            places.append((f"{part}.{_ONE_CARD}", card))
            places.extend(_walk_card(card, f"{part}.{_ONE_CARD}"))
    return {position for position, _card in places}


def _part_of(view: dict[str, Any], part: str, key: str) -> Any:
    """Return what a part of a view, like its sidebar, keeps under a key."""
    holder = view.get(part)
    return holder.get(key) if isinstance(holder, dict) else None


def is_hidden(view: dict[str, Any], position: str) -> bool:
    """Return whether a card in the places of a view is still not drawn.

    A panel view draws only its first card, and says so about the rest.
    """
    return view_type(view) == PANEL and not (
        position == "cards.0" or position.startswith("cards.0.")
    )


def drawn(view: dict[str, Any]) -> set[str]:
    """Return the positions of every card the view draws."""
    return {
        position for position, _card in cards_in(view) if not is_hidden(view, position)
    }


def card_count(view: dict[str, Any]) -> int:
    """Return how many cards a view draws itself, not counting stacked ones."""
    return sum(1 for position in drawn(view) if _PLACED_BY_THE_VIEW.fullmatch(position))
