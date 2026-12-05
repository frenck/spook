"""Spook - Your homie."""

from __future__ import annotations

from collections import defaultdict

from homeassistant import loader
from homeassistant.const import EVENT_COMPONENT_LOADED
from homeassistant.helpers import entity_registry as er

from ....const import LOGGER
from ....repairs import LOOK_AT_LEAST_DAILY, AbstractSpookRepair


class SpookRepair(AbstractSpookRepair):
    """Spook repair finds entities of an integration Home Assistant cannot find.

    A custom integration taken out of `custom_components` leaves its
    entities in the entity registry, shown as no longer provided, for good.
    Nothing says so.

    The evidence is the loader, and only the loader: it finds nothing by
    that name. Not a restored state or an unavailable entity: those are
    just as true for a device that is switched off. An entity of a config
    entry is left alone, Home Assistant reports a config entry whose
    integration is missing itself.

    The loader also finds nothing for a custom integration whose version
    Home Assistant blocks, or whose manifest it cannot read. Both log an
    error at every start, and both leave the entities just as orphaned, so
    those are reported too. A custom integration that is there but fails to
    import, or misses a requirement, is found: never reported.

    Home Assistant has started before any repair looks, so the loader has
    read `custom_components` by then. It reads it again only at a restart,
    or when the Marketplace installs something.
    """

    domain = "homeassistant"
    repair = "unknown_integration_entities"
    # An entity registered or removed always brings a look. The loader only
    # changes its mind at a restart, which brings a look of its own, or when
    # the Marketplace installs an integration, which loads once it is set up.
    inspect_events = {EVENT_COMPONENT_LOADED, er.EVENT_ENTITY_REGISTRY_UPDATED}
    # An entity can move to another config entry, or another platform: the
    # Marketplace moves the entities of the custom integration it replaced.
    inspect_entity_registry_fields = frozenset({"config_entry_id", "platform"})
    inspect_interval = LOOK_AT_LEAST_DAILY

    automatically_clean_up_issues = True
    # Filed by integration domain, which is nothing Spook's list holds.
    # Ignoring the repair keeps these entities out, and only these.
    excluded_by_label = None

    async def async_inspect(self) -> None:
        """Trigger an inspection."""
        LOGGER.debug("Spook is inspecting: %s", self.repair)

        # Entities of a config entry are out: the entry says what became of
        # its integration, on the Integrations page.
        entity_ids_by_platform: defaultdict[str, set[str]] = defaultdict(set)
        for entry in self.entity_registry.entities.values():
            if entry.config_entry_id is None:
                entity_ids_by_platform[entry.platform].add(entry.entity_id)

        if not entity_ids_by_platform:
            self.async_found_nothing_to_look_at()
            return

        integrations = await loader.async_get_integrations(
            self.hass, entity_ids_by_platform
        )

        for platform, entity_ids in entity_ids_by_platform.items():
            # Not found, and nothing else. A platform name with a dot in it
            # is no integration name at all, the loader does not even look.
            if not isinstance(integrations.get(platform), loader.IntegrationNotFound):
                continue

            self.async_create_issue(
                issue_id=platform,
                references=entity_ids,
                translation_placeholders={
                    "domain": platform,
                    "entities": "\n".join(
                        f"- `{entity_id}`" for entity_id in sorted(entity_ids)
                    ),
                },
            )
