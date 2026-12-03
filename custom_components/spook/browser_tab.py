"""Spook - Your homie. Your own name and icon for Home Assistant in a browser.

For somebody with several Home Assistants in as many tabs, or a tablet on
the wall that should say which one it is. Set on the Settings page of
Spook's panel.

Two halves. This one is the web app manifest: the name and the icon Home
Assistant gets when somebody installs it as an app, or adds it to a home
screen. Home Assistant hands out the manifest as it is at the moment it is
asked, and its service worker never keeps a copy, so a change counts from
the next time a browser asks. No restart.

The other half is the tab of a page that is open, which the dashboard
bundle looks after (`frontend/dashboard/src/browser-tab.ts`). That is the
title and the icon in the document's head, nothing else: the sidebar, the
login page and the moment before the bundle loads keep Home Assistant's own.
"""

from __future__ import annotations

from copy import deepcopy
from pathlib import PurePosixPath
from typing import TYPE_CHECKING, Any, Final

from homeassistant.components.frontend import MANIFEST_JSON, add_manifest_json_key
from homeassistant.core import callback
from homeassistant.helpers.dispatcher import async_dispatcher_connect

from .settings import (
    BROWSER_TAB_ICON,
    BROWSER_TAB_ICON_TYPES,
    BROWSER_TAB_TITLE,
    SIGNAL_SETTINGS_CHANGED,
    async_get_settings,
)

if TYPE_CHECKING:
    from homeassistant.core import CALLBACK_TYPE, HomeAssistant

# The keys of the manifest Spook changes. `id` stays what it is: it is how a
# browser knows an installed app is still the same one.
_NAME: Final = "name"
_SHORT_NAME: Final = "short_name"
_ICONS: Final = "icons"


def _icons(icon: str) -> list[dict[str, str]]:
    """Return the icons of the manifest for one image.

    One image of any size. A browser scales it to what it needs, and a
    square one of 512 pixels or more, or an SVG, looks good everywhere.
    """
    return [
        {
            "src": icon,
            "sizes": "any",
            "type": BROWSER_TAB_ICON_TYPES[PurePosixPath(icon).suffix.lower()],
            "purpose": "any",
        }
    ]


async def async_setup_browser_tab(hass: HomeAssistant) -> CALLBACK_TYPE:
    """Put the title and icon somebody set in the manifest, and keep them there.

    Returns what puts Home Assistant's own back, for when Spook unloads.
    """
    settings = async_get_settings(hass)

    # What the manifest says before Spook changes it, to put back when the
    # setting is cleared, or Spook goes. The manifest lives as long as Home
    # Assistant runs, through any reload of Spook.
    original: dict[str, Any] = {
        key: deepcopy(MANIFEST_JSON[key]) for key in (_NAME, _SHORT_NAME, _ICONS)
    }

    @callback
    def _async_set(key: str, value: Any) -> None:
        """Change one key, only when it changes: every change writes it out."""
        if MANIFEST_JSON[key] != value:
            add_manifest_json_key(key, value)

    @callback
    def _async_follow() -> None:
        """Make the manifest say what is set, or what it said before."""
        title = settings.text(BROWSER_TAB_TITLE)
        icon = settings.text(BROWSER_TAB_ICON)

        _async_set(_NAME, title or original[_NAME])
        _async_set(_SHORT_NAME, title or original[_SHORT_NAME])
        _async_set(_ICONS, _icons(icon) if icon else deepcopy(original[_ICONS]))

    unsubscribe = async_dispatcher_connect(hass, SIGNAL_SETTINGS_CHANGED, _async_follow)
    _async_follow()

    @callback
    def _async_unload() -> None:
        """Stop following the settings, and put Home Assistant's own back."""
        unsubscribe()
        for key, value in original.items():
            _async_set(key, value)

    return _async_unload
