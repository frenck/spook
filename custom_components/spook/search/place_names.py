"""Spook - Your homie. Areas, floors and labels, by what a model calls them.

A model names a place the way the person it talks to does: "Kitchen",
"kitchen", or an alias like "Keuken". The tools that filter by a place
take any of those, and the ID too.

An ID goes first. Home Assistant lets a name or an alias be the ID of
another place, and the place with that ID is the one a filter means.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Final, Literal

from homeassistant.core import callback
from homeassistant.helpers import (
    area_registry as ar,
    floor_registry as fr,
    label_registry as lr,
)

if TYPE_CHECKING:
    from collections.abc import Callable

    from homeassistant.core import HomeAssistant

#: How a place someone named was found in the house.
BY_ID: Final = "id"
BY_NAME: Final = "name"
BY_ALIAS: Final = "alias"


class PlaceMatchError(ValueError):
    """A name that is more than one place in the house, with why.

    Says nothing of what happens next: a tool that changes the house adds
    that nothing was changed (`nothing_changed`), one that only reads does
    not.
    """


NOTHING_CHANGED: Final = "Nothing was changed."


def nothing_changed(message: str) -> str:
    """Return why a change was refused, ending in that nothing was changed."""
    if message.endswith(NOTHING_CHANGED):
        return message
    return f"{message} {NOTHING_CHANGED}"


def match_place[EntryT: (ar.AreaEntry, fr.FloorEntry)](
    by_name: EntryT | None, by_alias: list[EntryT], what: str, name: str
) -> tuple[EntryT | None, str | None]:
    """Return the existing place a name is, and how it was found.

    By its name first, then by an alias. An alias two of them share says
    nothing about which one is meant: raises `PlaceMatchError`, rather than
    guess. The tools that change the house lean on this, so the one they
    change is the one the person meant.
    """
    if by_name is not None:
        return by_name, BY_NAME
    if len(by_alias) == 1:
        return by_alias[0], BY_ALIAS
    if by_alias:
        names = ", ".join(sorted(entry.name for entry in by_alias))
        msg = (
            f"{name} is an alias of more than one {what}: {names}. Use the "
            f"name of the {what} that is meant."
        )
        raise PlaceMatchError(msg)
    return None, None


def _matches(value: str, *names: str) -> bool:
    """Return whether a filter value is one of the names, case aside."""
    folded = value.strip().casefold()
    return any(folded == name.casefold() for name in names)


def _by_id[EntryT](get: Callable[[str], EntryT | None], value: str) -> EntryT | None:
    """Return the place with this ID, in any case.

    Home Assistant looks an ID up as written, and makes every ID it hands
    out lowercase. Looked up as written first, for one made otherwise.
    """
    return get(value) or get(value.casefold())


@callback
def async_find_area_id(hass: HomeAssistant, value: str) -> str | None:
    """Return the ID of the area a filter names: by ID, name or alias."""
    areas = list(ar.async_get(hass).async_list_areas())
    for area in areas:
        if _matches(value, area.id):
            return area.id

    for area in areas:
        if _matches(value, area.name, *area.aliases):
            return area.id
    return None


@callback
def async_find_floor_id(hass: HomeAssistant, value: str) -> str | None:
    """Return the ID of the floor a filter names: by ID, name or alias."""
    floors = list(fr.async_get(hass).async_list_floors())
    for floor in floors:
        if _matches(value, floor.floor_id):
            return floor.floor_id

    for floor in floors:
        if _matches(value, floor.name, *floor.aliases):
            return floor.floor_id
    return None


@callback
def async_find_label(hass: HomeAssistant, value: str) -> lr.LabelEntry | None:
    """Return the label a filter names: by ID or name. Labels have no aliases."""
    labels = list(lr.async_get(hass).async_list_labels())
    for label in labels:
        if _matches(value, label.label_id):
            return label

    for label in labels:
        if _matches(value, label.name):
            return label
    return None


@callback
def async_match_floor(
    hass: HomeAssistant, value: str
) -> tuple[fr.FloorEntry | None, str | None]:
    """Return the floor a name of the person is, and how it was found.

    By its ID first, then like `match_place`: by name, then by an alias
    only one floor has. Raises `PlaceMatchError` for an alias of several.
    """
    registry = fr.async_get(hass)
    value = value.strip()
    if (floor := _by_id(registry.async_get_floor, value)) is not None:
        return floor, BY_ID
    return match_place(
        registry.async_get_floor_by_name(value),
        registry.async_get_floors_by_alias(value),
        "floor",
        value,
    )


@callback
def async_match_area(
    hass: HomeAssistant, value: str
) -> tuple[ar.AreaEntry | None, str | None]:
    """Return the area a name of the person is, and how it was found.

    By its ID first, then like `match_place`: by name, then by an alias
    only one area has. Raises `PlaceMatchError` for an alias of several.
    """
    registry = ar.async_get(hass)
    value = value.strip()
    if (area := _by_id(registry.async_get_area, value)) is not None:
        return area, BY_ID
    return match_place(
        registry.async_get_area_by_name(value),
        registry.async_get_areas_by_alias(value),
        "area",
        value,
    )


@callback
def async_find_place(
    hass: HomeAssistant, kind: Literal["floor", "area"], value: str
) -> tuple[str, str] | str:
    """Return the ID and name of the floor or area a person named, or why not.

    By ID, name or alias, like `async_match_floor` and `async_match_area`.
    An alias of more than one is refused with the ones it matches, rather
    than guessed. One that is not there is said with the ones there are,
    so the next try can pick one.
    """
    try:
        if kind == "floor":
            floor, _ = async_match_floor(hass, value)
            if floor is not None:
                return floor.floor_id, floor.name
            known = [entry.name for entry in fr.async_get(hass).async_list_floors()]
        else:
            area, _ = async_match_area(hass, value)
            if area is not None:
                return area.id, area.name
            known = [entry.name for entry in ar.async_get(hass).async_list_areas()]
    except PlaceMatchError as err:
        return str(err)

    return (
        f"No {kind} is called {value}, by ID, name or alias. The {kind}s "
        f"there are: {', '.join(known) or 'none'}."
    )
