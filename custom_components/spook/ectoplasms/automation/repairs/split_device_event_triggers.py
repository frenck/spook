"""Spook - Your homie."""

from __future__ import annotations

from typing import Any

from homeassistant.components import automation
from homeassistant.helpers import device_registry as dr

from ....references.devices import (
    SplitDeviceReferencesRepairMixin,
    event_trigger_device_ids,
)
from ....references.extraction import only_in_disabled_steps
from ....repairs import DeviceReferencesRepairMixin
from . import AbstractSpookAutomationReferencesRepair


class SpookRepair(
    SplitDeviceReferencesRepairMixin,
    DeviceReferencesRepairMixin,
    AbstractSpookAutomationReferencesRepair,
):
    """Spook repair tries to find event triggers on devices that were split.

    Since Home Assistant Core 2026.8, a device that belonged to several
    integration entries is one device per entry, each with an ID of its
    own. Integrations fire their events with that new ID, so an event
    trigger filtering on the old one never fires again. Everything else
    that names the old ID still works for now; that is another repair.

    The automation editor offers the device that replaced the old one, so
    there is nothing for Spook to fix itself.
    """

    domain = automation.DOMAIN
    repair = "automation_split_device_event_triggers"
    inspect_events = {
        automation.EVENT_AUTOMATION_RELOADED,
        dr.EVENT_DEVICE_REGISTRY_UPDATED,
    }
    inspect_config_entry_changed = True

    unavailable_entity_class = automation.UnavailableAutomationEntity
    entity_label = "automation"
    reference_label = "split_device_event_triggers"
    edit_url_pattern = "/config/automation/edit/{unique_id}"

    async def _async_compute_unknown_references(self, entity: Any) -> set[str]:
        """Return the old device IDs the event triggers in ``entity`` filter on."""
        if not (raw_config := getattr(entity, "raw_config", None)):
            return set()

        # A disabled trigger never fires anyway.
        device_ids = event_trigger_device_ids(raw_config) - only_in_disabled_steps(
            raw_config, event_trigger_device_ids
        )

        self._remember_referenced_device_ids(device_ids)
        return self._old_device_ids(device_ids)
