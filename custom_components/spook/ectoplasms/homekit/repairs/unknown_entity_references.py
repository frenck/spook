"""Spook - Your homie."""

from __future__ import annotations

from typing import Any

import voluptuous as vol

from homeassistant.components.remote import RemoteEntityFeature
from homeassistant.config_entries import SOURCE_IMPORT, ConfigEntry
from homeassistant.const import EVENT_COMPONENT_LOADED
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.entityfilter import FILTER_SCHEMA, EntityFilter

from ....const import LOGGER
from ....references.entity_filtering import (
    async_filter_known_entity_ids,
    async_get_all_entity_ids,
)
from ....references.entity_suggestions import async_describe_unknown_entities
from ....repairs import LOOK_AT_LEAST_DAILY, AbstractSpookRepair

# Spelled out rather than imported: reading a bridge's options is all this
# needs, and importing HomeKit itself pulls in its HomeKit library.
_FILTER = "filter"
_INCLUDE_ENTITIES = "include_entities"
_EXCLUDE_ENTITIES = "exclude_entities"
_ENTITY_CONFIG = "entity_config"
# Every HomeKit setting linking a sensor to an accessory starts with this,
# from the battery to the doorbell. A prefix keeps up with the next one.
_LINKED_PREFIX = "linked_"
_MODE = "mode"
_BRIDGE_MODE = "bridge"
_EXCLUDE_ACCESSORY_MODE = "exclude_accessory_mode"
# What HomeKit wants paired on its own, in accessory mode. A bridge set up
# to leave those out makes no accessory of them.
_ACCESSORY_MODE_DOMAINS = frozenset({"camera", "lock"})
_ACCESSORY_MODE_MEDIA_PLAYERS = frozenset({"projector", "receiver", "tv"})


