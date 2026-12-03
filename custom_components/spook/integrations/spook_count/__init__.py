"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.const import ATTR_ENTITY_ID, CONF_EXCLUDE, Platform
from homeassistant.core import callback
from homeassistant.helpers import entity_registry as er

from .const import CONF_TARGET
from .counter import Counter

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import CALLBACK_TYPE, Event, HomeAssistant

PLATFORMS = [Platform.BINARY_SENSOR, Platform.SENSOR]

type CountConfigEntry = ConfigEntry[Counter]


async def async_setup_entry(hass: HomeAssistant, entry: CountConfigEntry) -> bool:
    """Set up from a config entry."""
    counter = Counter(hass, entry)
    entry.runtime_data = counter
    entry.async_on_unload(counter.async_start())
    entry.async_on_unload(_async_follow_renames(hass, entry))

    # Listening before the platforms are set up: a rename saved to the
    # options in between still reloads the entry.
    entry.async_on_unload(entry.add_update_listener(_async_options_changed))
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    return True


def _renamed_in(
    selection: dict[str, Any], old_entity_id: str, new_entity_id: str
) -> dict[str, Any] | None:
    """Return the selection with the entity renamed, or None when it is not in it.

    Picked, and left out with "Exclude target", both name entities by ID.
    """
    changed = False
    selection = dict(selection)

    picked = selection.get(ATTR_ENTITY_ID) or []
    if isinstance(picked, str):
        picked = [picked]
    if old_entity_id in picked:
        selection[ATTR_ENTITY_ID] = [
            new_entity_id if entity_id == old_entity_id else entity_id
            for entity_id in picked
        ]
        changed = True

    if isinstance(exclude := selection.get(CONF_EXCLUDE), dict) and (
        renamed := _renamed_in(exclude, old_entity_id, new_entity_id)
    ):
        selection[CONF_EXCLUDE] = renamed
        changed = True

    return selection if changed else None


@callback
def _async_follow_renames(
    hass: HomeAssistant, entry: CountConfigEntry
) -> CALLBACK_TYPE:
    """Keep the entities picked by hand picked, when they get a new entity ID.

    Areas, floors, labels and devices do not need this: they are IDs that a
    rename does not touch.
    """

    @callback
    def _async_renamed(event: Event[er.EventEntityRegistryUpdatedData]) -> None:
        target = _renamed_in(
            entry.options.get(CONF_TARGET) or {},
            event.data["old_entity_id"],
            event.data["entity_id"],
        )
        if target is None:
            return

        hass.config_entries.async_update_entry(
            entry, options={**entry.options, CONF_TARGET: target}
        )

    @callback
    def _async_is_rename(event_data: er.EventEntityRegistryUpdatedData) -> bool:
        return event_data["action"] == "update" and "old_entity_id" in event_data

    return hass.bus.async_listen(
        er.EVENT_ENTITY_REGISTRY_UPDATED, _async_renamed, event_filter=_async_is_rename
    )


async def _async_options_changed(hass: HomeAssistant, entry: CountConfigEntry) -> None:
    """Start over with what was changed."""
    await hass.config_entries.async_reload(entry.entry_id)


async def async_unload_entry(hass: HomeAssistant, entry: CountConfigEntry) -> bool:
    """Unload a config entry."""
    return await hass.config_entries.async_unload_platforms(entry, PLATFORMS)
