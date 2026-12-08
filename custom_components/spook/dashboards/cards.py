"""Spook - Your homie. Taking a card out of its place, and putting one in.

What the tools that add, move or delete a card share: where a card can go,
and what a view looks like with a card taken out or put in. Nothing here
saves: `dashboard_writing` does that, once the change is worked out.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final

from homeassistant.helpers.llm import ToolResult

from .dashboard_layout import (
    PANEL,
    SECTIONS,
    drawn,
    is_card_position,
    node_at,
    parse_position,
    position_of,
    replaced,
    view_type,
)
from .dashboard_tools import CARD_DESCRIPTION, addressed_by_path, fingerprint
from .dashboard_writing import CHANGED_MEANWHILE
from .llm_tools import error

if TYPE_CHECKING:
    from collections.abc import Sequence

# The parts of a sections view that hold one card of their own. That card
# can go: the header or footer stays, without a card.
_PARTS_WITH_ONE_CARD: Final = frozenset({"header", "footer"})


def card_as_seen(
    view: dict[str, Any], position: str, expected: str
) -> tuple[list[str | int], dict[str, Any]] | ToolResult:
    """Return a card by its position, once it is the card the caller saw.

    Refused when the card at that position is not the one with that hash:
    a card added or moved meanwhile shifts the others, and the change would
    land on a card nobody meant. And when the layout does not draw it: a
    card nobody sees is not one anybody picked.
    """
    if "strategy" in view:
        return error(
            "This view is drawn by a strategy, which makes its cards as it "
            "opens. It has no cards of its own. Nothing was saved."
        )

    segments = parse_position(position)
    if segments is None or not is_card_position(segments):
        return error(
            f"{position!r} is not the position of a card. {CARD_DESCRIPTION} "
            "Nothing was saved."
        )
    if not isinstance(card := node_at(view, segments), dict):
        return error(
            f"There is no card at {position} in this view. Nothing was saved. "
            "spook__get_dashboard lists the cards it has."
        )
    if position_of(segments) not in drawn(view):
        return error(
            f"The card at {position} is stored, but the layout of this view "
            "does not draw it. Nothing was saved."
        )
    if fingerprint(card) != expected:
        return error(
            f"The card at {position} is not the card with hash {expected}. "
            f"{CHANGED_MEANWHILE}"
        )
    return segments, card


def card_container(
    view: dict[str, Any], into: str
) -> tuple[list[str | int], dict[str, Any]] | ToolResult:
    """Return where a new card goes, by position, and what is there.

    The cards of the view itself, of one of its sections, or of a card
    that holds cards, like a stack.
    """
    segments: list[str | int] = []
    if into:
        if (parsed := parse_position(into)) is None:
            return error(
                f"{into!r} is not a place for a card. Leave into out for the "
                "view itself, or give a section like 'sections.0', or a "
                "stack card by its position."
            )
        segments = parsed

    if not isinstance(container := node_at(view, segments), dict):
        return error(f"There is nothing at {into} in this view. Nothing was saved.")

    if not segments and view_type(view) == SECTIONS:
        sections = len(view.get("sections") or [])
        return error(
            f"This view keeps its cards in sections ({sections} of them). "
            "Give into, like 'sections.0'. Nothing was saved."
        )

    # A section takes cards even before it has any. A card only when it
    # holds a list of them already, like a stack.
    match segments:
        case [] | ["sections", int()] | ["sidebar", "sections", int()]:
            takes_cards = True
        case _:
            takes_cards = isinstance(container.get("cards"), list)
    if not takes_cards:
        return error(
            f"The card at {into} holds no cards. Only a card like a stack "
            "or a grid takes cards. Nothing was saved."
        )
    return segments, container


def place_for_card(
    view: dict[str, Any],
    into: str,
    wanted_view: str | int,
    expected: str | None,
    hash_name: str,
) -> list[str | int] | ToolResult:
    """Return where a card can go, by position, once it is what the caller saw.

    A section or stack is named by its position, and so is a view without
    a path. Positions shift when the dashboard changes between two calls,
    so then the hash of where the card goes is required: without it, the
    card could land in a section, stack or view nobody meant. `hash_name`
    is what the caller hands that hash in as.
    """
    if isinstance(place := card_container(view, into), ToolResult):
        return place
    segments, container = place

    if expected is None and (into or not addressed_by_path(view, wanted_view)):
        return error(
            f"Give the hash spook__get_dashboard gave {into or 'the view'}, as "
            f"{hash_name}, so the card cannot land somewhere else. Nothing "
            "was saved."
        )
    if expected is not None and fingerprint(container) != expected:
        return error(
            f"What is at {into or 'the view'} is not what has hash "
            f"{expected}. {CHANGED_MEANWHILE}"
        )
    return segments


def put_in(
    view: dict[str, Any],
    container_segments: list[str | int],
    card: dict[str, Any],
    index: int | None,
    where: str,
) -> tuple[list[str | int], dict[str, Any]] | ToolResult:
    """Return where the card lands, and the view with it put in there.

    At the index among the cards there, or at the end. `where` names the
    place in a refusal, the way the caller named it.
    """
    container = node_at(view, container_segments)
    cards = container.get("cards") if isinstance(container, dict) else None
    cards = cards if isinstance(cards, list) else []
    if not container_segments and view_type(view) == PANEL and cards:
        return error(
            "This is a panel view: it shows its first card only, and has one. "
            "Add the card into that one, if it holds cards. Nothing was saved."
        )

    at = len(cards) if index is None else min(index, len(cards))
    segments = [*container_segments, "cards", at]
    new_view = replaced(
        view, [*container_segments, "cards"], [*cards[:at], card, *cards[at:]]
    )

    # The layout of a view decides which of its places it draws: cards left
    # in sections of a masonry view, or the other way around, never show.
    if position_of(segments) not in drawn(new_view):
        return error(
            f"A card at {where} would not show: a {view_type(view)} view "
            "does not draw that place. Nothing was saved."
        )
    return segments, new_view


def taken_out(
    view: dict[str, Any], segments: Sequence[str | int], position: str
) -> dict[str, Any] | ToolResult:
    """Return the view with the card at this position taken out.

    A card in a list of cards leaves the list, and the cards after it move
    up one. The card in the header or footer of a sections view leaves an
    empty header or footer. Not the one card a card wraps, like the card of
    a conditional card: that card would be left wrapping nothing.
    """
    match list(segments):
        case [*holder, "cards", int() as at]:
            cards = node_at(view, [*holder, "cards"])
            return replaced(view, [*holder, "cards"], [*cards[:at], *cards[at + 1 :]])
        case [str() as part, "card"] if part in _PARTS_WITH_ONE_CARD:
            holder = {key: value for key, value in view[part].items() if key != "card"}
            return replaced(view, [part], holder)

    return error(
        f"The card at {position} is the one card the card around it wraps, "
        "like the card of a conditional card. Without it, that card wraps "
        "nothing. Take out the card around it, or change it with "
        "spook__save_card. Nothing was saved."
    )


def shifted(
    segments: list[str | int], taken: Sequence[str | int]
) -> list[str | int] | None:
    """Return a position as it is once the card at `taken` is out of its list.

    The cards after the one taken out move up one, and so does everything
    in them. None when the position is in the card taken out itself.
    """
    if list(segments[: len(taken)]) == list(taken):
        return None

    match list(taken):
        case [*holder, "cards", int() as at]:
            depth = len(holder) + 1
            if (
                segments[:depth] == [*holder, "cards"]
                and len(segments) > depth
                and isinstance(index := segments[depth], int)
                and index > at
            ):
                return [*segments[:depth], index - 1, *segments[depth + 1 :]]
    return list(segments)
