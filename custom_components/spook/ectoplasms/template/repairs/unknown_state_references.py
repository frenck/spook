# pylint: disable=duplicate-code  # Mirrors unknown_attribute_references by design.
"""Spook - Your homie."""

from __future__ import annotations

import asyncio
from datetime import timedelta
from typing import TYPE_CHECKING

from homeassistant.components.template.const import CONF_ATTRIBUTES
from homeassistant.const import EVENT_COMPONENT_LOADED
from homeassistant.core import callback
from homeassistant.helpers import entity_registry as er

from ....configuration_cache import read_once
from ....const import LOGGER
from ....entity_filtering import async_name_helper_in_the_registry
from ....reference_extraction import (
    NamedReferences,
    blueprint_config_to_judge,
    extract_state_references_from_config,
)
from ....repairs import (
    STATE_FINDING_LINE,
    AbstractSpookRepair,
    UnknownName,
    async_unknown_states_and_values,
    awaited_states,
    finding_reference,
    format_finding,
)
from ....state_checking import async_listen_for_awaited_states
from ...spook.triggers.state_changed import (
    WATCHED_ENTITY_REGISTRY_FIELDS,
    async_watched_entity_ids,
)
from ..configuration import (
    EVENT_TEMPLATE_RELOADED,
    YamlTemplateEntity,
    async_get_yaml_template_entities,
    async_is_current,
)

if TYPE_CHECKING:
    from collections.abc import Mapping
    from typing import Any

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

    from ....reference_extraction import AttributeValue
    from ....template_reading import ComparedState

type Pairs = set[tuple[str, str | ComparedState | AttributeValue]]


def _references_in_template_entity(
    config: Mapping[str, Any], *, made_from_blueprint: bool
) -> NamedReferences:
    """Return the states the configuration of a template entity names.

    The attributes it gives its entity are named by whoever writes them. An
    attribute called `condition` next to ones called `entity_id` and `state`
    is not a condition, so only their templates are read.
    """
    config = dict(config)
    attributes = config.pop(CONF_ATTRIBUTES, None)
    if isinstance(attributes, dict):
        attributes = list(attributes.values())
    # Put together for this one reading, so nothing remembers it.
    with read_once():
        # What a blueprint switches off with a template never runs, and
        # whoever uses the blueprint cannot change it anyway. Judged after the
        # attribute names are gone: an attribute called `enabled` is something
        # the entity shows, not a switch.
        return extract_state_references_from_config(
            blueprint_config_to_judge(
                [config, attributes], made_from_blueprint=made_from_blueprint
            )
        )


