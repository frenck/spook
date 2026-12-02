"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components.binary_sensor import BinarySensorEntity

from .entity import RecurringTaskEntity

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

    from . import RecurringTaskConfigEntry


async def async_setup_entry(
    _hass: HomeAssistant,
    config_entry: RecurringTaskConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    """Set up the due binary sensor of a recurring task."""
    async_add_entities([RecurringTaskDueBinarySensor(config_entry, "due")])


class RecurringTaskDueBinarySensor(RecurringTaskEntity, BinarySensorEntity):
    """On from the moment the task is due, until it is done."""

    @property
    def is_on(self) -> bool | None:
        """Return whether the task is due."""
        return self.task.is_due
