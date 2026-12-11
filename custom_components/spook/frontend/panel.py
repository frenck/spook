"""Spook - Your homie. Spook's own panel, at `/spook`, and X-ray, at `/xray`.

Built from `frontend/panel/` in the repository. Home Assistant loads it in an
iframe when somebody opens it, so it costs nothing on any other page. The
gear on Spook's integration card opens it, and so does its item in the
sidebar, while Spook's setting for that is on. Administrators only.

It is there whenever Spook is: the setting only moves it in and out of the
sidebar, the gear always works. Without a build on disk there is nothing to
show, so nothing is registered either.

X-ray is a page of that same panel, and has a door of its own: an item in
the sidebar, for administrators, while Spook's setting for it is on. The
same build behind it, told to show X-ray alone. With the setting off, its
address stays: out of the sidebar, with the same name, and told to send an
old link or bookmark on to X-ray in Spook's panel, where nothing is lost.
A stored "show it in the sidebar" for it is dropped then: Home Assistant
keeps one, asked for with Spook's Sidebar page, action or tools, and lays
it over the registration, which would put X-ray back in the sidebar.

Both settings are followed while Home Assistant runs, both ways, no
restart.
"""

from __future__ import annotations

import hashlib
from typing import TYPE_CHECKING, Any, Final

from homeassistant.components import frontend, panel_custom
from homeassistant.core import callback
from homeassistant.helpers.dispatcher import async_dispatcher_connect

from ..base.core_compat import async_get_panel_changes, async_set_panel_changes
from ..base.settings import (
    PANEL_IN_SIDEBAR,
    SIGNAL_SETTINGS_CHANGED,
    XRAY_IN_SIDEBAR,
    async_get_settings,
)
from ..const import DOMAIN, LOGGER
from . import static_files

if TYPE_CHECKING:
    from homeassistant.core import CALLBACK_TYPE, HomeAssistant

# Where the panel lives. No dashboard can take it: their addresses need a
# hyphen.
PANEL_URL_PATH: Final = "spook"

# What the sidebar shows for the panel. A name, the same in every language,
# and the ghost of Spook's logo.
PANEL_TITLE: Final = "Spook"
PANEL_ICON: Final = "spook:ghost"

# Where X-ray lives as an item of its own in the sidebar. Forever once
# shipped: people bookmark it, and hide or move it by it in their sidebar.
XRAY_URL_PATH: Final = "xray"

# What the sidebar shows for it. A name, the same in every language.
XRAY_TITLE: Final = "X-ray"
XRAY_ICON: Final = "spook:xray"

# Where X-ray's address sends a link on to while it has no item: Spook's
# panel, where X-ray is a tab at the same path under it.
XRAY_FORWARD: Final = f"/{PANEL_URL_PATH}"

# The custom element the panel's entry defines, for Home Assistant to create
# inside the iframe.
PANEL_ELEMENT: Final = "spook-panel"

# The entry and its stylesheet, as the build names them. The entry loads the
# stylesheet next to itself, with the same query string.
PANEL_DIRECTORY: Final = "panel"
PANEL_FILES: Final = ("spook-panel.js", "spook-panel.css")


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
    change whenever what is behind it does: a hash of what was built. Not
    the version, which a checkout and a copy of main stamped with one keep
    through every build. None when nothing was built.
    """
    return await hass.async_add_executor_job(_content_hash)


async def async_setup_panel(hass: HomeAssistant) -> CALLBACK_TYPE:
    """Show Spook's panel, and it and X-ray in the sidebar, if there is a build.

    Returns what takes them away again, for when Spook unloads.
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
    shared = {
        "webcomponent_name": PANEL_ELEMENT,
        "module_url": module_url,
        "embed_iframe": True,
        "require_admin": True,
    }
    spook_panel = _PanelFollowingSetting(
        hass,
        PANEL_URL_PATH,
        PANEL_IN_SIDEBAR,
        when_on={
            **shared,
            "config_panel_domain": DOMAIN,
            "sidebar_title": PANEL_TITLE,
            "sidebar_icon": PANEL_ICON,
        },
        # Out of the sidebar, still behind the gear on Spook's card. With its
        # name and icon all the same: lists of sidebar items, like the one
        # on the panel's own Sidebar page, show it as Spook, not as `spook`.
        when_off={
            **shared,
            "config_panel_domain": DOMAIN,
            "sidebar_title": PANEL_TITLE,
            "sidebar_icon": PANEL_ICON,
            "show_in_sidebar": False,
        },
    )
    # X-ray's name and icon, the same with its item on and off.
    xray_named = {"sidebar_title": XRAY_TITLE, "sidebar_icon": XRAY_ICON}
    xray_item = _XrayFollowingSetting(
        hass,
        XRAY_URL_PATH,
        XRAY_IN_SIDEBAR,
        when_on={
            **shared,
            **xray_named,
            # What the panel shows behind this door: X-ray alone.
            "config": {"page": "xray"},
        },
        # No item, but the address answers: an old link or bookmark is sent
        # on to Spook's panel. Out of the sidebar, with its name and icon all
        # the same: Home Assistant's quick bar lists every page, and shows
        # it as X-ray, not as `xray`.
        when_off={
            **shared,
            **xray_named,
            "config": {"page": "xray", "forward": XRAY_FORWARD},
            "show_in_sidebar": False,
        },
    )
    followers = (spook_panel, xray_item)

    for follower in followers:
        await follower.async_follow_setting()
    stop_following = [
        async_dispatcher_connect(
            hass, SIGNAL_SETTINGS_CHANGED, follower.async_follow_setting
        )
        for follower in followers
    ]
    removed = False

    @callback
    def _async_remove() -> None:
        """Take them all away. Asked twice, the second is a no-op."""
        nonlocal removed

        if removed:
            return

        removed = True
        for stop in stop_following:
            stop()
        for follower in followers:
            follower.async_stop()

    return _async_remove


