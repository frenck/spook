"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components.button import ButtonEntity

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
    """Set up the done button of a recurring task."""
    async_add_entities([RecurringTaskDoneButton(config_entry, "done")])


class RecurringTaskDoneButton(RecurringTaskEntity, ButtonEntity):
    """Marks the task done."""

    async def async_press(self) -> None:
        """Mark the task done, now."""
        await self.task.async_done()
