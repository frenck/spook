"""Icon names for the editor and their drawings on demand."""

from __future__ import annotations

from contextlib import suppress
from functools import lru_cache, partial
import json
import re
from typing import TYPE_CHECKING, Any, Final

from homeassistant.const import ATTR_ICON

from ..frontend import static_files
from ..frontend.dashboard_bundle import async_has_dashboard_bundle
from .checking import FRONTEND_OWN_ICONS
from .composing import read_mdi_paths
from .editor_bridge import ICON_NAME, async_browser_icons, is_custom_icon
from .local_icons import async_get_local_icons
from .search import read_icon_sets

if TYPE_CHECKING:
    from pathlib import Path

    from homeassistant.core import HomeAssistant

ICON_ID: Final = re.compile(rf"^{ICON_NAME.pattern}\Z")


@lru_cache(maxsize=1)
def installed_catalog(language: str, *, bundle: bool) -> dict[str, list[str]]:
    """Only the installed frontend and Spook's packaged files survive a request."""
    icons = read_icon_sets(language, with_spook=bundle)
    result = {
        icon.icon: list(dict.fromkeys((*icon.keywords, *icon.english)))
        for icon in icons.icons
    }
    for name in FRONTEND_OWN_ICONS:
        result.setdefault(f"mdi:{name}", [])
    return result


async def async_catalog(hass: HomeAssistant, user_id: str) -> dict[str, Any]:
    """Combine the installed sets with the current local folder and browser."""
    bundle = await async_has_dashboard_bundle(hass)
    base = await hass.async_add_executor_job(
        partial(installed_catalog, hass.config.language, bundle=bundle)
    )
    result = base.copy()
    if bundle:
        with suppress(OSError):
            local = await async_get_local_icons(hass)
            result.update(
                (f"my:{name}", list(icon.keywords))
                for name, icon in local.icons.items()
            )
    # Older sets can draw a name but cannot list one. Offer known uses too.
    for state in hass.states.async_all():
        icon = state.attributes.get(ATTR_ICON)
        if isinstance(icon, str) and is_custom_icon(icon):
            result.setdefault(icon, [])
    result.update(await async_browser_icons(hass, user_id, None))
    return result


@lru_cache(maxsize=1)
def _spook_paths(path: Path) -> dict[str, Any]:
    """Read the drawings generated with the dashboard bundle."""
    data = json.loads(path.read_text("utf-8"))
    return data if isinstance(data, dict) else {}


def _drawings(names: list[str], *, bundle: bool) -> dict[str, Any]:
    """Read the requested drawings from the installed files in the executor."""
    result: dict[str, Any] = {}
    if mdi := [name.removeprefix("mdi:") for name in names if name.startswith("mdi:")]:
        result.update(
            (f"mdi:{name}", {"path": path})
            for name, path in read_mdi_paths(mdi).items()
        )
    if bundle and any(name.startswith("spook:") for name in names):
        with suppress(OSError, ValueError):
            paths = _spook_paths(
                static_files.STATIC_PATH / "dashboard" / "spook-icons.json"
            )
            for name in names:
                if name.startswith("spook:") and (
                    drawing := paths.get(name.removeprefix("spook:"))
                ):
                    result[name] = (
                        {"path": drawing} if isinstance(drawing, str) else drawing
                    )
    return result


async def async_drawings(
    hass: HomeAssistant, user_id: str, names: list[str]
) -> dict[str, Any]:
    """Only ask a browser for icons from sets that it alone knows."""
    bundle = any(
        name.startswith(("spook:", "my:")) for name in names
    ) and await async_has_dashboard_bundle(hass)
    result = await hass.async_add_executor_job(partial(_drawings, names, bundle=bundle))
    if bundle and any(name.startswith("my:") for name in names):
        with suppress(OSError):
            local = await async_get_local_icons(hass)
            for name in names:
                if name.startswith("my:") and (
                    own := local.resolve(name.removeprefix("my:"))
                ):
                    icon = local.icons[own]
                    result[name] = {"path": icon.path, "viewBox": icon.view_box}
                    if icon.secondary_path:
                        result[name]["secondaryPath"] = icon.secondary_path
    if custom := [name for name in names if is_custom_icon(name)]:
        result.update(await async_browser_icons(hass, user_id, custom))
    return result
