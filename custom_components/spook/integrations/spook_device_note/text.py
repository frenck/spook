"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components.text import TextEntity, TextMode
from homeassistant.const import CONF_DEVICE_ID, MAX_LENGTH_STATE_STATE, EntityCategory
from homeassistant.helpers import device_registry as dr

from .const import CONF_NOTE

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.entity_platform import AddEntitiesCallback


async def async_setup_entry(
    hass: HomeAssistant,
    config_entry: ConfigEntry,
    async_add_entities: AddEntitiesCallback,
) -> None:
    """Initialize device note config entry."""
    async_add_entities([DeviceNote(hass, config_entry)])


class DeviceNote(TextEntity):
    """A note on a device, like where its spare battery is.

    The note lives in the options of the config entry, not in the state
    machine: written to disk the moment it changes, and there after a
    restart, a crash or a reload. The state only shows it.

    Configuration is the category it belongs in: the device page shows it
    there, as a field to edit in place.
    """

    _attr_entity_category = EntityCategory.CONFIG
    _attr_has_entity_name = True
    _attr_mode = TextMode.TEXT
    _attr_native_max = MAX_LENGTH_STATE_STATE
    _attr_should_poll = False
    _attr_translation_key = "note"

    def __init__(self, hass: HomeAssistant, config_entry: ConfigEntry) -> None:
        """Initialize the note."""
        self._config_entry = config_entry
        self._attr_unique_id = config_entry.entry_id

        # Another integration's device: linked by setting it, the way core's
        # helpers do since a device belongs to one config entry. A device
        # that is gone leaves the note on its own, still there to read.
        device_id = config_entry.options[CONF_DEVICE_ID]
        self.device_entry = dr.async_get(hass).async_get(device_id)

    @property
    def native_value(self) -> str:
        """Return the note."""
        return self._config_entry.options.get(CONF_NOTE, "")

    async def async_set_value(self, value: str) -> None:
        """Write the note down."""
        self.hass.config_entries.async_update_entry(
            self._config_entry,
            options={**self._config_entry.options, CONF_NOTE: value},
        )
        self.async_write_ha_state()
