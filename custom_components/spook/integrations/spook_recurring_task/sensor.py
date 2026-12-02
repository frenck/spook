"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.components.sensor import SensorDeviceClass, SensorEntity
from homeassistant.const import ATTR_ENTITY_ID, Platform
from homeassistant.helpers import entity_registry as er

from .const import ATTR_LAST_DONE, DOMAIN
from .entity import RecurringTaskEntity

if TYPE_CHECKING:
    from datetime import datetime

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

    from . import RecurringTaskConfigEntry

_NEXT_DUE = "next_due"
_REMAINING = "remaining"


async def async_setup_entry(
    hass: HomeAssistant,
    config_entry: RecurringTaskConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    """Set up the sensor of a recurring task: next due, or what remains."""
    counts_days = config_entry.runtime_data.counts_days

    # Days to counting a source, or back: the sensor of the other kind is
    # gone for good, instead of left behind as unavailable.
    registry = er.async_get(hass)
    other = _REMAINING if counts_days else _NEXT_DUE
    if entity_id := registry.async_get_entity_id(
        Platform.SENSOR, DOMAIN, f"{config_entry.entry_id}_{other}"
    ):
        registry.async_remove(entity_id)

    if counts_days:
        async_add_entities([RecurringTaskNextDueSensor(config_entry, _NEXT_DUE)])
    else:
        async_add_entities([RecurringTaskRemainingSensor(config_entry, _REMAINING)])


class RecurringTaskNextDueSensor(RecurringTaskEntity, SensorEntity):
    """The moment the task is due next: midnight of the due day."""

    _attr_device_class = SensorDeviceClass.TIMESTAMP

    @property
    def native_value(self) -> datetime | None:
        """Return when the task is due next."""
        return self.task.next_due

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        """Return when the task was last done."""
        return {ATTR_LAST_DONE: self.task.last_done}


class RecurringTaskRemainingSensor(RecurringTaskEntity, SensorEntity):
    """What the source still has to count before the task is due.

    Not a date: that would be a guess from how fast the source counted so
    far, and Spook does not make up values. Not the reading it is due at
    either: that needs a sum against the source on every look. What is left
    reads at a glance, in the source's own unit, and goes below zero when the
    task is overdue.
    """

    @property
    def available(self) -> bool:
        """Return whether the source has a reading to count from."""
        return self.task.remaining is not None

    @property
    def native_value(self) -> float | None:
        """Return what is left until due."""
        return self.task.remaining

    @property
    def native_unit_of_measurement(self) -> str | None:
        """Return the unit of the source."""
        return self.task.unit

    @property
    def device_class(self) -> SensorDeviceClass | None:
        """Return the device class of the source, when it is a duration."""
        if self.task.device_class == SensorDeviceClass.DURATION:
            return SensorDeviceClass.DURATION
        return None

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        """Return the source, and when the task was last done."""
        return {
            ATTR_ENTITY_ID: self.task.source,
            ATTR_LAST_DONE: self.task.last_done,
        }
