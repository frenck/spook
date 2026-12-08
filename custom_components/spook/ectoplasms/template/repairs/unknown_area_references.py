"""Spook - Your homie."""

from __future__ import annotations

from homeassistant.const import EVENT_COMPONENT_LOADED
from homeassistant.helpers import area_registry as ar

from ....references.entity_filtering import (
    async_filter_known_area_ids,
    async_get_all_area_ids,
)
from ..configuration import EVENT_TEMPLATE_RELOADED
from . import AbstractSpookTemplateRegistryReferencesRepair


class SpookRepair(AbstractSpookTemplateRegistryReferencesRepair):
    """Spook repair finds unknown areas in template helpers and template entities."""

    repair = "template_unknown_area_references"
    inspect_events = {
        EVENT_COMPONENT_LOADED,
        EVENT_TEMPLATE_RELOADED,
        ar.EVENT_AREA_REGISTRY_UPDATED,
    }
    kind = "areas"

    def _async_known_ids(self) -> set[str]:
        """Return the IDs of the areas Home Assistant knows."""
        return async_get_all_area_ids(self.hass)

    def _async_unknown_ids(self, ids: set[str], known_ids: set[str]) -> set[str]:
        """Return the area IDs that are not known."""
        return async_filter_known_area_ids(
            self.hass, area_ids=ids, known_area_ids=known_ids
        )
