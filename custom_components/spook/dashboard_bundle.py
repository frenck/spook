"""Spook - Your homie. Load Spook's dashboard bundle on every page.

The bundle holds Spook's cards, card features, badges, strategies and icon
sets. Home Assistant loads it on every page, for every user, as an extra
module. It is there whenever Spook is: no switch.

A browser that is open already does not notice a bundle that came or went:
the frontend reads its extra modules once, when the page loads.

Without a build on disk there is nothing to load, so no page is told to.
"""

from __future__ import annotations

import hashlib
from typing import TYPE_CHECKING, Final

from homeassistant.components.frontend import add_extra_js_url, remove_extra_js_url
from homeassistant.core import callback
from homeassistant.loader import async_get_integration

from . import static_files
from .const import DOMAIN, LOGGER

if TYPE_CHECKING:
    from pathlib import Path

    from homeassistant.core import CALLBACK_TYPE, HomeAssistant

BUNDLE_URL: Final = f"{static_files.STATIC_URL}/dashboard/spook.js"

# What a checkout says its version is. Every build of it would share one URL,
# and a browser would keep the first one it got for a month.
UNRELEASED_VERSION: Final = "0.0.0"


def _bundle_file() -> Path:
    """Return where a build puts the bundle.

    Asked every time, not kept in a constant: the tests point Spook at a
    directory of their own.
    """
    return static_files.STATIC_PATH / "dashboard" / "spook.js"


def _bundle_url(version: str) -> str | None:
    """Return the URL to load the bundle from, or None without a bundle.

    The version is in it, so a browser fetches the bundle again once Spook
    is updated, and not before. A checkout has no version to tell builds
    apart, so there it is a hash of what was built.
    """
    bundle = _bundle_file()
    if not bundle.is_file():
        return None

    if version != UNRELEASED_VERSION:
        return f"{BUNDLE_URL}?v={version}"

    digest = hashlib.sha256(bundle.read_bytes()).hexdigest()
    return f"{BUNDLE_URL}?v={digest[:16]}"


async def async_has_dashboard_bundle(hass: HomeAssistant) -> bool:
    """Return whether there is a bundle for pages to load.

    Asked by who needs to know what a page can draw, like the repairs about
    icons: without the bundle, nothing on a page knows Spook's icon sets.
    """
    return await hass.async_add_executor_job(_bundle_file().is_file)


async def async_setup_dashboard_bundle(hass: HomeAssistant) -> CALLBACK_TYPE:
    """Have browsers load the dashboard bundle, if there is one built.

    Returns what takes it away again, for when Spook unloads.
    """
    version = str((await async_get_integration(hass, DOMAIN)).version)
    url = await hass.async_add_executor_job(_bundle_url, version)

    if url is None:
        LOGGER.debug(
            "No dashboard bundle is built in %s, so there is nothing to load",
            _bundle_file(),
        )
    else:
        add_extra_js_url(hass, url)

    @callback
    def _async_unload() -> None:
        """Stop loading the bundle, if it was."""
        if url is not None:
            remove_extra_js_url(hass, url)

    return _async_unload