class SpookRepair(AbstractSpookRepair):
    """Spook repair finds unknown states used in template entities.

    A template helper made in the UI keeps its templates and actions in the
    options of its config entry. A template entity from the `template:`
    section of the configuration keeps them on the entity, and a trigger
    based one also has the triggers, conditions and actions of its section.
    A template holding an entity to a state it is never in is never true, a
    trigger waiting for one never fires, and a condition checking for one
    never passes. None of them says so. The values of an attribute are
    checked the same way.

    What an entity can be in is only known at runtime, and the last place to
    look is the recorder. So, like the automation and script repairs: not
    right at the start, when the recorder has its hands full, and once a day
    for what changes with time alone. The whole round goes to the recorder
    in one go.
    """

    domain = "template"
    repair = "template_unknown_state_references"
    inspect_events = {
        EVENT_COMPONENT_LOADED,
        EVENT_TEMPLATE_RELOADED,
        er.EVENT_ENTITY_REGISTRY_UPDATED,
    }
    inspect_config_entry_changed = "template"
    inspect_on_entity_added_or_removed = True
    automatically_clean_up_issues = True
    # A template from the UI is filed under its config entry, one from YAML
    # under its entity, and each issue says which. Kept out by either.
    excluded_by_label = "config_entry"
    excluded_as_well = frozenset({"entity"})
    first_inspection_delay = timedelta(minutes=10)
    inspect_interval = timedelta(days=1)

    # What Spook's own trigger reads to know what it watches, whether an
    # entity is disabled, which takes its state away, and the entities of a
    # helper, by which the issue says where to find it.
    inspect_entity_registry_fields = WATCHED_ENTITY_REGISTRY_FIELDS | {
        "config_entry_id",
        "disabled_by",
    }

    _named: dict[str, tuple[Mapping[str, Any], NamedReferences]]
    _named_in_yaml: dict[str, tuple[YamlTemplateEntity, NamedReferences]]
    _states_awaited: dict[str, frozenset[str]]

    def __init__(self, hass: HomeAssistant) -> None:
        """Initialize the repair, waiting on nothing yet."""
        super().__init__(hass)
        self._named = {}
        self._named_in_yaml = {}
        self._states_awaited = {}

    async def async_activate(self) -> None:
        """Look again once an entity can be in a state it was reported for."""
        await super().async_activate()
        self._event_subs.add(
            async_listen_for_awaited_states(
                self.hass, lambda: self._states_awaited, self._async_look_again
            )
        )

    @callback
    def _async_look_again(self) -> None:
        """Ask for another look."""
        self.inspect_debouncer.async_schedule_call()

    @callback
    def _await_states(self, unknown: set[UnknownName]) -> None:
        """Wait on the states this round reported, and on nothing else.

        Replaced every round, so what is fixed or gone is no longer waited on.
        """
        self._states_awaited = awaited_states(unknown)

    def _references_in(self, entry: ConfigEntry) -> NamedReferences:
        """Return the states the options of a helper name, and of which entities.

        Read once per set of options, remembered against the options
        themselves: changing a helper hands its entry new ones.
        """
        options = entry.options
        named = self._named.get(entry.entry_id)
        if named is None or named[0] is not options:
            named = (
                options,
                _references_in_template_entity(options, made_from_blueprint=False),
            )
        self._named[entry.entry_id] = named
        return named[1]

    def _references_in_yaml(
        self, template_entity: YamlTemplateEntity
    ) -> NamedReferences:
        """Return the states a template entity from YAML names, and of which entities.

        Read once per configuration, remembered against what it was read
        from: a reload hands every template entity a new one.
        """
        named = self._named_in_yaml.get(template_entity.entity_id)
        if named is None or not named[0].is_read_from(template_entity):
            named = (
                template_entity,
                _references_in_template_entity(
                    template_entity.config,
                    made_from_blueprint=template_entity.made_from_blueprint,
                ),
            )
        self._named_in_yaml[template_entity.entity_id] = named
        return named[1]

    def _pairs_in(self, references: NamedReferences) -> Pairs:
        """Return the (entity ID, state or attribute value) pairs named.

        Resolved every round rather than remembered: what a registry ID stands
        for moves when the entity is renamed, and so does what Spook's own
        trigger in a wait for a trigger watches.
        """
        pairs = {
            (entity_id, name)
            for reference, name in references.pairs
            if (
                entity_id := er.async_resolve_entity_id(self.entity_registry, reference)
            )
        }
        for trigger_config, name in references.followed:
            pairs.update(
                (entity_id, name)
                for entity_id in async_watched_entity_ids(self.hass, trigger_config)
            )
        return pairs

    async def async_inspect(self) -> None:
        """Trigger an inspection.

        Nothing goes into ``possible_issue_ids``: an issue is keyed to its
        findings, and what this repair left behind is read back out of the
        registry instead.
        """
        LOGGER.debug("Spook is inspecting: %s", self.repair)

        named: dict[str, tuple[ConfigEntry, Mapping[str, Any], Pairs]] = {}
        for entry in self.hass.config_entries.async_entries(self.domain):
            # Reading the options is CPU-bound, and a helper with actions can
            # be big: the event loop gets a turn after each.
            await asyncio.sleep(0)
            named[entry.entry_id] = (
                entry,
                entry.options,
                self._pairs_in(self._references_in(entry)),
            )

        named_in_yaml: dict[str, tuple[YamlTemplateEntity, Pairs]] = {}
        for template_entity in async_get_yaml_template_entities(self.hass):
            await asyncio.sleep(0)
            named_in_yaml[template_entity.entity_id] = (
                template_entity,
                self._pairs_in(self._references_in_yaml(template_entity)),
            )

        # Whatever is gone is forgotten.
        self._named = {
            entry_id: remembered
            for entry_id, remembered in self._named.items()
            if entry_id in named
        }
        self._named_in_yaml = {
            entity_id: remembered
            for entity_id, remembered in self._named_in_yaml.items()
            if entity_id in named_in_yaml
        }

        unknown = await async_unknown_states_and_values(
            self.hass,
            {
                pair
                for pairs in (
                    *(pairs for _, _, pairs in named.values()),
                    *(pairs for _, pairs in named_in_yaml.values()),
                )
                for pair in pairs
            },
            found_states=self._await_states,
        )
        by_pair = {(finding.entity_id, finding.name): finding for finding in unknown}

        for entry, options, pairs in named.values():
            # The recorder was asked in between. A helper removed or changed
            # meanwhile may say something else entirely, and changing it
            # starts another round that looks at that.
            if (
                self.hass.config_entries.async_get_entry(entry.entry_id) is not entry
                or entry.options is not options
            ):
                continue

            if not (findings := _findings(pairs, by_pair)):
                continue

            self.async_create_issue(
                issue_id=entry.entry_id,
                excluded_as="config_entry",
                references=list(findings),
                translation_placeholders={
                    "states": _listed(findings),
                    "helper": entry.title,
                    "entity_id": async_name_helper_in_the_registry(
                        self.hass, entry.entry_id
                    ),
                    "edit": "/config/helpers",
                },
            )

        for template_entity, pairs in named_in_yaml.values():
            # The same goes for a template entity reloaded meanwhile.
            if not async_is_current(self.hass, template_entity):
                continue

            if not (findings := _findings(pairs, by_pair)):
                continue

            self.async_create_issue(
                issue_id=template_entity.entity_id,
                excluded_as="entity",
                references=list(findings),
                # There is no editor for YAML, so the issue says where to look.
                translation_key=f"{self.repair}_yaml",
                translation_placeholders={
                    "states": _listed(findings),
                    "name": template_entity.name,
                    "entity_id": template_entity.entity_id,
                },
            )


def _findings(
    pairs: Pairs,
    by_pair: dict[tuple[str, str | ComparedState | AttributeValue], UnknownName],
) -> dict[str, UnknownName]:
    """Return what of the pairs one template names is unknown, by reference.

    In the order the automation repairs list them. The same state compared
    in two ways is one finding, as it is there.
    """
    found = {finding_reference(*pair): by_pair[pair] for pair in pairs & by_pair.keys()}
    return {reference: found[reference] for reference in sorted(found)}


def _listed(findings: dict[str, UnknownName]) -> str:
    """Return the findings as a list for the issue, read like an automation's."""
    return "\n".join(
        format_finding(finding, STATE_FINDING_LINE) for finding in findings.values()
    )
