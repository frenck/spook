"""Spook - Your homie. The icon and category an automation made from an idea gets.

An automation without an icon is one more robot in a long table, and one
without a category sorts nowhere. Every idea suggests both: its own icon
when it has one, else the one of its category, and a category named after
the category of the idea. One the house has already, by name, is used as
the house spells it.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final

from homeassistant.helpers import category_registry as cr

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

# Per category of the catalogue: the name of the category an automation
# goes in, and the icon it gets without one of its own.
CATEGORY_LOOKS: Final[dict[str, tuple[str, str]]] = {
    "lighting": ("Lighting", "mdi:lightbulb-group"),
    "presence": ("Presence", "mdi:home-account"),
    "security": ("Security", "mdi:shield-home"),
    "climate": ("Climate", "mdi:thermostat"),
    "energy": ("Energy", "mdi:lightning-bolt"),
    "appliances": ("Appliances", "mdi:washing-machine"),
    "water": ("Water", "mdi:water"),
    "notifications": ("Notifications", "mdi:bell-ring"),
    "media": ("Media", "mdi:television"),
    "health": ("Health", "mdi:heart-pulse"),
    "maintenance": ("Maintenance", "mdi:wrench"),
    "kids_pets": ("Kids and pets", "mdi:paw"),
    "garden": ("Garden", "mdi:flower"),
    "vehicles": ("Vehicles", "mdi:car"),
    "voice": ("Voice", "mdi:microphone"),
    "routines": ("Routines", "mdi:calendar-clock"),
    "other": ("Other", "mdi:robot"),
}

# Where a category of each kind of thing lives: the page that shows it.
_SCOPES: Final = {"automation": "automation", "script": "script", "helper": "helpers"}


def looks(
    hass: HomeAssistant, category: str, icon: str | None, kind: str = "automation"
) -> dict[str, Any]:
    """Return the icon and category to suggest, and what the house has of it."""
    name, category_icon = CATEGORY_LOOKS.get(category, CATEGORY_LOOKS["other"])
    scope = _SCOPES.get(kind, "automation")

    existing = next(
        (
            entry
            for entry in cr.async_get(hass).async_list_categories(scope=scope)
            if entry.name.casefold() == name.casefold()
        ),
        None,
    )
    if existing is not None:
        note = f"This house has the {scope} category {existing.name} already."
        name = existing.name
    else:
        note = f"This house has no {scope} category called {name} yet."

    return {
        "icon": icon or category_icon,
        "category": name,
        "looks": (
            f"{note} Apply icon and category when saving: the icon goes on the "
            "entity, the category sorts its table. Offer another when the "
            "person sorts things differently."
        ),
    }
