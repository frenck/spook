# pylint: disable=duplicate-code  # Mirrors the automation one; one shared base is its own change.
"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components import script
from homeassistant.const import (
    EVENT_COMPONENT_LOADED,
    EVENT_SERVICE_REGISTERED,
    EVENT_SERVICE_REMOVED,
)

from ....references.action_extraction import (
    EntityActionDomains,
    async_get_entity_action_domains,
    extract_wrong_domain_targets_from_config,
    format_wrong_domain_targets,
)
from ....references.extraction import config_to_judge
from ....repairs import AbstractSpookEntityComponentUnknownReferencesRepair

if TYPE_CHECKING:
    from typing import Any


class SpookRepair(AbstractSpookEntityComponentUnknownReferencesRepair):
    """Spook repair tries to find entities handed to actions of another kind.

    `input_number.set_value` only acts on `input_number` entities. Handed a
    `number` entity, Home Assistant logs a warning, does nothing, and the
    script carries on as if it worked. Which actions only take their own
    kind is read from what they say about themselves, so it changes as
    integrations load and their actions come and go. A script that failed
    to load is left alone: Home Assistant reports that one itself.
    """

    domain = script.DOMAIN
    repair = "script_wrong_domain_targets"
    inspect_events = {
        EVENT_COMPONENT_LOADED,
        EVENT_SERVICE_REGISTERED,
        EVENT_SERVICE_REMOVED,
    }
    inspect_on_entity_added_or_removed = "script"

    unavailable_entity_class = script.UnavailableScriptEntity
    entity_label = "script"
    reference_label = "targets"
    edit_url_pattern = "/config/script/edit/{unique_id}"

    _actions: EntityActionDomains
    _found: dict[str, set[tuple[str, str]]]

    def _format_references_in(self, entity: Any, references: list[str]) -> str:
        """Return the entities, each with the action it was handed to."""
        found = self._found.get(entity.entity_id, set())
        return format_wrong_domain_targets(
            {
                (entity_id, action)
                for entity_id, action in found
                if entity_id in references
            },
            self._actions,
        )

    async def _async_setup_inspection(self) -> None:
        """Cache which actions only act on their own kind for this inspection cycle."""
        self._actions = await async_get_entity_action_domains(self.hass)
        self._found = {}

    async def _async_compute_unknown_references(self, entity: Any) -> set[str]:
        """Return the entities ``entity`` hands actions that skip them."""
        if not (raw_config := getattr(entity, "raw_config", None)):
            return set()

        found = extract_wrong_domain_targets_from_config(
            config_to_judge(entity, raw_config), self._actions
        )
        self._found[entity.entity_id] = found
        return {entity_id for entity_id, _ in found}
