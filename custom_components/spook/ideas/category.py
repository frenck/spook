"""Spook - Your homie. The category an automation, script or helper made from an idea goes in.

An automation without a category sorts nowhere in a long table. Every idea
suggests one, named after the category of the idea. One the house has
already, by name, is used as the house spells it.

No icon: the person may have drawn their own, and the icon tools find
those too. A dashboard has no category at all.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final

from homeassistant.helpers import category_registry as cr

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

# Per category of the catalogue: the name of the category it goes in.
CATEGORY_NAMES: Final[dict[str, str]] = {
    "lighting": "Lighting",
    "presence": "Presence",
    "security": "Security",
    "climate": "Climate",
    "energy": "Energy",
    "appliances": "Appliances",
    "water": "Water",
    "notifications": "Notifications",
    "media": "Media",
    "health": "Health",
    "maintenance": "Maintenance",
    "kids_pets": "Kids and pets",
    "garden": "Garden",
    "vehicles": "Vehicles",
    "voice": "Voice",
    "routines": "Routines",
    "other": "Other",
}

# Where a category of each kind of thing lives: the page that shows it.
_SCOPES: Final = {"automation": "automation", "script": "script", "helper": "helpers"}

ICON_NOTE: Final = (
    "Find its icon with spook__search_icons, which also searches the "
    "person's own my: icons, and Spook's spook: ones."
)


def category_for(hass: HomeAssistant, category: str, kind: str) -> dict[str, Any]:
    """Return the category to put what is made in, and whether the house has it.

    Nothing for a dashboard: Home Assistant has no categories for those.
    """
    if (scope := _SCOPES.get(kind)) is None:
        return {}

    name = CATEGORY_NAMES.get(category, CATEGORY_NAMES["other"])
    existing = next(
        (
            entry
            for entry in cr.async_get(hass).async_list_categories(scope=scope)
            if entry.name.casefold() == name.casefold()
        ),
        None,
    )
    return {
        "name": existing.name if existing else name,
        "exists": existing is not None,
        "scope": scope,
    }
