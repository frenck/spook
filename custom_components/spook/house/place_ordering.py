"""Spook - Your homie. Putting floors and areas in the order a person wants.

Home Assistant keeps one order of the floors, and one of all the areas,
and shows them that way: the floors top to bottom on the areas page, the
areas on each floor in the order they have among each other. The page
sets it by dragging, and hands the registry the whole new list, which is
what the tools that order them do too.

A person names the ones they care about. Those go first, in their order;
the ones they did not name keep their own order, after them.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from ..search.place_names import PlaceMatchError

if TYPE_CHECKING:
    from collections.abc import Callable, Sequence

    from homeassistant.helpers import area_registry as ar, floor_registry as fr


def resolve_named[EntryT: (ar.AreaEntry, fr.FloorEntry)](
    names: Sequence[str],
    match: Callable[[str], tuple[EntryT | None, str | None]],
    entry_id: Callable[[EntryT], str],
    what: str,
    known: Sequence[str],
) -> list[EntryT]:
    """Return the floors or areas a person named, in their order.

    Raises `PlaceMatchError` for a name that is none of them, or more
    than one, and for one named twice: an order with a guess in it is
    not the order that was asked for.
    """
    found: list[EntryT] = []
    unknown: list[str] = []
    named_as: dict[str, str] = {}

    for name in names:
        entry, _ = match(name)
        if entry is None:
            unknown.append(name)
            continue

        if (first := named_as.get(entry_id(entry))) is not None:
            msg = (
                f"{first} and {name} are the same {what}: {entry.name}. Name "
                "each once. Nothing was changed."
            )
            raise PlaceMatchError(msg)

        named_as[entry_id(entry)] = name
        found.append(entry)

    if unknown:
        msg = (
            f"No {what} is called {', '.join(unknown)}, by ID, name or alias. "
            f"The {what}s there are: {', '.join(known) or 'none'}. Nothing "
            "was changed."
        )
        raise PlaceMatchError(msg)

    return found


def named_first(current: Sequence[str], named: Sequence[str]) -> list[str]:
    """Return the IDs with the named ones first, in their order.

    The others follow in the order they had.
    """
    wanted = set(named)
    return [*named, *(item for item in current if item not in wanted)]
