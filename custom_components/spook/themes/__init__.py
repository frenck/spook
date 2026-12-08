"""Spook - Your homie. Spook's own themes, in the theme picker without YAML."""

from __future__ import annotations

import hashlib
from pathlib import Path
import re
from typing import TYPE_CHECKING, Any

from homeassistant.components.frontend import DEFAULT_THEME
from homeassistant.const import (
    ATTR_DOMAIN,
    ATTR_SERVICE,
    ATTR_SERVICE_DATA,
    EVENT_CALL_SERVICE,
    EVENT_THEMES_UPDATED,
)
from homeassistant.core import callback
from homeassistant.util.hass_dict import HassKey
from homeassistant.util.yaml import load_yaml_dict

from ..base.core_compat import (
    async_get_default_themes,
    async_get_themes,
    async_keep_stored_default_themes,
    async_load_stored_default_themes,
    async_set_default_themes,
)
from ..const import LOGGER
from ..frontend.static_files import THEME_PICTURES_PATH, THEME_PICTURES_URL

if TYPE_CHECKING:
    from collections.abc import Mapping

    from homeassistant.core import CALLBACK_TYPE, Event, HomeAssistant

# Each file here is written the way a file in somebody's own `themes` folder
# is: the theme's name at the top, its variables below. Core's own theme
# schema checks them in the tests.
THEMES_PATH = Path(__file__).parent

# The themes Spook brings, by name, while it brings them. The tool that
# lists themes tells them from somebody's own by this: a theme of theirs
# by the same name is not the same theme.
DATA_SPOOK_THEMES: HassKey[dict[str, dict[str, Any]]] = HassKey("spook_themes")

# A theme that is another one with a few colours changed, like a colour
# blind variant, names that one with `extends:` and lists only what it
# changes. Spook merges the two before Home Assistant sees them, so a fix
# to the base reaches every variant of it.
_EXTENDS = "extends"


# A picture a theme paints behind the dashboard, named in its YAML by the
# URL Spook serves the pictures on.
_PICTURE = re.compile(rf"(url\('{re.escape(THEME_PICTURES_URL)}/)([^'?]+)(')")


def load_themes() -> dict[str, dict[str, Any]]:
    """Load the themes Spook brings, by name. Does I/O."""
    themes: dict[str, dict[str, Any]] = {}
    for path in sorted(THEMES_PATH.glob("*.yaml")):
        themes.update(load_yaml_dict(str(path)))

    return {
        name: _with_picture_versions(_merge_with_base(themes, name)) for name in themes
    }


def _with_picture_versions(theme: dict[str, Any]) -> dict[str, Any]:
    """Return a theme with the version of each picture it names in the URL.

    Browsers keep a picture for a month. The version is a hash of what is
    in it, so a picture that changes in an update of Spook has a new URL,
    and browsers fetch it again. One that stays the same keeps its URL.
    """

    def _versioned(match: re.Match[str]) -> str:
        """Return a picture's URL, with its version."""
        content = (THEME_PICTURES_PATH / match[2]).read_bytes()
        version = hashlib.sha256(content).hexdigest()[:12]
        return f"{match[1]}{match[2]}?v={version}{match[3]}"

    def _versioned_settings(settings: dict[str, Any]) -> dict[str, Any]:
        """Return the settings of a theme, or of one of its modes, versioned."""
        return {
            key: _PICTURE.sub(_versioned, value) if isinstance(value, str) else value
            for key, value in settings.items()
        }

    versioned = _versioned_settings(theme)
    if modes := theme.get("modes"):
        versioned["modes"] = {
            mode: _versioned_settings(settings) for mode, settings in modes.items()
        }

    return versioned


def _merge_with_base(themes: Mapping[str, dict[str, Any]], name: str) -> dict[str, Any]:
    """Return a theme with the theme it extends under it, mode by mode."""
    theme = themes[name]
    if (base_name := theme.get(_EXTENDS)) is None:
        return theme

    base = _merge_with_base(themes, base_name)
    merged = {
        **base,
        **{
            key: value for key, value in theme.items() if key not in (_EXTENDS, "modes")
        },
    }

    base_modes = base.get("modes", {})
    own_modes = theme.get("modes", {})
    if modes := {
        mode: {**base_modes.get(mode, {}), **own_modes.get(mode, {})}
        for mode in sorted({*base_modes, *own_modes})
    }:
        merged["modes"] = modes

    return merged


@callback
def _is_set_theme(event_data: Mapping[str, Any]) -> bool:
    """Return if a call is somebody picking the default theme."""
    return (
        event_data.get(ATTR_DOMAIN) == "frontend"
        and event_data.get(ATTR_SERVICE) == "set_theme"
    )


def _picked_modes(data: Mapping[str, Any]) -> set[str]:
    """Return which defaults a `frontend.set_theme` call picks, light or dark.

    The way the frontend reads the call: `name` with a `mode` is the older
    form and picks that mode only, otherwise `name` is light and
    `name_dark` is dark.
    """
    if data.get("name") is not None and "mode" in data:
        return {data.get("mode", "light")}

    return {
        mode
        for mode, field in (("light", "name"), ("dark", "name_dark"))
        if data.get(field)
    }


