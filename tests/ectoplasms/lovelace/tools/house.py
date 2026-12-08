# pylint: disable=duplicate-code  # Mirrors the house of test_dashboard_tools by design.
"""A house with dashboards, for the tests of the tools that change them.

Three stored dashboards: a kitchen with a masonry view and a sections view,
a map drawn by a strategy, and a hallway that links to both. One from
YAML, and a few resources for custom cards.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.setup import async_setup_component

from custom_components.spook.llm_tools import base as llm_tools
from custom_components.spook.const import DOMAIN

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

KITCHEN = "dashboard-kitchen"
MAP = "dashboard-map"
HALLWAY = "dashboard-hallway"

LIGHT = {"type": "tile", "entity": "light.kitchen"}
CLOCK = {"type": "custom:clock-card"}
STACK = {"type": "vertical-stack", "cards": [{"type": "tile", "entity": "light.hall"}]}
HEADING = {"type": "heading", "heading": "Cooking"}
SECTION = {"type": "grid", "cards": [HEADING, LIGHT]}
EMPTY_SECTION = {"type": "grid", "cards": []}

HOME = {
    "path": "home",
    "title": "Home",
    "cards": [LIGHT, CLOCK, STACK],
}
COOKING = {
    "path": "cooking",
    "title": "Cooking",
    "type": "sections",
    "sections": [SECTION, EMPTY_SECTION],
}
PANTRY = {"title": "Pantry", "cards": []}


def kitchen() -> dict[str, Any]:
    """Return the kitchen dashboard: a masonry view, a sections view, one more."""
    return {"title": "Kitchen", "views": [HOME, COOKING, PANTRY]}


def hallway() -> dict[str, Any]:
    """Return the hallway dashboard, with buttons to the kitchen and the map."""
    return {
        "views": [
            {
                "path": "hall",
                "cards": [
                    {
                        "type": "button",
                        "tap_action": {
                            "action": "navigate",
                            "navigation_path": f"/{KITCHEN}/cooking",
                        },
                    },
                    {
                        "type": "button",
                        "tap_action": {
                            "action": "navigate",
                            "navigation_path": f"/{MAP}",
                        },
                    },
                    {
                        "type": "button",
                        "tap_action": {
                            "action": "navigate",
                            "navigation_path": f"/{KITCHEN}-not",
                        },
                    },
                ],
            }
        ]
    }


def stored(key: str, data: dict[str, Any]) -> dict[str, Any]:
    """Return a file in `.storage`, the way Home Assistant writes one."""
    return {"version": 1, "minor_version": 1, "key": key, "data": data}


def dashboard_entry(name: str, title: str) -> dict[str, Any]:
    """Return a stored dashboard, the way the dashboards page makes one."""
    return {
        "id": name,
        "url_path": f"dashboard-{name}",
        "title": title,
        "mode": "storage",
        "show_in_sidebar": True,
        "require_admin": False,
    }


async def async_set_up_house(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    lovelace_config: dict[str, Any] | None = None,
) -> None:
    """Set up Lovelace with its dashboards and resources, and Spook's tools."""
    assert await async_setup_component(hass, "homeassistant", {})
    hass_storage["lovelace_dashboards"] = stored(
        "lovelace_dashboards",
        {
            "items": [
                dashboard_entry("kitchen", "Kitchen"),
                dashboard_entry("map", "Map"),
                dashboard_entry("hallway", "Hallway"),
            ]
        },
    )
    hass_storage["lovelace.kitchen"] = stored("lovelace.kitchen", {"config": kitchen()})
    hass_storage["lovelace.map"] = stored(
        "lovelace.map", {"config": {"strategy": {"type": "map"}}}
    )
    hass_storage["lovelace.hallway"] = stored("lovelace.hallway", {"config": hallway()})
    hass_storage["lovelace_resources"] = stored(
        "lovelace_resources",
        {
            "items": [
                {"id": "clock", "type": "module", "url": "/local/clock-card.js?v=1"},
                {
                    "id": "button",
                    "type": "module",
                    "url": "/hacsfiles/button-card/button-card.js",
                },
            ]
        },
    )
    await async_set_up_lovelace(hass, lovelace_config)


async def async_set_up_lovelace(
    hass: HomeAssistant, lovelace_config: dict[str, Any] | None = None
) -> None:
    """Set up Lovelace on what is in storage, with a YAML dashboard, and the tools.

    The storage goes in first: Lovelace reads it as it sets up.
    """
    assert await async_setup_component(
        hass,
        "lovelace",
        lovelace_config
        or {
            "lovelace": {
                "dashboards": {
                    "dashboard-yaml": {
                        "mode": "yaml",
                        "filename": "dashboard_yaml.yaml",
                        "title": "From YAML",
                        "show_in_sidebar": True,
                        "require_admin": False,
                    }
                }
            }
        },
    )
    await hass.async_block_till_done()

    hass.states.async_set("light.kitchen", "on")
    hass.states.async_set("light.hall", "off")

    hass.config.components.add(DOMAIN)
    await llm_tools.async_setup_spook_tools(hass)


async def async_saved(hass: HomeAssistant, url_path: str = KITCHEN) -> dict[str, Any]:
    """Return the configuration Home Assistant holds for a dashboard now."""
    config: dict[str, Any] = (
        await hass.data["lovelace"].dashboards[url_path].async_load(force=False)
    )
    return config
