"""Spook - Your homie. Spook's own panel, at `/spook`.

Built from `frontend/panel/` in the repository. Home Assistant loads it in an
iframe when somebody opens it, so it costs nothing on any other page. The
gear on Spook's integration card opens it. Administrators only, and no entry
in the sidebar.

It is there whenever Spook is: no switch. Without a build on disk there is
nothing to show, so nothing is registered either.
"""

from __future__ import annotations

import hashlib
from typing import TYPE_CHECKING, Final

from homeassistant.components import frontend, panel_custom
from homeassistant.core import callback
from homeassistant.loader import async_get_loaded_integration

from . import static_files
from .const import DOMAIN, LOGGER

if TYPE_CHECKING:
    from homeassistant.core import CALLBACK_TYPE, HomeAssistant

# Where the panel lives. No dashboard can take it: their addresses need a
# hyphen.
PANEL_URL_PATH: Final = "spook"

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
    """Show Spook's panel, if there is a build of it to show.

    Returns what takes the panel away again, for when Spook unloads.
    """
    registered = False

    if (cache_key := await _async_cache_key(hass)) is None:
        LOGGER.debug("Spook's panel was not built, so there is nothing to show")
    else:
        module_url = (
            f"{static_files.STATIC_URL}/{PANEL_DIRECTORY}/{PANEL_FILES[0]}"
            f"?v={cache_key}"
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
        registered = True

    @callback
    def _async_remove() -> None:
        """Take the panel away, if it is there. Asked twice, the second is a no-op."""
        nonlocal registered

        if not registered:
            return

        frontend.async_remove_panel(hass, PANEL_URL_PATH)
        registered = False

    return _async_remove
