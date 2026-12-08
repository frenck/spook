"""Spook - Your homie."""

from __future__ import annotations

from homeassistant.const import EVENT_COMPONENT_LOADED
from homeassistant.helpers import entity_registry as er

from ....references.entity_filtering import async_get_all_entity_ids
from ....references.entity_suggestions import async_describe_unknown_entities
from ....repairs import LOOK_AT_LEAST_DAILY, AbstractSpookRepair
from ....ui_helpers.sources import async_unknown_min_max_members


class SpookRepair(AbstractSpookRepair):
    """Spook repair finds min/max helpers with members that no longer exist.

    Reads the config entry options directly (a public API). The missing
    members can be pruned, keeping the helper working on the ones that
    remain, so the issue is fixable.
    """

    domain = "homeassistant"
    repair = "min_max_unknown_sources"
    inspect_events = {
        EVENT_COMPONENT_LOADED,
        er.EVENT_ENTITY_REGISTRY_UPDATED,
    }
    # Its own entities, which are never suggested for what it lacks.
    inspect_entity_registry_fields = frozenset({"config_entry_id"})
    inspect_interval = LOOK_AT_LEAST_DAILY
    inspect_config_entry_changed = "min_max"
    # A member can be state-only, a YAML sensor without a unique ID, which
    # arrives long after the helper that reads it, without the entity
    # registry hearing.
    inspect_on_entity_added_or_removed = True
    automatically_clean_up_issues = True
    # By the ID of the config entry every issue is filed under.
    excluded_by_label = "config_entry"

    async def async_inspect(self) -> None:
        """Trigger an inspection."""
        # Worked out once for the round, not once per helper.
        known_entity_ids = async_get_all_entity_ids(self.hass)

        entries = self.hass.config_entries.async_entries("min_max")
        if not entries:
            self.async_found_nothing_to_look_at()

        for entry in entries:
            unknown = async_unknown_min_max_members(
                self.hass, entry, known_entity_ids=known_entity_ids
            )
            if not unknown:
                continue

            sources = await async_describe_unknown_entities(
                self.hass,
                sorted(unknown),
                referenced_by={
                    entity.entity_id
                    for entity in er.async_entries_for_config_entry(
                        self.entity_registry, entry.entry_id
                    )
                },
            )
            self.async_create_issue(
                issue_id=entry.entry_id,
                references=unknown,
                issue_domain=entry.domain,
                is_fixable=True,
                data={
                    "min_max_config_entry_id": entry.entry_id,
                    # What the fix checks again before pruning anything.
                    "min_max_unknown_sources": ",".join(sorted(unknown)),
                    "helper": entry.title,
                    "sources": sources,
                },
                translation_placeholders={
                    "helper": entry.title,
                    "sources": sources,
                },
            )
