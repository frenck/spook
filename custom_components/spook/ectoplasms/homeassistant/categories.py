"""Spook - Your homie. Shared lookups for the category actions."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.core import callback, split_entity_id
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import category_registry as cr
from homeassistant.loader import Integration, async_get_integrations

from ...const import DOMAIN
from ...ui_helpers.needs import HELPERS, UI_HELPER

if TYPE_CHECKING:
    from collections.abc import Iterable

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import entity_registry as er

# The scopes the frontend shows categories in. Home Assistant takes any string
# as a scope, so a typo would make a category that no page ever displays.
SCOPES = ("automation", "helpers", "scene", "script")

# Automations, scripts and scenes each have their own page, and so their own
# scope. Everything else that can carry a category lives on the helpers page.
_OWN_SCOPE = frozenset({"automation", "scene", "script"})

# The domains the helpers page lists by their domain alone: the helpers of
# the helper dialog. The frontend keeps the same list, as HELPER_DOMAINS.
_HELPER_DOMAINS = frozenset(
    helper.domain for helper in HELPERS if helper.setup == UI_HELPER
)


@callback
def async_scope_for_entity(entity_id: str) -> str:
    """Return the scope an entity's category lives in."""
    domain = split_entity_id(entity_id)[0]
    return domain if domain in _OWN_SCOPE else "helpers"


@callback
def async_resolve_category(
    hass: HomeAssistant, scope: str, category: str
) -> cr.CategoryEntry:
    """Find a category by its ID or its name, or raise.

    Category IDs are random and the UI never shows them, and there is no
    template function to look one up either. Without taking the name, these
    actions would only work on categories an automation created itself.
    """
    category_registry = cr.async_get(hass)

    if entry := category_registry.async_get_category(scope=scope, category_id=category):
        return entry

    for entry in category_registry.async_list_categories(scope=scope):
        if entry.name.casefold() == category.casefold():
            return entry

    raise HomeAssistantError(
        translation_domain=DOMAIN,
        translation_key="category_not_found",
        translation_placeholders={
            "category": category,
            "scope": scope,
        },
    )


async def async_on_helpers_page(
    hass: HomeAssistant, entries: Iterable[er.RegistryEntry]
) -> set[str]:
    """Return the entities of these that the helpers page lists.

    The rule of the frontend: a helper of the helper dialog, by its domain,
    or an entity of an integration that is a helper, like a template sensor
    or a min/max. Any other entity can carry a category of the helpers
    scope, but no page shows it there.
    """
    entries = list(entries)
    platforms = {
        entry.platform for entry in entries if entry.domain not in _HELPER_DOMAINS
    }
    integrations = await async_get_integrations(hass, platforms)
    helper_platforms = {
        domain
        for domain, integration in integrations.items()
        if isinstance(integration, Integration)
        and integration.integration_type == "helper"
    }
    return {
        entry.entity_id
        for entry in entries
        if entry.domain in _HELPER_DOMAINS or entry.platform in helper_platforms
    }
