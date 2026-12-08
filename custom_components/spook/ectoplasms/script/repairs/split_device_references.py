"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components import script
from homeassistant.helpers import device_registry as dr

from ....references.devices import (
    SPLIT_DEVICE_IDS_STOP_WORKING_IN,
    SplitDeviceReferencesRepairMixin,
    device_ids_named_in,
    event_trigger_device_ids,
)
from ....repairs import (
    AbstractSpookEntityComponentUnknownReferencesRepair,
    DeviceReferencesRepairMixin,
)

if TYPE_CHECKING:
    from typing import Any


class SpookRepair(
    SplitDeviceReferencesRepairMixin,
    DeviceReferencesRepairMixin,
    AbstractSpookEntityComponentUnknownReferencesRepair,
):
    """Spook repair tries to find devices in scripts that were split.

    Since Home Assistant Core 2026.8, a device that belonged to several
    integration entries is one device per entry. A target, device trigger,
    condition or action naming the old ID still reaches the new devices,
    until Home Assistant Core 2027.8 stops doing that.

    An event trigger a `wait_for_trigger` waits for on the old ID is left
    out: that one already stopped working, so it will not stop later.
    """

    domain = script.DOMAIN
    repair = "script_split_device_references"
    inspect_events = {dr.EVENT_DEVICE_REGISTRY_UPDATED}
    inspect_config_entry_changed = True
    inspect_on_entity_added_or_removed = "script"
    breaks_in_ha_version = SPLIT_DEVICE_IDS_STOP_WORKING_IN

    unavailable_entity_class = script.UnavailableScriptEntity
    entity_label = "script"
    reference_label = "split_devices"
    edit_url_pattern = "/config/script/edit/{unique_id}"

    async def _async_compute_unknown_references(self, entity: Any) -> set[str]:
        """Return the old device IDs ``entity`` names, outside event triggers."""
        device_ids = device_ids_named_in(entity, leave_out=event_trigger_device_ids)

        self._remember_referenced_device_ids(device_ids)
        return self._old_device_ids(device_ids)
