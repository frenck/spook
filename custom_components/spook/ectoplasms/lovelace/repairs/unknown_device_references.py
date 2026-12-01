"""Spook - Your homie."""

from __future__ import annotations

from typing import Any, override

from homeassistant.const import EVENT_COMPONENT_LOADED, EVENT_LOVELACE_UPDATED
from homeassistant.core import callback
from homeassistant.helpers import device_registry as dr

from ....dashboard_extraction import extract_devices_from_dashboard_node
from ....entity_filtering import (
    async_filter_known_device_ids,
    async_get_all_device_ids,
)
from ..references import AbstractSpookLovelaceReferencesRepair


class SpookRepair(AbstractSpookLovelaceReferencesRepair):
    """Spook repair tries to find unknown referenced devices in dashboards."""

    repair = "lovelace_unknown_device_references"
    inspect_events = {
        EVENT_COMPONENT_LOADED,
        EVENT_LOVELACE_UPDATED,
        dr.EVENT_DEVICE_REGISTRY_UPDATED,
    }
    reference_label = "devices"

    @override
    def _extract_references(self, node: Any) -> set[str]:
        """Return the devices in a view, or in the options of a strategy."""
        return extract_devices_from_dashboard_node(node)

    @override
    def _known_references(self) -> set[str]:
        """Return the devices Home Assistant knows."""
        return async_get_all_device_ids(self.hass)

    @override
    def _unknown_references(
        self, references: set[str], known_references: set[str], config: Any
    ) -> set[str]:
        """Return the devices Home Assistant does not know."""
        return async_filter_known_device_ids(
            self.hass, device_ids=references, known_device_ids=known_references
        )

    @callback
    @override
    def _device_registry_event_worth_a_look(
        self,
        event_data: dr.EventDeviceRegistryUpdatedData,
    ) -> bool:
        """Return whether a device registry event can change what is known.

        A device that comes or goes can. So can a migration, which sets the
        ID a device was split from, known through it. A new name or area for
        a device changes nothing here, and devices get those all day.
        """
        if event_data["action"] != "update":
            return True

        return "composite_device_id" in event_data["changes"]
