"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components.sensor import SensorEntity, SensorStateClass

from .entity import CountEntity

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.entity_platform import AddEntitiesCallback

    from . import CountConfigEntry


async def async_setup_entry(
    hass: HomeAssistant,  # noqa: ARG001  # pylint: disable=unused-argument
    config_entry: CountConfigEntry,
    async_add_entities: AddEntitiesCallback,
) -> None:
    """Initialize count config entry."""
    async_add_entities([CountSensor(config_entry)])


class CountSensor(CountEntity, SensorEntity):
    """How many entities in the selection match the rule."""

    _attr_icon = "mdi:counter"
    _attr_state_class = SensorStateClass.MEASUREMENT

    @property
    def native_value(self) -> int | None:
        """Return the count, once there is one."""
        if not self._counter.counting:
            return None
        return len(self._counter.members)
