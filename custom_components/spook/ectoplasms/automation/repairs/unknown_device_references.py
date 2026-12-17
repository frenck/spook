"""Spook - Your homie."""

from __future__ import annotations

from typing import Any

from homeassistant.components import automation
from homeassistant.helpers import area_registry as ar, device_registry as dr

from ....references.devices import (
    device_ids_named_in,
    event_trigger_device_ids_in_triggers,
)
from ....references.entity_filtering import (
    async_filter_known_device_ids,
    async_get_all_area_ids,
    async_get_all_device_ids,
)
from ....repairs import DeviceReferencesRepairMixin
from . import AbstractSpookAutomationReferencesRepair


class SpookRepair(DeviceReferencesRepairMixin, AbstractSpookAutomationReferencesRepair):
    """Spook repair tries to find unknown referenced devices in automations."""

    domain = automation.DOMAIN
    repair = "automation_unknown_device_references"
    inspect_events = {
        automation.EVENT_AUTOMATION_RELOADED,
        ar.EVENT_AREA_REGISTRY_UPDATED,
        dr.EVENT_DEVICE_REGISTRY_UPDATED,
    }
    inspect_config_entry_changed = True

    unavailable_entity_class = automation.UnavailableAutomationEntity
    entity_label = "automation"
    reference_label = "devices"
    edit_url_pattern = "/config/automation/edit/{unique_id}"

    _known_device_ids: set[str]
    _known_area_ids: frozenset[str] = frozenset()

    async def _async_setup_inspection(self) -> None:
        """Cache known device and area IDs for this inspection cycle."""
        self._known_device_ids = async_get_all_device_ids(self.hass)
        self._known_area_ids = frozenset(async_get_all_area_ids(self.hass))

    async def _async_compute_unknown_references(self, entity: Any) -> set[str]:
        """Return unknown device IDs referenced by ``entity``."""
        # What an event trigger filters on is whatever the integration puts
        # in its events, not always a device of Home Assistant.
        device_ids = device_ids_named_in(
            entity,
            leave_out=event_trigger_device_ids_in_triggers,
            area_ids=self._known_area_ids,
        )

        self._remember_referenced_device_ids(device_ids)
        return async_filter_known_device_ids(
            self.hass,
            device_ids=device_ids,
            known_device_ids=self._known_device_ids,
        )
