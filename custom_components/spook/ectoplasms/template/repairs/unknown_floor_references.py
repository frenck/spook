"""Spook - Your homie."""

from __future__ import annotations

from homeassistant.const import EVENT_COMPONENT_LOADED
from homeassistant.helpers import area_registry as ar, floor_registry as fr

from ....references.entity_filtering import (
    async_filter_known_floor_ids,
    async_get_all_floor_ids,
)
from ..configuration import EVENT_TEMPLATE_RELOADED
from . import AbstractSpookTemplateRegistryReferencesRepair


class SpookRepair(AbstractSpookTemplateRegistryReferencesRepair):
    """Spook repair finds unknown floors in template helpers and template entities."""

    repair = "template_unknown_floor_references"
    # Templates look floors up through areas as well, so a renamed area
    # can change what they find.
    inspect_events = {
        EVENT_COMPONENT_LOADED,
        EVENT_TEMPLATE_RELOADED,
        ar.EVENT_AREA_REGISTRY_UPDATED,
        fr.EVENT_FLOOR_REGISTRY_UPDATED,
    }
    kind = "floors"

    def _async_known_ids(self) -> set[str]:
        """Return the IDs of the floors Home Assistant knows."""
        return async_get_all_floor_ids(self.hass)

    def _async_unknown_ids(self, ids: set[str], known_ids: set[str]) -> set[str]:
        """Return the floor IDs that are not known."""
        return async_filter_known_floor_ids(
            self.hass, floor_ids=ids, known_floor_ids=known_ids
        )
