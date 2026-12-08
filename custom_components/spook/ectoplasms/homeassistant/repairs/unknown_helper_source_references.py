"""Spook - Your homie."""

from __future__ import annotations

from homeassistant.const import EVENT_COMPONENT_LOADED
from homeassistant.helpers import entity_registry as er

from ....references.entity_filtering import async_get_all_entity_ids
from ....repairs import LOOK_AT_LEAST_DAILY, AbstractSpookRepair
from ....ui_helpers.sources import (
    SOURCE_OPTION_KEYS,
    async_helper_sources,
    async_unknown_helper_sources,
)


class SpookRepair(AbstractSpookRepair):
    """Spook repair that finds helpers referencing unknown source entities.

    Reads config entry options directly (a public API), so it also covers
    helpers whose entity failed to set up, and avoids the private entity
    attributes the per-helper source repairs rely on.
    """

    domain = "homeassistant"
    repair = "unknown_helper_source_references"
    inspect_events = {
        EVENT_COMPONENT_LOADED,
        er.EVENT_ENTITY_REGISTRY_UPDATED,
    }
    inspect_interval = LOOK_AT_LEAST_DAILY
    inspect_config_entry_changed = True
    # A source can be state-only, a YAML sensor without a unique ID, which
    # arrives long after the helper that reads it, without the entity
    # registry hearing.
    inspect_on_entity_added_or_removed = True

    automatically_clean_up_issues = True
    # By the ID of the config entry every issue is filed under.
    excluded_by_label = "config_entry"

    #: Helper domains this repair inspects.
    _inspected_domains = frozenset({*SOURCE_OPTION_KEYS, "bayesian"})

    async def async_inspect(self) -> None:
        """Trigger an inspection."""
        # Worked out once for the round, not once per helper.
        known_entity_ids = async_get_all_entity_ids(self.hass)

        entries = [
            entry
            for entry in self.hass.config_entries.async_entries()
            if entry.domain in self._inspected_domains
        ]
        if not entries:
            self.async_found_nothing_to_look_at()

        for entry in entries:
            unknown = async_unknown_helper_sources(
                self.hass, entry, known_entity_ids=known_entity_ids
            )
            if not unknown:
                continue

            sources = "\n".join(f"- `{source}`" for source in sorted(unknown))
            self.async_create_issue(
                issue_id=entry.entry_id,
                references=unknown,
                issue_domain=entry.domain,
                is_fixable=True,
                data={
                    "helper_config_entry_id": entry.entry_id,
                    # What the fix checks again before removing the helper.
                    "helper_unknown_sources": ",".join(sorted(unknown)),
                    "helper_configured_sources": ",".join(
                        sorted(async_helper_sources(entry))
                    ),
                    "helper": entry.title,
                    "domain": entry.domain,
                    "sources": sources,
                },
                translation_placeholders={
                    "helper": entry.title,
                    "domain": entry.domain,
                    "sources": sources,
                },
            )
