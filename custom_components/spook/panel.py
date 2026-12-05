"""Spook - Your homie. Spook's own panel, at `/spook`, and X-ray, at `/xray`.

Built from `frontend/panel/` in the repository. Home Assistant loads it in an
iframe when somebody opens it, so it costs nothing on any other page. The
gear on Spook's integration card opens it. Administrators only, and no entry
in the sidebar.

It is there whenever Spook is: no switch. Without a build on disk there is
nothing to show, so nothing is registered either.

X-ray is a page of that same panel, and has a second door: an item of its
own in the sidebar, for administrators, while Spook's setting for it is on.
The same build behind it, told to show X-ray alone. The setting is followed
while Home Assistant runs, both ways, no restart.
"""

from __future__ import annotations

import hashlib
from typing import TYPE_CHECKING, Final

from homeassistant.components import frontend, panel_custom
from homeassistant.core import callback
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.loader import async_get_loaded_integration

from . import static_files
from .const import DOMAIN, LOGGER
from .settings import SIGNAL_SETTINGS_CHANGED, XRAY_IN_SIDEBAR, async_get_settings

if TYPE_CHECKING:
    from homeassistant.core import CALLBACK_TYPE, HomeAssistant

# Where the panel lives. No dashboard can take it: their addresses need a
# hyphen.
PANEL_URL_PATH: Final = "spook"

# Where X-ray lives as an item of its own in the sidebar. Forever once
# shipped: people bookmark it, and hide or move it by it in their sidebar.
XRAY_URL_PATH: Final = "xray"

# What the sidebar shows for it. A name, the same in every language.
XRAY_TITLE: Final = "X-ray"
XRAY_ICON: Final = "spook:xray"

# The custom element the panel's entry defines, for Home Assistant to create
# inside the iframe.
PANEL_ELEMENT: Final = "spook-panel"

# The entry and its stylesheet, as the build names them. The entry loads the
# stylesheet next to itself, with the same query string.
PANEL_DIRECTORY: Final = "panel"
PANEL_FILES: Final = ("spook-panel.js", "spook-panel.css")

# The version a checkout carries. It says nothing about what was built.
UNRELEASED_VERSION: Final = "0.0.0"


def _content_hash() -> str | None:
    """Return a short hash of the built entry and stylesheet.

    None when the entry is not there: no build, nothing to show. Reads
    files, so it runs in the executor.
    """
    directory = static_files.STATIC_PATH / PANEL_DIRECTORY
    if not (directory / PANEL_FILES[0]).is_file():
        return None

    digest = hashlib.sha256()
    for name in PANEL_FILES:
        if (path := directory / name).is_file():
            digest.update(path.read_bytes())
    return digest.hexdigest()[:16]


async def _async_cache_key(hass: HomeAssistant) -> str | None:
    """Return what goes in the query string of the panel's entry.

    The files are served with a month of cache headers, so the URL has to
    change whenever what is behind it does. A release does that with its
    version. A checkout is always `0.0.0`, so it uses a hash of what was
    built instead. None when nothing was built.
    """
    content_hash = await hass.async_add_executor_job(_content_hash)
    if content_hash is None:
        return None

    version = str(async_get_loaded_integration(hass, DOMAIN).version)
    if version == UNRELEASED_VERSION:
        return content_hash
    return version


async def async_setup_panel(hass: HomeAssistant) -> CALLBACK_TYPE:
    """Show Spook's panel, and X-ray in the sidebar, if there is a build.

    Returns what takes both away again, for when Spook unloads.
    """
    if (cache_key := await _async_cache_key(hass)) is None:
        LOGGER.debug("Spook's panel was not built, so there is nothing to show")

        @callback
        def _async_nothing_to_remove() -> None:
            """Take nothing away: nothing was shown."""

        return _async_nothing_to_remove

    module_url = (
        f"{static_files.STATIC_URL}/{PANEL_DIRECTORY}/{PANEL_FILES[0]}?v={cache_key}"
    )
    await panel_custom.async_register_panel(
        hass,
        frontend_url_path=PANEL_URL_PATH,
        webcomponent_name=PANEL_ELEMENT,
        module_url=module_url,
        embed_iframe=True,
        require_admin=True,
        config_panel_domain=DOMAIN,
    )

    xray = _XraySidebarItem(hass, module_url)
    await xray.async_follow_setting()
    stop_following = async_dispatcher_connect(
        hass, SIGNAL_SETTINGS_CHANGED, xray.async_follow_setting
    )
    removed = False

    @callback
    def _async_remove() -> None:
        """Take both away. Asked twice, the second is a no-op."""
        nonlocal removed

        if removed:
            return

        removed = True
        stop_following()
        xray.async_stop()
        frontend.async_remove_panel(hass, PANEL_URL_PATH)

    return _async_remove


class _XraySidebarItem:
    """X-ray's own item in the sidebar, there while its setting is on."""

    def __init__(self, hass: HomeAssistant, module_url: str) -> None:
        """Start without the item."""
        self._hass = hass
        self._module_url = module_url
        self._registered = False
        self._stopped = False

    async def async_follow_setting(self) -> None:
        """Put the item in the sidebar, or take it out, as the setting says.

        Each change of a setting runs this as a task of its own. One that
        starts after Spook unloaded does nothing.
        """
        if self._stopped:
            return

        if not async_get_settings(self._hass).switch(XRAY_IN_SIDEBAR):
            self._async_remove()
            return

        if self._registered:
            return

        # Marked before the wait, so a second task never registers it twice.
        # Home Assistant refuses a second panel at the same address.
        self._registered = True
        await panel_custom.async_register_panel(
            self._hass,
            frontend_url_path=XRAY_URL_PATH,
            webcomponent_name=PANEL_ELEMENT,
            sidebar_title=XRAY_TITLE,
            sidebar_icon=XRAY_ICON,
            module_url=self._module_url,
            embed_iframe=True,
            require_admin=True,
            # What the panel shows behind this door: X-ray alone.
            config={"page": "xray"},
        )

    @callback
    def _async_remove(self) -> None:
        """Take the item out of the sidebar, if it is there."""
        if not self._registered:
            return

        frontend.async_remove_panel(self._hass, XRAY_URL_PATH)
        self._registered = False

    @callback
    def async_stop(self) -> None:
        """Take the item away for good, for Spook unloading."""
        self._stopped = True
        self._async_remove()