class SpookRepair(AbstractSpookRepair):
    """Spook repair that finds HomeKit bridges naming entities that are gone.

    HomeKit keeps the entity IDs it was given, and does not follow a rename.
    An included entity renamed or removed drops out of the Home app without a
    word, and an excluded one renamed shows up in it. A sensor linked to an
    accessory, like its battery or doorbell, that is renamed or removed takes
    that part of the accessory with it, with one line in the log at most.
    """

    domain = "homekit"
    repair = "homekit_unknown_entity_references"
    inspect_events = {
        EVENT_COMPONENT_LOADED,
        er.EVENT_ENTITY_REGISTRY_UPDATED,
    }
    inspect_interval = LOOK_AT_LEAST_DAILY
    inspect_config_entry_changed = "homekit"
    inspect_on_entity_added_or_removed = True
    # HomeKit makes no accessory of a disabled or hidden entity, or one with
    # a category, so changing any of those changes which links count.
    inspect_entity_registry_fields = frozenset(
        {"disabled_by", "entity_category", "hidden_by"}
    )

    automatically_clean_up_issues = True
    # By the ID of the config entry every issue is filed under.
    excluded_by_label = "config_entry"

    async def async_inspect(self) -> None:
        """Trigger a inspection."""
        LOGGER.debug("Spook is inspecting: %s", self.repair)

        known_entity_ids = async_get_all_entity_ids(self.hass)

        # A disabled bridge bridges nothing, so what it names is moot.
        for entry in self.hass.config_entries.async_entries(
            self.domain, include_ignore=False, include_disabled=False
        ):
            unknown_included: set[str] = set()
            unknown_excluded: set[str] = set()
            if isinstance(entity_filter := entry.options.get(_FILTER), dict):
                unknown_included = self._unknown_in(
                    entity_filter.get(_INCLUDE_ENTITIES), known_entity_ids
                )
                unknown_excluded = self._unknown_in(
                    entity_filter.get(_EXCLUDE_ENTITIES), known_entity_ids
                )

            unknown_linked = self._unknown_linked(
                entry,
                entity_filter,
                known_entity_ids,
            )
            if not unknown_included and not unknown_excluded and not unknown_linked:
                continue

            descriptions = []
            if unknown_included:
                descriptions.append(
                    await async_describe_unknown_entities(
                        self.hass, sorted(unknown_included)
                    )
                )
            if unknown_excluded:
                descriptions.append(
                    await async_describe_unknown_entities(
                        self.hass, sorted(unknown_excluded), note="excluded"
                    )
                )
            for accessory, linked in sorted(unknown_linked.items()):
                descriptions.append(
                    await async_describe_unknown_entities(
                        self.hass, sorted(linked), note=f"linked to `{accessory}`"
                    )
                )

            # A bridge from YAML takes its options from there, and HomeKit's
            # own options flow turns it away.
            self.async_create_issue(
                issue_id=entry.entry_id,
                translation_key=(
                    f"{self.repair}_yaml"
                    if entry.source == SOURCE_IMPORT
                    else self.repair
                ),
                # Excluded ones carry their role along. Moving an entity from
                # one list to the other turns the warning around, and an
                # "ignore" given to the one is no answer to the other.
                # Linked ones carry theirs too, with the accessory: a sensor
                # missing from an accessory is not the same finding as one
                # missing from the bridge, or from another accessory.
                references=unknown_included
                | {f"excluded:{entity_id}" for entity_id in unknown_excluded}
                | {
                    f"linked:{accessory}:{entity_id}"
                    for accessory, linked in unknown_linked.items()
                    for entity_id in linked
                },
                translation_placeholders={
                    "bridge": entry.title,
                    "entities": "\n".join(descriptions),
                },
            )
            LOGGER.debug(
                "Spook found unknown entities in HomeKit bridge %s "
                "and created an issue for it; Entities: %s",
                entry.title,
                ", ".join(
                    sorted(
                        unknown_included.union(
                            unknown_excluded, *unknown_linked.values()
                        )
                    )
                ),
            )

    def _unknown_in(self, entity_ids: Any, known_entity_ids: set[str]) -> set[str]:
        """Return the entity IDs in a filter list that are unknown."""
        if not isinstance(entity_ids, list):
            return set()

        return async_filter_known_entity_ids(
            self.hass,
            entity_ids={item for item in entity_ids if isinstance(item, str)},
            known_entity_ids=known_entity_ids,
        )

    def _unknown_linked(
        self, entry: ConfigEntry, entity_filter: Any, known_entity_ids: set[str]
    ) -> dict[str, set[str]]:
        """Return the unknown linked sensors, by the accessory they belong to."""
        entity_config = entry.options.get(_ENTITY_CONFIG)
        if not isinstance(entity_config, dict):
            return {}

        try:
            bridged = FILTER_SCHEMA(entity_filter or {})
        except vol.Invalid:
            # HomeKit itself refuses to start on a filter it cannot read.
            return {}

        unknown_linked: dict[str, set[str]] = {}
        for accessory, settings in entity_config.items():
            # An accessory that is gone itself has nothing left to lose, and
            # one the bridge leaves out is no accessory at all.
            if (
                accessory not in known_entity_ids
                or not isinstance(settings, dict)
                or not self._is_bridged(entry, accessory, bridged)
            ):
                continue

            linked = {
                value
                for key, value in settings.items()
                if key.startswith(_LINKED_PREFIX) and isinstance(value, str)
            }
            if unknown := async_filter_known_entity_ids(
                self.hass, entity_ids=linked, known_entity_ids=known_entity_ids
            ):
                unknown_linked[accessory] = unknown

        return unknown_linked

    def _is_bridged(
        self, entry: ConfigEntry, entity_id: str, bridged: EntityFilter
    ) -> bool:
        """Return whether HomeKit makes an accessory of this entity.

        The way HomeKit picks them: what its filter lets through, minus the
        hidden entities and the ones with a category, unless the filter
        names them one by one. A disabled entity has no state, and HomeKit
        only goes over states. One that is only waiting for its integration
        to load still counts: it is back in a moment, with its old links.
        """
        if not bridged(entity_id):
            return False

        registry_entry = er.async_get(self.hass).async_get(entity_id)
        if registry_entry is not None and registry_entry.disabled_by is not None:
            return False

        if self._left_out_for_accessory_mode(entry, entity_id):
            return False

        return (
            registry_entry is None
            or (
                registry_entry.entity_category is None
                and registry_entry.hidden_by is None
            )
            or bridged.explicitly_included(entity_id)
        )

    def _left_out_for_accessory_mode(self, entry: ConfigEntry, entity_id: str) -> bool:
        """Return whether a bridge leaves this out, as one for accessory mode.

        Only a bridge set up to leave those out does. A camera or a lock
        always is one. A media player or a remote only by what its state
        says, so one without a state yet still counts.
        """
        if entry.options.get(_MODE, _BRIDGE_MODE) != _BRIDGE_MODE or not entry.data.get(
            _EXCLUDE_ACCESSORY_MODE
        ):
            return False

        domain = entity_id.partition(".")[0]
        if domain in _ACCESSORY_MODE_DOMAINS:
            return True

        if (state := self.hass.states.get(entity_id)) is None:
            return False
        if domain == "media_player":
            return state.attributes.get("device_class") in _ACCESSORY_MODE_MEDIA_PLAYERS
        if domain == "remote":
            features = state.attributes.get("supported_features", 0)
            return bool(features & RemoteEntityFeature.ACTIVITY)
        return False
