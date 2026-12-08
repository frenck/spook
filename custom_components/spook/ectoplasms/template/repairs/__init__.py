"""Spook - Your homie."""

from __future__ import annotations

from abc import ABC, abstractmethod
import asyncio
from functools import partial
from typing import TYPE_CHECKING, Any, Literal, override

from homeassistant.components.template.const import CONF_ATTRIBUTES

from ....base.configuration_cache import read_once
from ....const import LOGGER
from ....issues.exclusions import FINDINGS_KIND_BY_REFERENCE_LABEL
from ....references.entity_filtering import async_name_helper_in_the_registry
from ....references.extraction import (
    async_raw_config_references,
    blueprint_config_to_judge,
    only_in_disabled_steps,
    without_never_rendered,
)
from ....repairs import AbstractSpookRepair
from ..configuration import async_get_yaml_template_entities, async_is_current

if TYPE_CHECKING:
    from collections.abc import Callable, Mapping

    from ....issues.exclusions import FindingsKind


def _readable(config: Mapping[str, Any]) -> list[Any]:
    """Return what of a template's configuration is read for references.

    The attributes it gives its entity are named by whoever writes them. An
    attribute called `area_id` is something the entity shows, not a target,
    so only their values are read. Nor is what is never rendered, like a
    description.
    """
    config = dict(config)
    attributes = config.pop(CONF_ATTRIBUTES, None)
    if isinstance(attributes, dict):
        attributes = list(attributes.values())
    return without_never_rendered([config, attributes])


class AbstractSpookTemplateRepair(AbstractSpookRepair, ABC):
    """Base for the repairs that read what template helpers and entities hold.

    A template helper made in the UI keeps its templates and actions in the
    options of its config entry. A template entity from the `template:`
    section of the configuration keeps them on the entity, and a trigger
    based one also has the triggers, conditions and actions of its section.
    Each gets an issue of its own, listing what was found in it.
    """

    domain = "template"
    inspect_config_entry_changed = "template"
    inspect_on_reload = "template"
    automatically_clean_up_issues = True
    # A template from the UI is filed under its config entry, one from YAML
    # under its entity, and each issue says which. Kept out by either.
    excluded_by_label = "config_entry"
    excluded_as_well = frozenset({"entity"})

    def _listed(self, found: set[str]) -> str:
        """Return what was found as a list for the issue."""
        return "\n".join(f"- `{reference}`" for reference in sorted(found))

    async def _async_report_each(
        self, found_in: Callable[..., set[str]], *, listed_as: str
    ) -> None:
        """Raise an issue for each template helper and entity something is found in.

        ``found_in`` is handed a configuration, and whether a blueprint made
        it, and returns what to report about it. What it finds is listed in
        the issue under ``listed_as``.
        """
        for entry in self.hass.config_entries.async_entries(self.domain):
            # Reading the options is CPU-bound, and a helper with actions can
            # be big: the event loop gets a turn before each.
            await asyncio.sleep(0)

            # A helper removed during that turn is gone. Changed, its new
            # options are what is read next, all in one go.
            if self.hass.config_entries.async_get_entry(entry.entry_id) is not entry:
                continue

            # Put together anew every round, so read without remembering.
            # Remembered, every round would keep another set of readings that
            # no one asks for again, pushing out what the other repairs
            # remembered.
            with read_once():
                found = found_in(entry.options, made_from_blueprint=False)
            if not found:
                continue

            self.async_create_issue(
                issue_id=entry.entry_id,
                excluded_as="config_entry",
                references=sorted(found),
                translation_placeholders={
                    listed_as: self._listed(found),
                    "helper": entry.title,
                    "entity_id": async_name_helper_in_the_registry(
                        self.hass, entry.entry_id
                    ),
                    "edit": "/config/helpers",
                },
            )

        for template_entity in async_get_yaml_template_entities(self.hass):
            await asyncio.sleep(0)

            # A template entity reloaded during that turn may say something
            # else entirely, and the reload starts another round that looks
            # at that.
            if not async_is_current(self.hass, template_entity):
                continue

            with read_once():
                found = found_in(
                    template_entity.config,
                    made_from_blueprint=template_entity.made_from_blueprint,
                )
            if not found:
                continue

            self.async_create_issue(
                issue_id=template_entity.entity_id,
                excluded_as="entity",
                references=sorted(found),
                # There is no editor for YAML, so the issue says where to look.
                translation_key=f"{self.repair}_yaml",
                translation_placeholders={
                    listed_as: self._listed(found),
                    "name": template_entity.name,
                    "entity_id": template_entity.entity_id,
                },
            )


class AbstractSpookTemplateRegistryReferencesRepair(AbstractSpookTemplateRepair, ABC):
    """Base for the repairs that find unknown registry references in templates.

    A template looking up an area, floor, label or device that is not there
    gets nothing, and an action targeting one only logs a warning that does
    not say who asked. Neither shows on the template entity itself.
    """

    #: What is looked for, and what the list in the issue is called.
    kind: Literal["areas", "floors", "labels", "devices"]

    @override
    def _references_kind(self) -> FindingsKind | None:
        """Return the kind it looks for, the way its list is called."""
        return FINDINGS_KIND_BY_REFERENCE_LABEL.get(self.kind)

    @abstractmethod
    def _async_known_ids(self) -> set[str]:
        """Return the IDs of this kind Home Assistant knows."""

    @abstractmethod
    def _async_unknown_ids(self, ids: set[str], known_ids: set[str]) -> set[str]:
        """Return the IDs of this kind that are not known."""

    def _async_references(self, config: Any) -> set[str]:
        """Return what of this kind a configuration names, known or not."""
        return async_raw_config_references(self.hass, config, kind=self.kind)

    def _async_unknown_in(
        self,
        config: Mapping[str, Any],
        *,
        known_ids: set[str],
        made_from_blueprint: bool,
    ) -> set[str]:
        """Return what a template's configuration names that is not there."""
        # What a blueprint switches off with a template never runs, and
        # whoever uses the blueprint cannot change it anyway. Judged after
        # the attribute names are gone: an attribute called `enabled` is
        # something the entity shows, not a switch.
        readable = blueprint_config_to_judge(
            _readable(config), made_from_blueprint=made_from_blueprint
        )
        # A disabled step does nothing, so what only it names is left out.
        # Read the same way, or a template there still counts.
        ids = self._async_references(readable) - only_in_disabled_steps(
            readable, self._async_references
        )
        return self._async_unknown_ids(ids, known_ids)

    async def async_inspect(self) -> None:
        """Trigger an inspection."""
        LOGGER.debug("Spook is inspecting: %s", self.repair)

        await self._async_report_each(
            partial(self._async_unknown_in, known_ids=self._async_known_ids()),
            listed_as=self.kind,
        )
