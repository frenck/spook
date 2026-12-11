"""Spook - Your homie. Home Assistant's sidebar items, to read and to change.

Home Assistant keeps one set of changes per sidebar item, for everybody: a
name, an icon, whether it shows, whether it is for administrators only.
Spook's panel changes them with Home Assistant's own `frontend/update_panel`
command. This is the same, for Spook's tools for assistants, which have no
websocket connection to send that command over.

Which items can be changed is the same as on the panel's Sidebar page
(`frontend/panel/src/sidebar.ts`). Keep the two in step.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, Literal

import voluptuous as vol

from homeassistant.core import callback
from homeassistant.helpers import config_validation as cv

from ..base.core_compat import (
    async_get_panel_changes,
    async_get_panels,
    async_set_panel_changes,
)
from .sidebar_shortcuts import COMPONENT_NAME

if TYPE_CHECKING:
    from collections.abc import Mapping

    from homeassistant.components.frontend import Panel
    from homeassistant.core import HomeAssistant

#: What can change about a sidebar item, by the names Home Assistant uses.
FIELDS: Final = ("title", "icon", "show_in_sidebar", "require_admin")

# Panels the sidebar draws by itself, whatever they say: Settings, the
# profile, and the page for an address that leads nowhere. A name or an icon
# for them would change nothing (`FIXED_PANELS` in the frontend).
_FIXED_PANELS: Final = frozenset({"config", "profile", "notfound"})

# Panels the frontend uses on the inside, never for the sidebar: the one
# that shows an app's own page, and every one whose path starts with an
# underscore, like the redirect behind My Home Assistant links. A name would
# put them in the sidebar, as a link to nothing (`SYSTEM_PANELS` in the
# frontend).
_INTERNAL_PANELS: Final = frozenset({"app"})

#: The panel the frontend always calls Marketplace, whatever its title.
MARKETPLACE_PANEL: Final = "marketplace"

#: Why an item cannot be changed like that. Forever once shipped.
#:
#: - `not_found`: Home Assistant has no item at that path.
#: - `fixed`: the sidebar shows it the same way whatever it says.
#: - `shortcut`: one of Spook's own shortcuts, which change on their own.
#: - `fixed_name`: the Marketplace, which is always called that.
#: - `invalid_icon`: a new icon Home Assistant does not take.
type SidebarItemProblem = Literal[
    "not_found", "fixed", "shortcut", "fixed_name", "invalid_icon"
]

NOT_FOUND: Final = "not_found"
FIXED_NAME: Final = "fixed_name"
INVALID_ICON: Final = "invalid_icon"

_ERROR_MESSAGES: Final[dict[str, str]] = {
    "not_found": "Home Assistant has no sidebar item at that path",
    "fixed": "The sidebar always shows this item the same way",
    "shortcut": "This is one of Spook's sidebar shortcuts",
    "fixed_name": (
        "Home Assistant always calls the Marketplace Marketplace, so another "
        "name would not show"
    ),
    "invalid_icon": "That is not an icon: give a set and a name, like 'mdi:hammer'",
}


class SidebarItemError(ValueError):
    """A change a sidebar item cannot take, with why."""

    def __init__(self, code: SidebarItemProblem) -> None:
        """Hold the reason."""
        super().__init__(_ERROR_MESSAGES[code])
        self.code = code


@callback
def _problem(panel: Panel) -> SidebarItemProblem | None:
    """Return why this panel is not a sidebar item to change, None if it is."""
    url_path = panel.frontend_url_path
    if (
        url_path in _FIXED_PANELS
        or url_path in _INTERNAL_PANELS
        or url_path.startswith("_")
    ):
        return "fixed"

    if panel.component_name == COMPONENT_NAME:
        return "shortcut"

    # X-ray's address while it has no item: it only sends an old link on to
    # Spook's panel. Shown, it would put X-ray in the sidebar while Spook's
    # own switch for it says off (`forwardsOnly` in the frontend).
    if (panel.config or {}).get("forward"):
        return "fixed"

    return None


@callback
def _own(panel: Panel) -> dict[str, Any]:
    """Return what a panel came with, before anybody changed it."""
    return {
        "title": panel.sidebar_title,
        "icon": panel.sidebar_icon,
        "show_in_sidebar": panel.show_in_sidebar,
        "require_admin": panel.require_admin,
    }


@callback
def _describe(hass: HomeAssistant, panel: Panel) -> dict[str, Any]:
    """Return a sidebar item: what it is now, and what was changed of it."""
    own = _own(panel)
    changes = async_get_panel_changes(hass, panel.frontend_url_path)
    return {
        "url_path": panel.frontend_url_path,
        **own,
        **{field: changes[field] for field in FIELDS if field in changes},
        "changed": [field for field in FIELDS if field in changes],
        "own": own,
    }


@callback
def _check_icon(hass: HomeAssistant, panel: Panel, icon: str) -> str:
    """Return a new icon as Home Assistant takes it.

    Only an icon that changes is held to that. One the item has already,
    like `legacy-bell` from an integration, comes back along with a new
    name, and that rename should still go through.
    """
    if icon == _describe(hass, panel)["icon"]:
        return icon

    try:
        return cv.icon(icon)
    except vol.Invalid as err:
        raise SidebarItemError(INVALID_ICON) from err


@callback
def async_describe_sidebar_items(hass: HomeAssistant) -> list[dict[str, Any]]:
    """Return every sidebar item that can be changed, by URL path."""
    return [
        _describe(hass, panel)
        for url_path, panel in sorted(async_get_panels(hass).items())
        if _problem(panel) is None
    ]


@callback
def async_check_sidebar_item_changes(
    hass: HomeAssistant, url_path: str, changes: Mapping[str, Any]
) -> dict[str, Any]:
    """Return the changes to a sidebar item the way they are kept.

    A part that is None, an empty name or icon, or anything set to what the
    item came with goes back to what it came with. That leaves nothing
    behind for a later Home Assistant to keep, should it change what the
    item comes with. A part left out stays as it is.

    Raises `SidebarItemError` for a change the item cannot take. Changes
    nothing either way, so a caller with several items to change can check
    every one of them before it changes the first.
    """
    if (panel := async_get_panels(hass).get(url_path)) is None:
        raise SidebarItemError(NOT_FOUND)

    if (problem := _problem(panel)) is not None:
        raise SidebarItemError(problem)

    own = _own(panel)
    tidied: dict[str, Any] = {}
    for field in FIELDS:
        if field not in changes:
            continue
        value = changes[field]
        if isinstance(value, str):
            value = value.strip() or None
        # The panel's own name or icon as well: kept as a change, it would
        # hide the panel's own once that changes, like a dashboard renamed.
        if value == own[field]:
            value = None
        tidied[field] = value

    if tidied.get("title") is not None and url_path == MARKETPLACE_PANEL:
        raise SidebarItemError(FIXED_NAME)

    if (icon := tidied.get("icon")) is not None:
        tidied["icon"] = _check_icon(hass, panel, icon)

    return tidied


@callback
def async_set_sidebar_item_changes(
    hass: HomeAssistant, url_path: str, tidied: Mapping[str, Any]
) -> bool:
    """Change a sidebar item for everybody, with changes checked before.

    Returns whether anything changed. Setting what it is already writes
    nothing and tells no frontend.
    """
    if not tidied:
        return False

    return async_set_panel_changes(hass, url_path, tidied)


@callback
def async_update_sidebar_item(
    hass: HomeAssistant, url_path: str, changes: Mapping[str, Any]
) -> dict[str, Any]:
    """Change a sidebar item for everybody, and return what it is now.

    Raises `SidebarItemError` for a change the item cannot take, and
    nothing changes.
    """
    tidied = async_check_sidebar_item_changes(hass, url_path, changes)
    async_set_sidebar_item_changes(hass, url_path, tidied)

    return _describe(hass, async_get_panels(hass)[url_path])
