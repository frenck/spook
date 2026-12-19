"""View destinations in saved, editable dashboards."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any
from unicodedata import category

from homeassistant.components.lovelace.dashboard import LovelaceStorage
from homeassistant.exceptions import HomeAssistantError

from .editor import DASHBOARDS
from .tools import async_load, dashboards

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

_MAX_ROUTES = 500
_MAX_PATH = 200
_MAX_TITLE = 120


def _index_collision(slug: str, index: int, count: int) -> bool:
    """Match the editor's Number(slug) check for paths that also select an index."""
    if not slug.isascii() or "_" in slug:
        return False
    try:
        if slug.lower().startswith(("0x", "0b", "0o")):
            number = int(slug, 0)
            return 0 <= number < count and number != index
        value = float(slug)
    except ValueError:
        return False
    return value.is_integer() and 0 <= value < count and value != index


def _title(value: object, fallback: str) -> str:
    """Keep only a short, single-line view label."""
    if not isinstance(value, str):
        return fallback[:_MAX_TITLE]
    label = "".join(
        char for char in value if category(char) not in {"Cc", "Cf", "Cs", "Zl", "Zp"}
    )
    return (label.strip() or fallback)[:_MAX_TITLE]


def _views(dashboard: str, config: dict[str, Any]) -> dict[str, str | None]:
    """Reserve ambiguous paths even when one of the views is generated."""
    views = config.get("views")
    if "strategy" in config or not isinstance(views, list):
        return {}
    routes: dict[str, str | None] = {}
    for index, view in enumerate(views):
        if not isinstance(view, dict):
            continue
        name = view.get("path")
        if name is not None and not isinstance(name, str):
            continue
        slug = name or str(index)
        path = f"/{dashboard}/{slug}"
        if (
            len(path) > _MAX_PATH
            or slug == "hass-unused-entities"
            or any(c not in "_-" and category(c)[0] not in "LMN" for c in slug)
        ):
            continue
        kind = view.get("type")
        if (
            path in routes
            or "strategy" in view
            or (isinstance(kind, str) and kind.startswith("custom:"))
            or _index_collision(slug, index, len(views))
        ):
            routes[path] = None
        else:
            routes[path] = _title(view.get("title"), name or f"View {index + 1}")
    return routes


async def async_routes(hass: HomeAssistant) -> list[dict[str, str]]:
    """Return only view paths and labels, never card data or expanded YAML."""
    saved = dashboards(hass) or {}
    result: list[tuple[str, dict[str, str]]] = []
    for path in DASHBOARDS.paths(hass):
        dashboard = saved.get(path)
        # Loading YAML here could disclose expanded secrets.
        if not isinstance(dashboard, LovelaceStorage) or not dashboard.config:
            continue
        try:
            config = await async_load(dashboard)
        except HomeAssistantError, OSError:
            continue
        if config is None:
            continue
        for route, title in _views(path, config).items():
            if title is None:
                continue
            result.append((path, {"path": route, "title": title}))
            if len(result) >= _MAX_ROUTES:
                break
        if len(result) >= _MAX_ROUTES:
            break

    # A path may have been reused during any of the loads.
    current = dashboards(hass) or {}
    return [item for path, item in result if current.get(path) is saved[path]]
