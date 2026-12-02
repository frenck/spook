# pylint: disable=duplicate-code  # Mirrors spook_calibration by design: sub-integrations cannot share code.
"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.const import Platform
from homeassistant.core import callback
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.helper_integration import (
    async_handle_source_entity_changes,
)
from homeassistant.util import dt as dt_util

from .const import CONF_INTERVAL, CONF_LAST_DONE, CONF_REPEAT, CONF_SOURCE
from .task import RecurringTask, async_remove_store

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

    type RecurringTaskConfigEntry = ConfigEntry[RecurringTask]

PLATFORMS = [Platform.BINARY_SENSOR, Platform.BUTTON, Platform.SENSOR]


async def async_setup_entry(
    hass: HomeAssistant, entry: RecurringTaskConfigEntry
) -> bool:
    """Set up from a config entry."""
    source = entry.options.get(CONF_SOURCE)
    task = RecurringTask(
        hass,
        entry.entry_id,
        interval=entry.options[CONF_INTERVAL],
        repeat=entry.options[CONF_REPEAT],
        source=source,
    )
    await task.async_load()
    task.async_start()
    entry.async_on_unload(task.async_stop)

    # A day it was done on, given in the flow. Taken once, and out of the
    # options again: it is a moment, not a setting, and the next time the
    # options open, the field is empty for the next one.
    if (done_on := entry.options.get(CONF_LAST_DONE)) is not None:
        if day := dt_util.parse_date(done_on):
            await task.async_done_on(day)
        hass.config_entries.async_update_entry(
            entry,
            options={
                key: value
                for key, value in entry.options.items()
                if key != CONF_LAST_DONE
            },
        )

    entry.runtime_data = task

    @callback
    def _follow_the_source(source_entity_id: str) -> None:
        """Keep up with the source being renamed, the way core helpers do."""
        hass.config_entries.async_update_entry(
            entry, options={**entry.options, CONF_SOURCE: source_entity_id}
        )

    async def _source_removed() -> None:
        """Leave the entities where they are: on the device of the task.

        Without this, Home Assistant takes them off any device, the way it
        does for helpers that sit on the device of their source.
        """

    # A source stored as a registry ID that is gone resolves to nothing, and
    # Home Assistant raises on following that. The task still sets up, and
    # waits for a source that may never come.
    if source and er.async_resolve_entity_id(er.async_get(hass), source):
        entry.async_on_unload(
            async_handle_source_entity_changes(
                hass,
                helper_config_entry_id=entry.entry_id,
                set_source_entity_id_or_uuid=_follow_the_source,
                # The task has a device of its own. Without a source device,
                # Home Assistant does not move the entities along with the
                # source to another device: only a rename is followed.
                source_device_id=None,
                source_entity_id_or_uuid=source,
                source_entity_removed=_source_removed,
            )
        )

    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    entry.async_on_unload(entry.add_update_listener(_async_options_changed))
    return True


async def _async_options_changed(hass: HomeAssistant, entry: ConfigEntry) -> None:
    """Start over with what was changed."""
    await hass.config_entries.async_reload(entry.entry_id)


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Unload a config entry."""
    return await hass.config_entries.async_unload_platforms(entry, PLATFORMS)


async def async_remove_entry(hass: HomeAssistant, entry: ConfigEntry) -> None:
    """Forget the task, with the helper."""
    await async_remove_store(hass, entry.entry_id)