async def async_setup_themes(hass: HomeAssistant) -> CALLBACK_TYPE:
    """Put Spook's themes in the theme picker, and keep them there.

    Returns the callback that takes them out again.
    """
    if async_get_themes(hass) is None:
        LOGGER.debug("No frontend to bring themes to, leaving them out")
        return lambda: None

    # A default picked while the files and the store are read is newer than
    # what the store has, and the store is no guide for it then. Even a pick
    # of the frontend's own look, which does not change what it holds right
    # now. A pick names one mode or both, and only those are newer.
    picked: set[str] = set()

    @callback
    def _async_note_pick(event: Event) -> None:
        """Note which defaults somebody picked."""
        picked.update(_picked_modes(event.data.get(ATTR_SERVICE_DATA, {})))

    stop_noting = hass.bus.async_listen(
        EVENT_CALL_SERVICE,
        _async_note_pick,
        event_filter=_is_set_theme,
    )
    try:
        themes = await hass.async_add_executor_job(load_themes)
        stored_light, stored_dark = await async_load_stored_default_themes(hass)
    finally:
        stop_noting()

    if "light" in picked:
        stored_light = None
    if "dark" in picked:
        stored_dark = None

    delivery = _ThemeDelivery(hass, themes)
    return delivery.async_start(stored_light, stored_dark)


# pylint: disable-next=too-few-public-methods
class _ThemeDelivery:
    """Spook's themes, put in the frontend's list and put back when it loses them.

    The list is rebuilt from YAML on every `frontend.reload_themes`, which
    the Marketplace calls after each theme it installs, updates or removes.
    So losing them is a normal thing, not a rare one. A default theme that
    was one of Spook's is reset to the frontend's own look on the way, and
    at startup too, because the list is filled from YAML before Spook is
    there. That goes back with them.
    """

    def __init__(self, hass: HomeAssistant, themes: dict[str, dict[str, Any]]) -> None:
        """Initialize the delivery."""
        self._hass = hass
        self._themes = themes

        # The defaults that were one of Spook's themes the last time they
        # were all there. What the frontend holds when they are not is no
        # guide: it has reset them by then.
        self._default_light: str | None = None
        self._default_dark: str | None = None

    @callback
    def async_start(
        self, stored_light: str | None, stored_dark: str | None
    ) -> CALLBACK_TYPE:
        """Deliver the themes, then keep an eye on them.

        Takes the defaults the frontend stored, which at startup still name
        a theme of Spook's that the frontend just dropped.
        """
        self._async_remember_defaults(stored_light, stored_dark)
        self._hass.data[DATA_SPOOK_THEMES] = self._themes
        stop_listening = self._hass.bus.async_listen(
            EVENT_THEMES_UPDATED, self._async_themes_updated
        )
        self._async_deliver()

        @callback
        def _async_stop() -> None:
            """Stop putting the themes back, and take them out."""
            stop_listening()
            self._hass.data.pop(DATA_SPOOK_THEMES, None)
            self._async_take_back()

        return _async_stop

    @callback
    def _async_remember_defaults(self, light: str | None, dark: str | None) -> None:
        """Remember which of the defaults are Spook's themes."""
        self._default_light = light if light in self._themes else None
        self._default_dark = dark if dark in self._themes else None

    @callback
    def _async_themes_updated(self, _: Event) -> None:
        """Put the themes back if they are gone, or note the defaults if not.

        Spook's own delivery fires this event too, and finds them all there
        the second time round. That is what keeps this from going in circles.
        """
        if (themes := async_get_themes(self._hass)) is None:
            return

        if all(name in themes for name in self._themes):
            self._async_remember_defaults(*async_get_default_themes(self._hass))
            return

        LOGGER.debug("The frontend lost Spook's themes, putting them back")
        self._async_deliver()

    @callback
    def _async_deliver(self) -> None:
        """Put the themes in the list, with any default that was one of them."""
        if (themes := async_get_themes(self._hass)) is None:
            return

        # A theme of somebody's own by the same name wins. It is theirs, in
        # their configuration, and taking it over would be a surprise.
        for name, theme in self._themes.items():
            themes.setdefault(name, theme)

        # Only a default the frontend reset gets put back. One that names
        # some other theme was picked since, and stays.
        light, dark = async_get_default_themes(self._hass)
        if light == DEFAULT_THEME and self._default_light:
            light = self._default_light
        if dark is None and self._default_dark:
            dark = self._default_dark
        async_set_default_themes(self._hass, light, dark)

        self._hass.bus.async_fire(EVENT_THEMES_UPDATED)

    @callback
    def _async_take_back(self) -> None:
        """Take the themes out of the list, on Spook's way out.

        A default that names one of them goes back to the frontend's own
        look, in memory: the frontend reads the default theme from the list
        when it is set again, and fails on one that is not there. The
        stored default stays, so Spook loaded again picks it up.
        """
        if (themes := async_get_themes(self._hass)) is None:
            return

        taken = {
            name for name, theme in self._themes.items() if themes.get(name) is theme
        }
        if not taken:
            return

        for name in taken:
            del themes[name]

        light, dark = async_get_default_themes(self._hass)
        if light in taken or dark in taken:
            async_keep_stored_default_themes(self._hass, light, dark)
        async_set_default_themes(
            self._hass,
            DEFAULT_THEME if light in taken else light,
            None if dark in taken else dark,
        )

        self._hass.bus.async_fire(EVENT_THEMES_UPDATED)
