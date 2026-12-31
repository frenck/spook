"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.core import callback
from homeassistant.helpers.entity import Entity

from .const import ATTR_ENTITIES

if TYPE_CHECKING:
    from homeassistant.core import Context

    from . import CountConfigEntry


class CountEntity(Entity):
    """What the count sensor and the "any" binary sensor share.

    Both read the same counter, so a selection is resolved and watched once,
    however many entities show it.
    """

    _attr_should_poll = False

    # The list changes with every count, and says nothing history needs: the
    # count itself is kept.
    _unrecorded_attributes = frozenset({ATTR_ENTITIES})

    def __init__(self, config_entry: CountConfigEntry) -> None:
        """Initialize the entity."""
        self._counter = config_entry.runtime_data
        self._attr_name = config_entry.title
        self._attr_unique_id = config_entry.entry_id

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        """Return the entities that count right now."""
        if not self._counter.counting:
            return {}
        return {ATTR_ENTITIES: sorted(self._counter.members)}

    async def async_added_to_hass(self) -> None:
        """Follow the counter."""
        await super().async_added_to_hass()
        self.async_on_remove(self._counter.async_add_listener(self._async_counted))

    @callback
    def async_entity_id_changed(self, old_entity_id: str) -> None:
        """Carry on under the new entity ID, as nothing here depends on it."""

    @callback
    def _async_counted(self, context: Context | None) -> None:
        """Show the new count, as caused by what changed."""
        if context is not None:
            self.async_set_context(context)
        self.async_write_ha_state()
