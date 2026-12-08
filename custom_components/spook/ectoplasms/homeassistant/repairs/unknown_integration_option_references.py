"""Spook - Your homie."""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, Any

from homeassistant.const import (
    EVENT_COMPONENT_LOADED,
    EVENT_SERVICE_REGISTERED,
    EVENT_SERVICE_REMOVED,
)
from homeassistant.core import valid_entity_id
from homeassistant.helpers import entity_registry as er
from homeassistant.loader import Integration, async_get_integrations

from ....const import DOMAIN
from ....references.entity_filtering import (
    async_drop_existing_action_names,
    async_get_all_entity_ids,
    async_is_gone_on_record,
    async_is_ignored_entity_id,
)
from ....references.entity_suggestions import async_describe_unknown_entities
from ....repairs import LOOK_AT_LEAST_DAILY, AbstractSpookRepair
from ....ui_helpers.sources import SOURCE_OPTION_KEYS

if TYPE_CHECKING:
    from collections.abc import Iterator

# Integrations whose options another repair of Spook reads already, and says
# more about: the helpers with a source, groups, min/max, HomeKit, proximity
# and templates. Reading them here too would report the same entity twice.
# Spook's own options are Spook's business.
_READ_ELSEWHERE = frozenset(
    {
        *SOURCE_OPTION_KEYS,
        "bayesian",
        "group",
        "homekit",
        "min_max",
        "proximity",
        "template",
        DOMAIN,
    }
)


def _strings_in(value: Any) -> Iterator[str]:
    """Yield every string in a value of options, however deep it sits.

    Keys too: an integration can keep its settings per entity, keyed by the
    entity ID.
    """
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for key, nested in value.items():
            yield from _strings_in(key)
            yield from _strings_in(nested)
    elif isinstance(value, (list, tuple, set, frozenset)):
        for nested in value:
            yield from _strings_in(nested)


class SpookRepair(AbstractSpookRepair):
    """Spook repair that finds integration options naming entities that are gone.

    Any integration can keep entity IDs in its options, and nothing tells it
    when one is renamed or deleted. Adaptive Lighting keeps on adjusting the
    light it was given, which is not there anymore, and says nothing (#2075,
    #2076).

    Which strings in options are entities is anybody's guess, though. An ID
    that is merely missing can be an entity that is still on its way, or
    something that only looks like one. So only an entity that is gone on
    record is reported: Home Assistant deleted it, or Spook saw it renamed.
    """

    domain = "homeassistant"
    repair = "unknown_integration_option_references"
    inspect_events = {
        EVENT_COMPONENT_LOADED,
        er.EVENT_ENTITY_REGISTRY_UPDATED,
        # An existing action is left alone, so an action coming or going
        # changes the answer.
        EVENT_SERVICE_REGISTERED,
        EVENT_SERVICE_REMOVED,
    }
    inspect_interval = LOOK_AT_LEAST_DAILY
    inspect_config_entry_changed = True
    # An entity taking an ID that was gone makes it not gone, also when only
    # its state arrives, without the entity registry hearing.
    inspect_on_entity_added_or_removed = True

    automatically_clean_up_issues = True
    # By the ID of the config entry every issue is filed under.
    excluded_by_label = "config_entry"

    async def async_inspect(self) -> None:
        """Trigger an inspection."""
        # Worked out once for the round, not once per entry. Only what is
        # not known gets the closer look at the records.
        known_entity_ids = async_get_all_entity_ids(self.hass)

        # Disabled entries are looked at too, like the helpers are: the
        # option is just as stale, and bites the moment it is enabled again.
        entries = [
            entry
            for entry in self.hass.config_entries.async_entries(include_ignore=False)
            if entry.domain not in _READ_ELSEWHERE and entry.options
        ]
        if not entries:
            self.async_found_nothing_to_look_at()

        gone_by_entry = {}
        for entry in entries:
            # Each entry is read in a turn of its own: there can be many, and
            # the options of one can be big.
            await asyncio.sleep(0)

            gone = {
                value
                for value in _strings_in(dict(entry.options))
                if value not in known_entity_ids
                and valid_entity_id(value)
                # A notification is never reported, gone on record or not:
                # it has no state, so naming one points at nothing anyway.
                and not async_is_ignored_entity_id(self.hass, value)
                and async_is_gone_on_record(self.hass, value)
            }
            # An action has the shape of an entity ID too. `notify.phone` in
            # the options can be the action, which still works after an
            # entity with that ID was deleted or renamed.
            gone = async_drop_existing_action_names(self.hass, gone)
            if gone:
                gone_by_entry[entry] = gone

        if not gone_by_entry:
            return

        integrations = await async_get_integrations(
            self.hass, {entry.domain for entry in gone_by_entry}
        )

        for entry, gone in gone_by_entry.items():
            integration = integrations.get(entry.domain)
            # A custom integration that was removed has no name left to ask.
            name = (
                integration.name
                if isinstance(integration, Integration)
                else entry.domain
            )

            # Every one of these is deleted or renamed on record, so each
            # line says which, and a rename says what it became.
            entities = await async_describe_unknown_entities(self.hass, sorted(gone))
            self.async_create_issue(
                issue_id=entry.entry_id,
                references=gone,
                issue_domain=entry.domain,
                translation_placeholders={
                    "title": entry.title,
                    "integration": name,
                    "domain": entry.domain,
                    "entities": entities,
                },
            )
