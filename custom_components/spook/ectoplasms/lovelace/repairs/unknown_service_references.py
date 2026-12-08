"""Spook - Your homie."""

from __future__ import annotations

from typing import Any, override

from homeassistant.const import (
    EVENT_COMPONENT_LOADED,
    EVENT_LOVELACE_UPDATED,
    EVENT_SERVICE_REGISTERED,
    EVENT_SERVICE_REMOVED,
)

from ....dashboards.extraction import extract_actions_from_dashboard_node
from ....references.entity_filtering import (
    async_filter_known_services,
    async_get_all_services,
)
from ..references import AbstractSpookLovelaceReferencesRepair


class SpookRepair(AbstractSpookLovelaceReferencesRepair):
    """Spook repair tries to find unknown actions performed by dashboards.

    A button whose action is gone does nothing when tapped, and says nothing
    either, until somebody taps it.
    """

    repair = "lovelace_unknown_service_references"
    inspect_events = {
        EVENT_COMPONENT_LOADED,
        EVENT_LOVELACE_UPDATED,
        EVENT_SERVICE_REGISTERED,
        EVENT_SERVICE_REMOVED,
    }
    reference_label = "services"
    reads_strategy_options = False

    @override
    def _extract_references(self, node: Any) -> set[str]:
        """Return the actions a view performs."""
        return extract_actions_from_dashboard_node(node)

    @override
    def _known_references(self) -> set[str]:
        """Return the actions Home Assistant knows."""
        return async_get_all_services(self.hass)

    @override
    def _unknown_references(
        self, references: set[str], known_references: set[str], config: Any
    ) -> set[str]:
        """Return the actions Home Assistant does not know."""
        return async_filter_known_services(
            self.hass, services=references, known_services=known_references
        )
