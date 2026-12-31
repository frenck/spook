"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.core import callback
from homeassistant.helpers.device_registry import DeviceEntryType, DeviceInfo
from homeassistant.helpers.entity import Entity

from .const import DOMAIN

if TYPE_CHECKING:
    from . import RecurringTaskConfigEntry


class RecurringTaskEntity(Entity):
    """One of the three entities of a task, on a device of the task's own.

    The device keeps the three together: due, next due and done belong to
    one task, and the task's page in Home Assistant shows them side by side.
    """

    _attr_has_entity_name = True
    _attr_should_poll = False

    def __init__(self, entry: RecurringTaskConfigEntry, key: str) -> None:
        """Initialize the entity."""
        self.task = entry.runtime_data
        self._attr_translation_key = key
        self._attr_unique_id = f"{entry.entry_id}_{key}"
        self._attr_device_info = DeviceInfo(
            entry_type=DeviceEntryType.SERVICE,
            identifiers={(DOMAIN, entry.entry_id)},
            name=entry.title,
        )

    async def async_added_to_hass(self) -> None:
        """Follow the task."""
        await super().async_added_to_hass()
        self.async_on_remove(self.task.async_add_listener(self.async_write_ha_state))

    @callback
    def async_entity_id_changed(self, old_entity_id: str) -> None:
        """Carry on under the new entity ID, as nothing here depends on it."""
