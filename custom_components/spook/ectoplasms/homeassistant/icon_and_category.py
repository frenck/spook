"""Spook - Your homie. The icon and category a save gives what it saves.

A script and a scene keep their icon in their configuration. An automation
has no icon there: Home Assistant does not take one. Its icon goes on its
entity registry entry instead, once Home Assistant loaded it. A category
lives in the entity registry for all three, on the page of their kind.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

from homeassistant.components.automation import DOMAIN as AUTOMATION_DOMAIN
from homeassistant.const import CONF_ICON
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import category_registry as cr, entity_registry as er

from ...frontend.sidebar_tools import check_icon
from .categories import async_resolve_category

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

_NO_ENTITY = (
    "Home Assistant did not set it up, so there is no entity to set it on "
    "yet. Save it again once it loads."
)


class DressingError(ValueError):
    """An icon or category asked for that cannot be given."""


@dataclass(frozen=True, slots=True)
class Dressing:
    """The icon and category asked for, worked out before anything is saved."""

    #: The icon to set on the entity, for a kind without one in its config.
    entity_icon: str | None = None
    #: The icon put in the config, for a kind that keeps it there.
    config_icon: str | None = None
    category: cr.CategoryEntry | None = None

    @property
    def wanted(self) -> bool:
        """Return whether there is anything to set on the entity."""
        return self.entity_icon is not None or self.category is not None


def _icon_asked_for(domain: str, config: dict[str, Any], args: dict[str, Any]) -> Any:
    """Return the icon asked for: the argument, or one in an automation's config.

    An assistant writes the icon of an automation in its config, the way a
    script has it. Home Assistant would refuse the save over it, so it is
    taken out and set where an automation keeps one.
    """
    icon = args.get(CONF_ICON)
    if domain != AUTOMATION_DOMAIN or CONF_ICON not in config:
        return icon

    in_config = config.pop(CONF_ICON)
    if icon is not None and icon != in_config:
        msg = (
            f"The icon is given twice, as {icon} and in the config as "
            f"{in_config}. Give it once. Nothing was saved."
        )
        raise DressingError(msg)
    return in_config


def _category(hass: HomeAssistant, domain: str, category: str) -> cr.CategoryEntry:
    """Return the category of this kind's page, by ID or name, or raise why not.

    Only one that is there: a name that is not there is often a typo.
    """
    try:
        return async_resolve_category(hass, domain, category)
    except HomeAssistantError as err:
        existing = sorted(
            entry.name
            for entry in cr.async_get(hass).async_list_categories(scope=domain)
        )
        msg = (
            f"The {domain} page has no category {category!r}. Its categories: "
            f"{', '.join(existing) if existing else 'none yet'}. Pick one of "
            "those, or make it first with spook__set_category and create: "
            "true. Nothing was saved."
        )
        raise DressingError(msg) from err


def dressing_for(
    hass: HomeAssistant, domain: str, config: dict[str, Any], args: dict[str, Any]
) -> Dressing:
    """Return the icon and category to give, putting an icon in the config where it goes.

    Takes an icon out of an automation's config. Raises `DressingError`
    with why, before anything is saved.
    """
    dressing: dict[str, Any] = {}

    if (icon := _icon_asked_for(domain, config, args)) is not None:
        try:
            icon = check_icon(str(icon))
        except ValueError as err:
            msg = f"{err}. Nothing was saved."
            raise DressingError(msg) from err

        if domain == AUTOMATION_DOMAIN:
            dressing["entity_icon"] = icon
        else:
            config[CONF_ICON] = icon
            dressing["config_icon"] = icon

    if (category := args.get("category")) is not None:
        dressing["category"] = _category(hass, domain, category)

    return Dressing(**dressing)


def dress(
    hass: HomeAssistant, domain: str, entity_id: str | None, dressing: Dressing
) -> dict[str, Any]:
    """Set the icon and category on the entity, and say what was done.

    Each with what it was before, to put back for an undo.
    """
    answer: dict[str, Any] = {}
    if dressing.config_icon is not None:
        answer["icon"] = {"icon": dressing.config_icon, "set_in": "config"}
    if not dressing.wanted:
        return answer

    registry = er.async_get(hass)
    if entity_id is None or (entry := registry.async_get(entity_id)) is None:
        if dressing.entity_icon is not None:
            answer["icon"] = {"icon": dressing.entity_icon, "set": False}
            answer["icon"]["reason"] = _NO_ENTITY
        if dressing.category is not None:
            answer["category"] = {"name": dressing.category.name, "set": False}
            answer["category"]["reason"] = _NO_ENTITY
        return answer

    changes: dict[str, Any] = {}
    if dressing.entity_icon is not None:
        changes["icon"] = dressing.entity_icon
        answer["icon"] = {
            "icon": dressing.entity_icon,
            "set_in": "entity registry",
            "was": entry.icon,
        }

    if (category := dressing.category) is not None:
        changes["categories"] = {**entry.categories, domain: category.category_id}
        was_id = entry.categories.get(domain)
        was = (
            cr.async_get(hass).async_get_category(scope=domain, category_id=was_id)
            if was_id is not None
            else None
        )
        answer["category"] = {
            "name": category.name,
            "category_id": category.category_id,
            "was": was.name if was is not None else None,
        }

    registry.async_update_entity(entity_id, **changes)
    return answer