async def _async_register_panel(
    hass: HomeAssistant,
    url_path: str,
    *,
    show_in_sidebar: bool = True,
    **options: Any,
) -> None:
    """Register a panel of Spook's build, in the sidebar or kept out of it.

    A title puts a panel in the sidebar, and so does a name somebody gave it
    with Home Assistant's own sidebar editing, which comes back over the
    registration. Saying it is not shown is what keeps it out, while its
    name stays: for lists of sidebar items, and for when it is shown again.
    `panel_custom` cannot say that, so the panel it registered is registered
    once more, the same but for that.
    """
    await panel_custom.async_register_panel(hass, frontend_url_path=url_path, **options)
    if show_in_sidebar:
        return

    registered = hass.data[frontend.DATA_PANELS][url_path]
    frontend.async_register_built_in_panel(
        hass,
        registered.component_name,
        registered.sidebar_title,
        registered.sidebar_icon,
        frontend_url_path=url_path,
        config=registered.config,
        require_admin=registered.require_admin,
        config_panel_domain=registered.config_panel_domain,
        show_in_sidebar=False,
        update=True,
    )


class _PanelFollowingSetting:
    """A panel registered the way one of Spook's switches says.

    On, it is registered with one set of options. Off, with another, or not
    at all when there is none.
    """

    def __init__(
        self,
        hass: HomeAssistant,
        url_path: str,
        setting: str,
        *,
        when_on: dict[str, Any],
        when_off: dict[str, Any] | None,
    ) -> None:
        """Start without the panel."""
        self._hass = hass
        self._url_path = url_path
        self._setting = setting
        self._when_on = when_on
        self._when_off = when_off
        self._registered: dict[str, Any] | None = None
        self._stopped = False

    async def async_follow_setting(self) -> None:
        """Register the panel, change it or take it away, as the setting says.

        Each change of a setting runs this as a task of its own, also for a
        setting that is not this one: then there is nothing to do. One that
        starts after Spook unloaded does nothing.
        """
        if self._stopped:
            return

        if async_get_settings(self._hass).switch(self._setting):
            wanted = self._when_on
        else:
            wanted = self._when_off

        if wanted is self._registered:
            return

        # Home Assistant has no way to change a registered panel from here,
        # and refuses a second one at the same address: out it goes first.
        self._async_remove()
        if wanted is None:
            return

        self._async_before_registering(wanted)

        # Marked before the wait, so a second task never registers it twice.
        self._registered = wanted
        await _async_register_panel(self._hass, self._url_path, **wanted)

    @callback
    def _async_before_registering(self, wanted: dict[str, Any]) -> None:
        """Do what has to be done before the panel is registered: nothing."""

    @callback
    def _async_remove(self) -> None:
        """Take the panel away, if it is there."""
        if self._registered is None:
            return

        frontend.async_remove_panel(self._hass, self._url_path)
        self._registered = None

    @callback
    def async_stop(self) -> None:
        """Take the panel away for good, for Spook unloading."""
        self._stopped = True
        self._async_remove()


class _XrayFollowingSetting(_PanelFollowingSetting):
    """X-ray's door, which drops a stored "show it" when its item goes."""

    @callback
    def _async_before_registering(self, wanted: dict[str, Any]) -> None:
        """Drop a stored "show it in the sidebar" for the address, if any.

        Home Assistant stores it, and lays it over the registration: with
        its item off, X-ray would be right back in the sidebar. Spook's
        Sidebar page, action and tools are what ask for it: hiding X-ray
        there and showing it again, while it has its item. Home Assistant's
        own screens never store one for X-ray. Shown is what the item has
        anyway, so nothing is lost for when it comes back. A stored name,
        icon or hide stays: those are somebody's choice, and none of them
        puts X-ray in the sidebar.
        """
        if wanted is not self._when_off:
            return

        if async_get_panel_changes(self._hass, self._url_path).get("show_in_sidebar"):
            async_set_panel_changes(
                self._hass, self._url_path, {"show_in_sidebar": None}
            )
