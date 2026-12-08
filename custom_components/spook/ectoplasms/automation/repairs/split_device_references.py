"""Spook - Your homie."""

from __future__ import annotations

from typing import Any

from homeassistant.components import automation
from homeassistant.helpers import device_registry as dr

from ....references.devices import (
    SPLIT_DEVICE_IDS_STOP_WORKING_IN,
    SplitDeviceReferencesRepairMixin,
    device_ids_named_in,
    event_trigger_device_ids,
)
from ....repairs import DeviceReferencesRepairMixin
from . import AbstractSpookAutomationReferencesRepair


class SpookRepair(
    SplitDeviceReferencesRepairMixin,
    DeviceReferencesRepairMixin,
    AbstractSpookAutomationReferencesRepair,
):
    """Spook repair tries to find devices in automations that were split.

    Since Home Assistant Core 2026.8, a device that belonged to several
    integration entries is one device per entry. A target, device trigger,
    condition or action naming the old ID still reaches the new devices,
    until Home Assistant Core 2027.8 stops doing that.

    An event trigger on the old ID is left out: that one already stopped
    working, and has a repair of its own.
    """

    domain = automation.DOMAIN
    repair = "automation_split_device_references"
    inspect_events = {
        automation.EVENT_AUTOMATION_RELOADED,
        dr.EVENT_DEVICE_REGISTRY_UPDATED,
    }
    inspect_config_entry_changed = True
    breaks_in_ha_version = SPLIT_DEVICE_IDS_STOP_WORKING_IN

    unavailable_entity_class = automation.UnavailableAutomationEntity
    entity_label = "automation"
    reference_label = "split_devices"
    edit_url_pattern = "/config/automation/edit/{unique_id}"

    async def _async_compute_unknown_references(self, entity: Any) -> set[str]:
        """Return the old device IDs ``entity`` names, outside event triggers."""
        device_ids = device_ids_named_in(entity, leave_out=event_trigger_device_ids)

        self._remember_referenced_device_ids(device_ids)
        return self._old_device_ids(device_ids)
