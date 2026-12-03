"""Spook - Your homie. What the tools about dashboards share.

Finding a dashboard and a view in it, and a card in that view by where it
sits. Kept here rather than in one of the tools, so none of them imports
another.

A card is addressed by its position path: the keys and indexes from the
view down to it, like `cards.2`, `sections.1.cards.0`, or `cards.0.cards.1`
for a card in a stack. Positions shift when a card is added or moved, so
every card also carries a fingerprint of what it holds. A change names both,
and is refused when the card at that position is no longer that card.
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import TYPE_CHECKING, Any, Final

from homeassistant.components.lovelace import DOMAIN as LOVELACE_DOMAIN
from homeassistant.components.lovelace.const import ConfigNotFound
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.template import is_template_string

from .llm_tools import error

if TYPE_CHECKING:
    from collections.abc import Iterator

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import ToolResult
    from homeassistant.util.json import JsonObjectType

    from .ectoplasms.lovelace.dashboards import Dashboard

# The URL path of the dashboard Home Assistant opens by default.
DEFAULT_URL_PATH: Final = "lovelace"

STORAGE: Final = "storage"
YAML: Final = "yaml"

DASHBOARD_DESCRIPTION: Final = (
    "The dashboard, by its URL path, like 'lovelace' for the Overview or "
    "'dashboard-kitchen'. spook__list_dashboards lists them."
)
VIEW_DESCRIPTION: Final = (
    "The view, by its path, or by its position counted from 0 for a view "
    "without a path."
)
CARD_DESCRIPTION: Final = (
    "The card, by the position path spook__get_dashboard gives it, like "
    "'cards.2' or 'sections.1.cards.0'."
)
HASH_DESCRIPTION: Final = (
    "The hash spook__get_dashboard gave what is changed. When it no longer "
    "matches, the dashboard changed meanwhile and nothing is saved."
)

# The keys a position path walks through, from a view down to a card.
_CARD_LISTS: Final = frozenset({"cards", "sections"})
_ONE_CARD: Final = "card"

# The fields that name a card best, for a row that does not show it whole.
_LABEL_FIELDS: Final = ("title", "heading", "name", "entity")
_A_TEMPLATE: Final = "(a template)"


def fingerprint(node: Any) -> str:
    """Return a short hash of a card or view, to tell whether it changed.

    Keys sorted, so a dashboard saved with its keys in another order is
    still the same card.
    """
    written = json.dumps(node, sort_keys=True, default=str)
    return hashlib.sha256(written.encode()).hexdigest()[:12]


def dashboards(hass: HomeAssistant) -> dict[str | None, Dashboard] | None:
    """Return the dashboards by URL path, None before Lovelace is up.

    Home Assistant keeps the old default dashboard under no name. Once the
    default is a dashboard of its own, called `lovelace`, that old one is a
    leftover nobody can open, and is left out, like the repairs leave it.
    """
    if (lovelace := hass.data.get(LOVELACE_DOMAIN)) is None:
        return None

    found = dict(lovelace.dashboards)
    if DEFAULT_URL_PATH in found:
        found.pop(None, None)
    return found


def url_path_of(dashboard: Dashboard) -> str:
    """Return the URL path a dashboard is opened by."""
    return dashboard.url_path or DEFAULT_URL_PATH


def title_of(dashboard: Dashboard, config: Any) -> str:
    """Return the title the sidebar shows for a dashboard."""
    if dashboard.config and (title := dashboard.config.get("title")):
        return str(title)
    if isinstance(config, dict) and (title := config.get("title")):
        return str(title)
    if dashboard.url_path in (None, DEFAULT_URL_PATH):
        return "Overview"
    return url_path_of(dashboard)


def mode_of(dashboard: Dashboard) -> str:
    """Return whether Home Assistant stores a dashboard, or reads it from YAML."""
    return YAML if getattr(dashboard, "mode", None) == YAML else STORAGE


def yaml_file_of(hass: HomeAssistant, dashboard: Dashboard) -> str:
    """Return the file a YAML dashboard is read from, as found in the config."""
    if (path := getattr(dashboard, "path", None)) is None:
        return "its YAML file"

    try:
        return str(Path(path).relative_to(hass.config.config_dir))
    except ValueError:
        return str(path)


def lookup(hass: HomeAssistant, url_path: str) -> Dashboard | ToolResult:
    """Return the dashboard by its URL path, or why there is none to use."""
    if (found := dashboards(hass)) is None:
        return error("The dashboards of Home Assistant are not loaded.")

    wanted = url_path.strip().strip("/").lower() or DEFAULT_URL_PATH
    if (dashboard := found.get(wanted)) is not None:
        return dashboard
    if wanted == DEFAULT_URL_PATH and (dashboard := found.get(None)) is not None:
        return dashboard

    return error(
        f"There is no dashboard {wanted!r}. Use spook__list_dashboards to "
        "find the one meant."
    )


async def async_load(dashboard: Dashboard) -> dict[str, Any] | None:
    """Return the configuration of a dashboard, None when it has none.

    None is a dashboard Home Assistant makes up as it opens, like a fresh
    Overview, until somebody takes control of it. A dashboard that will not
    load at all raises: that is not one without a configuration.
    """
    try:
        config = await dashboard.async_load(force=False)
    except ConfigNotFound:
        return None
    return config if isinstance(config, dict) else None


async def async_load_or_refuse(
    hass: HomeAssistant, dashboard: Dashboard
) -> dict[str, Any] | ToolResult:
    """Return the configuration of a dashboard, or why there is none to read."""
    url_path = url_path_of(dashboard)
    try:
        config = await async_load(dashboard)
    except HomeAssistantError as err:
        where = (
            f" It is read from {yaml_file_of(hass, dashboard)}."
            if mode_of(dashboard) == YAML
            else ""
        )
        return error(f"The dashboard {url_path} could not be read: {err}.{where}")

    if config is None:
        return error(
            f"The dashboard {url_path} has no configuration of its own: Home "
            "Assistant makes it up each time it opens. It gets one once "
            "somebody takes control of it, in its edit menu."
        )
    return config


def views_of(config: dict[str, Any]) -> list[Any]:
    """Return the views of a dashboard configuration, also when there are none."""
    views = config.get("views")
    return views if isinstance(views, list) else []


def view_type(view: dict[str, Any]) -> str:
    """Return the kind of view, the way the frontend picks one."""
    if isinstance(kind := view.get("type"), str):
        return kind
    # The frontend draws a view with sections as one, whatever else it has.
    return "sections" if "sections" in view else "masonry"


def view_ref(index: int, view: dict[str, Any]) -> JsonObjectType:
    """Return how a view is named in an answer: its position and its path."""
    return {"index": index, "path": view.get("path"), "title": view.get("title")}


def find_view(
    config: dict[str, Any], url_path: str, wanted: str | int
) -> tuple[int, dict[str, Any]] | ToolResult:
    """Return a view by its path, or else by its position, and its position."""
    views = views_of(config)
    wanted = str(wanted).strip().strip("/")

    for index, view in enumerate(views):
        if isinstance(view, dict) and str(view.get("path", "")) == wanted:
            return index, view

    if (
        wanted.isdigit()
        and int(wanted) < len(views)
        and isinstance(view := views[int(wanted)], dict)
    ):
        return int(wanted), view

    known = ", ".join(
        repr(view.get("path") or str(index))
        for index, view in enumerate(views)
        if isinstance(view, dict)
    )
    return error(
        f"The dashboard {url_path} has no view {wanted!r}. Its views: "
        f"{known or 'none'}."
    )


def addressed_by_path(view: dict[str, Any], wanted: str | int) -> bool:
    """Return whether the caller named this view by its path, not its position.

    A path stays with its view. A position is whatever view sits there now,
    and the views can be reordered between two calls.
    """
    return str(view.get("path", "")) == str(wanted).strip().strip("/")


def is_card_position(segments: list[str | int]) -> bool:
    """Return whether a position ends in a card, not in a section.

    A card sits at an index of a `cards` list, or is the one `card` a
    card wraps. `sections.0` is a section: it holds cards, it is none.
    """
    match segments:
        case [*_, "cards", int()] | [*_, "card"]:
            return True
    return False


def parse_position(position: str) -> list[str | int] | None:
    """Return the keys and indexes of a position path, None if it is no path.

    Only the ways a view holds its cards: `cards` and `sections` lists, and
    the one `card` a card like a conditional card wraps.
    """
    segments: list[str | int] = []
    expects_index = False
    for part in position.strip().strip(".").split("."):
        if expects_index:
            if not part.isdigit():
                return None
            segments.append(int(part))
            expects_index = False
        elif part in _CARD_LISTS:
            segments.append(part)
            expects_index = True
        elif part == _ONE_CARD:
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


def _label(card: dict[str, Any]) -> str | None:
    """Return what names a card best, never a template."""
    for field in _LABEL_FIELDS:
        if isinstance(value := card.get(field), str) and value:
            return _A_TEMPLATE if is_template_string(value) else value
    return None


def card_row(position: str, card: dict[str, Any]) -> JsonObjectType:
    """Return a card the way a view lists it: never its whole configuration.

    A card can hold a template, like the content of a markdown card, which
    reads anything in the house. A list does not hand that out; asking for
    the one card does, see spook__get_dashboard.
    """
    row: JsonObjectType = {
        "position": position,
        "type": card.get("type") if isinstance(card.get("type"), str) else None,
        "hash": fingerprint(card),
    }
    if (label := _label(card)) is not None:
        row["label"] = label
    return row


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


def cards_in(view: dict[str, Any]) -> Iterator[tuple[str, dict[str, Any]]]:
    """Yield every card in a view, by position, the sections first."""
    sections = view.get("sections")
    if isinstance(sections, list):
        for index, section in enumerate(sections):
            if isinstance(section, dict):
                yield from _walk_cards(section.get("cards"), f"sections.{index}.cards")
    yield from _walk_cards(view.get("cards"), "cards")


def card_count(view: dict[str, Any]) -> int:
    """Return how many cards a view shows on its own, not counting stacked ones."""
    count = len(cards) if isinstance(cards := view.get("cards"), list) else 0
    if isinstance(sections := view.get("sections"), list):
        count += sum(
            len(section["cards"])
            for section in sections
            if isinstance(section, dict) and isinstance(section.get("cards"), list)
        )
    return count
