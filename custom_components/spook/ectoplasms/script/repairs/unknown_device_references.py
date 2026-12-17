"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components import script
from homeassistant.helpers import area_registry as ar, device_registry as dr

from ....references.devices import device_ids_named_in
from ....references.entity_filtering import (
    async_filter_known_device_ids,
    async_get_all_area_ids,
    async_get_all_device_ids,
)
from ....repairs import (
    AbstractSpookEntityComponentUnknownReferencesRepair,
    DeviceReferencesRepairMixin,
)

if TYPE_CHECKING:
    from typing import Any


class SpookRepair(
    DeviceReferencesRepairMixin, AbstractSpookEntityComponentUnknownReferencesRepair
):
    """Spook repair tries to find unknown referenced devices in scripts."""

    domain = script.DOMAIN
    repair = "script_unknown_device_references"
    inspect_events = {ar.EVENT_AREA_REGISTRY_UPDATED, dr.EVENT_DEVICE_REGISTRY_UPDATED}
    inspect_config_entry_changed = True
    inspect_on_entity_added_or_removed = "script"

    unavailable_entity_class = script.UnavailableScriptEntity
    entity_label = "script"
    reference_label = "devices"
    edit_url_pattern = "/config/script/edit/{unique_id}"

    _known_device_ids: set[str]
    _known_area_ids: frozenset[str] = frozenset()

    async def _async_setup_inspection(self) -> None:
        """Cache known device and area IDs for this inspection cycle."""
        self._known_device_ids = async_get_all_device_ids(self.hass)
        self._known_area_ids = frozenset(async_get_all_area_ids(self.hass))

    async def _async_compute_unknown_references(self, entity: Any) -> set[str]:
        """Return unknown device IDs referenced by ``entity``."""
        device_ids = device_ids_named_in(entity, area_ids=self._known_area_ids)

        self._remember_referenced_device_ids(device_ids)
        return async_filter_known_device_ids(
            self.hass,
            device_ids=device_ids,
            known_device_ids=self._known_device_ids,
        )
