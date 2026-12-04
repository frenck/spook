"""Spook - Your homie. Which dashboards use what a resource loads.

A resource is a file. What is in it, the browser finds out. So which
custom cards a file holds is a guess, from its name: `button-card.js` for
`custom:button-card`. The tools say it is one.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final

from homeassistant.components.lovelace import DOMAIN as LOVELACE_DOMAIN

from .dashboard_extraction import views_and_strategy
from .dashboard_resources import is_yaml_managed
from .dashboard_tools import dashboards, fingerprint
from .ectoplasms.lovelace.dashboards import async_dashboard_configs
from .llm_tools import error
from .usage_finding import decluttering_cards_drawn_in

if TYPE_CHECKING:
    from homeassistant.components.lovelace.resources import (
        ResourceStorageCollection,
    )
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import ToolResult

    from .ectoplasms.lovelace.dashboards import Dashboard

CUSTOM_PREFIX: Final = "custom:"

# What a file of a custom card ends in, besides its name.
_FILE_ENDINGS: Final = (".js", ".mjs", ".css")


def _collect_custom_types(node: Any, found: set[str]) -> None:
    """Collect the custom cards, rows, badges and strategies a node uses."""
    if isinstance(node, list):
        for item in node:
            _collect_custom_types(item, found)
        return
    if not isinstance(node, dict):
        return

    if isinstance(kind := node.get("type"), str) and kind.startswith(CUSTOM_PREFIX):
        found.add(kind.removeprefix(CUSTOM_PREFIX))
    for value in node.values():
        _collect_custom_types(value, found)


def file_name_of(url: str) -> str:
    """Return the name of the file a resource loads, without its ending."""
    # The query string and the fragment are not part of the file's name.
    path = url.partition("#")[0].partition("?")[0]
    name = path.rstrip("/").rpartition("/")[2].lower()
    for ending in _FILE_ENDINGS:
        name = name.removesuffix(ending)
    return name


def named_alike(file_name: str, custom_type: str) -> bool:
    """Return whether a file and a custom type carry the same name.

    Like `button-card.js` for `custom:button-card`, `mushroom.js` for
    `custom:mushroom-light-card`, or `mini-graph-card-bundle.js` for
    `custom:mini-graph-card`.
    """
    return (
        file_name == custom_type
        or custom_type.startswith(f"{file_name}-")
        or file_name.startswith(f"{custom_type}-")
    )


async def async_custom_types_in_use(
    hass: HomeAssistant,
    *,
    unreadable: set[str] | None = None,
    read: dict[str, tuple[Dashboard, str]] | None = None,
) -> dict[str, set[str]]:
    """Return every custom type the dashboards use, and the dashboards using it.

    Read from what the dashboards show, like the repairs read them: the
    views and the strategy, and what the decluttering cards on them draw,
    filled in. Not a template kept at the root that no card uses. Given
    `unreadable`, the URL path of a dashboard that would not load goes in
    it: that one could use any card, nobody knows. Given `read`, every
    dashboard goes in it with a `fingerprint` of what it held, for
    `async_as_read` to tell whether that is still so.
    """
    in_use: dict[str, set[str]] = {}
    async for dashboard, url_path, config in async_dashboard_configs(
        dashboards(hass) or {}, unreadable=unreadable
    ):
        if read is not None:
            read[url_path] = (dashboard, fingerprint(config))

        found: set[str] = set()
        shown = views_and_strategy(config)
        _collect_custom_types(shown, found)
        _collect_custom_types(decluttering_cards_drawn_in(shown, config), found)
        for custom_type in found:
            in_use.setdefault(custom_type, set()).add(url_path)
    return in_use


async def async_stored_resources(
    hass: HomeAssistant,
) -> ResourceStorageCollection | ToolResult:
    """Return the resources Home Assistant stores, the ones Spook may change.

    Or why not: resources set in YAML only the YAML changes.
    """
    if (lovelace := hass.data.get(LOVELACE_DOMAIN)) is None or (
        resources := getattr(lovelace, "resources", None)
    ) is None:
        return error(
            "The dashboard resources of Home Assistant are not loaded. Nothing changed."
        )

    if is_yaml_managed(resources):
        return error(
            "The dashboard resources of this house are set in YAML, under "
            "lovelace: in configuration.yaml. Only the YAML changes them, "
            "and Spook leaves hand-written YAML alone. Nothing changed."
        )

    # Stored resources load the first time somebody asks for them,
    # normally the dashboard. Read straight, they could be none yet.
    await resources.async_get_info()
    return resources  # type: ignore[no-any-return]
