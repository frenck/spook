# pylint: disable=duplicate-code  # Mirrors unknown_tracked_entities by design.
"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.const import EVENT_COMPONENT_LOADED
from homeassistant.helpers import entity_registry as er

from ....const import LOGGER
from ....references.entity_filtering import (
    async_filter_known_entity_ids,
    async_get_all_entity_ids,
)
from ....references.entity_suggestions import async_describe_unknown_entities
from ....repairs import LOOK_AT_LEAST_DAILY, AbstractSpookRepair

if TYPE_CHECKING:
    from homeassistant.components.proximity.coordinator import (
        ProximityDataUpdateCoordinator,
    )


class SpookRepair(AbstractSpookRepair):
    """Spook repair that tries to find unknown ignored zones used in proximity."""

    domain = "proximity"
    repair = "proximity_unknown_ignored_zones"
    inspect_events = {
        EVENT_COMPONENT_LOADED,
        er.EVENT_ENTITY_REGISTRY_UPDATED,
    }
    inspect_interval = LOOK_AT_LEAST_DAILY
    inspect_config_entry_changed = "proximity"
    # A zone from YAML has no unique ID: it arrives as a state, without
    # the entity registry hearing.
    inspect_on_entity_added_or_removed = "zone"

    automatically_clean_up_issues = True
    # By the ID of the config entry every issue is filed under.
    excluded_by_label = "config_entry"

    async def async_inspect(self) -> None:
        """Trigger a inspection."""
        LOGGER.debug("Spook is inspecting: %s", self.repair)

        known_entity_ids = async_get_all_entity_ids(self.hass)

        # Read off the config entries rather than `hass.data`. Proximity has
        # kept its coordinator on the entry since it became a config entry
        # integration, and only a loaded entry has one at all.
        for entry in self.hass.config_entries.async_loaded_entries(self.domain):
            coordinator: ProximityDataUpdateCoordinator = entry.runtime_data
            if unknown_entities := async_filter_known_entity_ids(
                self.hass,
                entity_ids=coordinator.ignored_zone_ids,
                known_entity_ids=known_entity_ids,
            ):
                self.async_create_issue(
                    issue_id=entry.entry_id,
                    references=unknown_entities,
                    translation_placeholders={
                        "name": coordinator.name,
                        "zones": await async_describe_unknown_entities(
                            self.hass, sorted(unknown_entities)
                        ),
                    },
                )
                LOGGER.debug(
                    "Spook found unknown zones in proximity %s "
                    "and created an issue for it; Zones %s",
                    coordinator.name,
                    ", ".join(unknown_entities),
                )
