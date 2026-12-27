"""Distinguish generated dashboards from saved configurations and strategies."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components.lovelace.const import ConfigNotFound
from homeassistant.components.lovelace.dashboard import LovelaceStorage
from homeassistant.exceptions import HomeAssistantError

from .editor import DASHBOARDS
from .tools import dashboards

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

_MAX_DASHBOARDS = 500


async def async_sources(hass: HomeAssistant) -> dict[str, str]:
    """Classify named storage dashboards without loading YAML or returning content."""
    # Recovery mode reports ConfigNotFound even for saved dashboards.
    if hass.config.recovery_mode:
        return {}
    saved = dashboards(hass) or {}
    result: dict[str, str] = {}
    remaining = _MAX_DASHBOARDS
    for path in DASHBOARDS.paths(hass):
        dashboard = saved.get(path)
        if (
            not isinstance(dashboard, LovelaceStorage)
            or not dashboard.config
            or dashboard.url_path != path
        ):
            continue
        if not remaining:
            break
        remaining -= 1
        try:
            config = await dashboard.async_load(force=False)
        except ConfigNotFound:
            result[path] = "generated"
        except HomeAssistantError, OSError:
            continue
        else:
            if isinstance(config, dict):
                result[path] = "strategy" if "strategy" in config else "stored"

    # A later load can yield while another dashboard is replaced.
    current = dashboards(hass) or {}
    return {
        path: kind for path, kind in result.items() if current.get(path) is saved[path]
    }
