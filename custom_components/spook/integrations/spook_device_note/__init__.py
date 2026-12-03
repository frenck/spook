"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.const import CONF_DEVICE_ID, Platform
from homeassistant.helpers.event import async_track_device_registry_updated_event

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import Event, HomeAssistant
    from homeassistant.helpers.device_registry import EventDeviceRegistryUpdatedData

PLATFORMS = [Platform.TEXT]


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Set up from a config entry."""
    device_id = entry.options[CONF_DEVICE_ID]

    async def _remove_with_the_device(
        event: Event[EventDeviceRegistryUpdatedData],
    ) -> None:
        """Go when the device goes, like core's helpers go with their source.

        Home Assistant only unlinks an entity of another integration from a
        removed device. A note left behind like that belongs to nothing, and
        shows up nowhere a note is looked for.
        """
        if event.data["action"] == "remove":
            await hass.config_entries.async_remove(entry.entry_id)

    entry.async_on_unload(
        async_track_device_registry_updated_event(
            hass, device_id, _remove_with_the_device
        )
    )

    async def _async_options_changed(hass: HomeAssistant, entry: ConfigEntry) -> None:
        """Start over on another device, and only then.

        Writing the note changes the options too. That needs no reload: the
        note already shows what was written.
        """
        if entry.options[CONF_DEVICE_ID] != device_id:
            await hass.config_entries.async_reload(entry.entry_id)

    entry.async_on_unload(entry.add_update_listener(_async_options_changed))

    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    return True


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Unload a config entry."""
    return await hass.config_entries.async_unload_platforms(entry, PLATFORMS)
