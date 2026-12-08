"""Spook - Your homie."""

from __future__ import annotations

from homeassistant.const import EVENT_COMPONENT_LOADED
from homeassistant.helpers import label_registry as lr

from ....references.entity_filtering import (
    async_filter_known_label_ids,
    async_get_all_label_ids,
)
from ..configuration import EVENT_TEMPLATE_RELOADED
from . import AbstractSpookTemplateRegistryReferencesRepair


class SpookRepair(AbstractSpookTemplateRegistryReferencesRepair):
    """Spook repair finds unknown labels in template helpers and template entities."""

    repair = "template_unknown_label_references"
    inspect_events = {
        EVENT_COMPONENT_LOADED,
        EVENT_TEMPLATE_RELOADED,
        lr.EVENT_LABEL_REGISTRY_UPDATED,
    }
    kind = "labels"

    def _async_known_ids(self) -> set[str]:
        """Return the IDs of the labels Home Assistant knows."""
        return async_get_all_label_ids(self.hass)

    def _async_unknown_ids(self, ids: set[str], known_ids: set[str]) -> set[str]:
        """Return the label IDs that are not known."""
        return async_filter_known_label_ids(
            self.hass, label_ids=ids, known_label_ids=known_ids
        )
