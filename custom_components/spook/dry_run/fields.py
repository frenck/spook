"""Spook - Your homie. Which fields of an action hand it entities.

An entity handed over in the data can be changed by the action, like the
media player tts.speak plays on, or the players media_player.join groups.
When that value is not known, it can be any entity, and the walk no longer
knows the house. What the action says about its fields, in its
services.yaml, tells which fields those are, by their selector.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final

from homeassistant.helpers.service import (
    async_get_all_descriptions,
    async_get_cached_service_description,
)

if TYPE_CHECKING:
    from collections.abc import Iterable

    from homeassistant.core import HomeAssistant

# Selectors that hand over entities, outright or by what holds them: a
# device, an area, a floor or a label brings its entities along.
_ENTITY_SELECTORS: Final = frozenset(
    {"area", "device", "entity", "floor", "label", "target"}
)


async def async_first_entity_field(
    hass: HomeAssistant, domain: str, service: str, names: Iterable[str]
) -> str | None:
    """Return the first of these fields that hands the action entities, if any.

    A field the action describes goes by its selector. One it does not
    describe, or describes without a selector, goes by its name, like
    media_player_entity_id.
    """
    fields = await _async_fields(hass, domain, service)
    for name in sorted(names):
        selector = fields.get(name, {}).get("selector")
        if isinstance(selector, dict):
            if _ENTITY_SELECTORS.intersection(selector):
                return name
        elif "entity" in name:
            return name
    return None


async def _async_fields(
    hass: HomeAssistant, domain: str, service: str
) -> dict[str, dict[str, Any]]:
    """Return the fields an action describes, out of their sections.

    The descriptions are cached once read, by the frontend or anyone else;
    only the first look reads the services.yaml files.
    """
    description = async_get_cached_service_description(hass, domain, service)
    if description is None:
        descriptions = await async_get_all_descriptions(hass)
        description = descriptions.get(domain, {}).get(service)
    if not isinstance(description, dict):
        return {}
    return _flattened(description.get("fields"))


def _flattened(fields: Any) -> dict[str, dict[str, Any]]:
    """Return the fields, with those in a section taken out of it."""
    if not isinstance(fields, dict):
        return {}

    flat: dict[str, dict[str, Any]] = {}
    for name, field in fields.items():
        if not isinstance(field, dict):
            continue
        if "fields" in field and "selector" not in field:
            flat.update(_flattened(field["fields"]))
        else:
            flat[name] = field
    return flat
