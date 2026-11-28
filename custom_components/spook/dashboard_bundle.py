"""Spook - Your homie. Load Spook's dashboard bundle, for who switched it on.

The bundle holds Spook's cards, card features and badges. Home Assistant
loads it on every page, for every user, as an extra module. That is a lot to
ask of somebody who never wanted any of it, so it is a preview feature, off
until somebody switches it on under Settings, System, Labs.

Switching it is followed while Home Assistant runs, both ways, no restart.
A browser that is open already does not notice: the frontend reads its extra
modules once, when the page loads. The confirmation in Labs says to reload.

Off means nothing reaches a browser. The files stay served, the panel loads
from the same place, but no page is told to load the bundle.
"""

from __future__ import annotations

import hashlib
from typing import TYPE_CHECKING, Final

from homeassistant.components.frontend import add_extra_js_url, remove_extra_js_url
from homeassistant.components.labs import (
    async_is_preview_feature_enabled,
    async_subscribe_preview_feature,
)
from homeassistant.core import callback
from homeassistant.loader import async_get_integration

from . import static_files
from .const import DOMAIN, LOGGER

if TYPE_CHECKING:
    from pathlib import Path

    from homeassistant.components.labs import EventLabsUpdatedData
    from homeassistant.core import CALLBACK_TYPE, HomeAssistant

# Forever once shipped: Labs remembers who switched it on by this key.
PREVIEW_FEATURE: Final = "dashboard_elements"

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


async def async_setup_dashboard_bundle(hass: HomeAssistant) -> CALLBACK_TYPE:
    """Have browsers load the dashboard bundle while it is switched on in Labs.

    Returns what takes it away again, for when Spook unloads.
    """
    version = str((await async_get_integration(hass, DOMAIN)).version)
    url = await hass.async_add_executor_job(_bundle_url, version)

    # Worked out once, here, so switching is nothing but adding and removing
    # a URL. Anything that waits in between can end up running after the
    # next switch, and leave the bundle loading for somebody who said off.
    registered = False

    @callback
    def _async_follow(*, enabled: bool) -> None:
        """Load the bundle on the next page, or stop loading it."""
        nonlocal registered

        if url is None:
            if enabled:
                LOGGER.debug(
                    "No dashboard bundle is built in %s, so there is nothing to load",
                    _bundle_file(),
                )
            return

        # Off from the start, or off twice in a row: nothing to take back.
        if enabled == registered:
            return

        if enabled:
            add_extra_js_url(hass, url)
        else:
            remove_extra_js_url(hass, url)

        registered = enabled

    async def _async_switched(event_data: EventLabsUpdatedData) -> None:
        """Follow the switch in Labs."""
        _async_follow(enabled=event_data["enabled"])

    unsubscribe = async_subscribe_preview_feature(
        hass, DOMAIN, PREVIEW_FEATURE, _async_switched
    )
    _async_follow(
        enabled=async_is_preview_feature_enabled(hass, DOMAIN, PREVIEW_FEATURE)
    )

    @callback
    def _async_unload() -> None:
        """Stop loading the bundle, and stop following Labs."""
        unsubscribe()
        _async_follow(enabled=False)

    return _async_unload
