"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components.binary_sensor import BinarySensorEntity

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
    async_add_entities([CountAnyBinarySensor(config_entry)])


class CountAnyBinarySensor(CountEntity, BinarySensorEntity):
    """On when at least one entity in the selection matches the rule."""

    _attr_icon = "mdi:counter"

    @property
    def is_on(self) -> bool | None:
        """Return if any entity counts, once counted."""
        if not self._counter.counting:
            return None
        return bool(self._counter.members)
