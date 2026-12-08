"""Spook - Your homie. What the tools about dashboards share.

Finding a dashboard and a view in it, and what of it may be shown. Kept
here rather than in one of the tools, so none of them imports another.
Where the cards of a view sit is `dashboards/layout.py`.

A card is addressed by its position path. Positions shift when a card is
added or moved, so every card also carries a fingerprint of what it holds.
A change names both, and is refused when the card at that position is no
longer that card.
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

from ..llm_tools.base import error

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext, ToolResult
    from homeassistant.util.json import JsonObjectType

    from ..ectoplasms.lovelace.dashboards import Dashboard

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
    "'cards.2', 'sections.1.cards.0' or 'header.card'."
)
HASH_DESCRIPTION: Final = (
    "The hash spook__get_dashboard gave what is changed. When it no longer "
    "matches, the dashboard changed meanwhile and nothing is saved."
)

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


def near_matches(hass: HomeAssistant, url_path: str) -> list[str]:
    """Return the URL paths that differ from this one only in capitals.

    The dashboards page takes capitals, like `Kitchen-Tablet`, so there can
    be a `kitchen-tablet` next to it, and both are dashboards of their own.
    """
    given = url_path.strip().strip("/")
    return sorted(
        key
        for key in dashboards(hass) or {}
        if key is not None and key != given and key.lower() == given.lower()
    )


def lookup(
    hass: HomeAssistant, url_path: str, *, exact: bool = False
) -> Dashboard | ToolResult:
    """Return the dashboard by its URL path, or why there is none to use.

    As written first. Only to read one, and only when there is no doubt
    which: one dashboard whose URL path differs only in capitals. A change
    goes by the URL path exactly as written, `exact`, so it never lands on
    another dashboard than the one meant.
    """
    if (found := dashboards(hass)) is None:
        return error("The dashboards of Home Assistant are not loaded.")

    given = url_path.strip().strip("/")
    if (dashboard := _as_written(found, given, exact=exact)) is not None:
        return dashboard

    near = near_matches(hass, given)
    if len(near) == 1 and not exact:
        return found[near[0]]
    if near and exact:
        return error(
            f"There is no dashboard {given!r}, only {', '.join(map(repr, near))}, "
            "written with other capitals. A change goes by the URL path exactly "
            "as written."
        )
    if near:
        return error(
            f"{given!r} could be {' or '.join(map(repr, near))}: they differ "
            "only in capitals. Give the URL path exactly as written."
        )
    return error(
        f"There is no dashboard {given or DEFAULT_URL_PATH!r}. Use "
        "spook__list_dashboards to find the one meant."
    )


def _as_written(
    found: dict[str | None, Dashboard], given: str, *, exact: bool
) -> Dashboard | None:
    """Return the dashboard by its URL path as written, None when there is none.

    The Overview also by no URL path at all, and under the name it had
    before it was a dashboard of its own.
    """
    if given and (dashboard := found.get(given)) is not None:
        return dashboard
    if given in ("", DEFAULT_URL_PATH) or (
        not exact and given.lower() == DEFAULT_URL_PATH
    ):
        return found.get(DEFAULT_URL_PATH) or found.get(None)
    return None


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


def file_values_shown(dashboard: Dashboard, llm_context: LLMContext) -> bool:
    """Return whether what a dashboard holds may be shown as it is written.

    Always for a dashboard Home Assistant stores. A YAML dashboard comes
    with its secrets filled in as Home Assistant reads the file, and nothing
    tells a secret apart from the rest. A title, a view path or a card name
    is what the dashboard shows whoever opens it, so a signed-in
    administrator gets those. A request without a user gets positions,
    types and hashes only.
    """
    if mode_of(dashboard) != YAML:
        return True
    return llm_context.context is not None and llm_context.context.user_id is not None


def view_ref(index: int, view: dict[str, Any], *, shown: bool = True) -> JsonObjectType:
    """Return how a view is named in an answer: its position and its path."""
    if not shown:
        return {"index": index, "path": None, "title": None}
    return {"index": index, "path": view.get("path"), "title": view.get("title")}


def find_view(
    config: dict[str, Any],
    url_path: str,
    wanted: str | int,
    *,
    shown: bool = True,
) -> tuple[int, dict[str, Any]] | ToolResult:
    """Return a view by its path, or else by its position, and its position.

    Not shown, a view is found by its position only, and the error lists
    positions: a path it took would tell a guess was right.
    """
    views = views_of(config)
    wanted = str(wanted).strip().strip("/")

    for index, view in enumerate(views):
        if shown and isinstance(view, dict) and str(view.get("path", "")) == wanted:
            return index, view

    # Only the digits 0 to 9: `isdigit` also takes a superscript two,
    # which no int() reads.
    if (
        wanted.isascii()
        and wanted.isdigit()
        and int(wanted) < len(views)
        and isinstance(view := views[int(wanted)], dict)
    ):
        return int(wanted), view

    known = ", ".join(
        repr((shown and view.get("path")) or str(index))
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


def _label(card: dict[str, Any]) -> str | None:
    """Return what names a card best, never a template."""
    for field in _LABEL_FIELDS:
        if isinstance(value := card.get(field), str) and value:
            return _A_TEMPLATE if is_template_string(value) else value
    return None


def card_row(
    position: str, card: dict[str, Any], *, shown: bool = True
) -> JsonObjectType:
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
    if shown and (label := _label(card)) is not None:
        row["label"] = label
    return row
