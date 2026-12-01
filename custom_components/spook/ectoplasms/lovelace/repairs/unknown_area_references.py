"""Spook - Your homie."""

from __future__ import annotations

from typing import Any, override

from homeassistant.const import EVENT_COMPONENT_LOADED, EVENT_LOVELACE_UPDATED
from homeassistant.helpers import area_registry as ar

from ....dashboard_extraction import extract_areas_from_dashboard_node
from ....entity_filtering import async_filter_known_area_ids, async_get_all_area_ids
from ..references import AbstractSpookLovelaceReferencesRepair


class SpookRepair(AbstractSpookLovelaceReferencesRepair):
    """Spook repair tries to find unknown referenced areas in dashboards."""

    repair = "lovelace_unknown_area_references"
    inspect_events = {
        EVENT_COMPONENT_LOADED,
        EVENT_LOVELACE_UPDATED,
        ar.EVENT_AREA_REGISTRY_UPDATED,
    }
    reference_label = "areas"

    @override
    def _extract_references(self, node: Any) -> set[str]:
        """Return the areas in a view, or in the options of a strategy."""
        return extract_areas_from_dashboard_node(node)

    @override
    def _known_references(self) -> set[str]:
        """Return the areas Home Assistant knows."""
        return async_get_all_area_ids(self.hass)

    @override
    def _unknown_references(
        self, references: set[str], known_references: set[str], config: Any
    ) -> set[str]:
        """Return the areas Home Assistant does not know."""
        return async_filter_known_area_ids(
            self.hass, area_ids=references, known_area_ids=known_references
        )
