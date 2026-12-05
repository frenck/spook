"""Spook - Your homie. What the tools that change helpers share.

Helpers come from three places. The ones made under Settings > Devices &
services > Helpers that have no integration page of their own, like a
toggle or a timer, live in a storage collection: the one Spook's
`<domain>.create` and `<domain>.delete` actions change too. The others,
like a template or a derivative sensor, are config entries of a helper
integration, made and changed by its own config and options flows. And
either kind can come from YAML, which only the YAML can change.

These tools only ever change a helper through what Home Assistant uses for
it itself, so its own checks apply. Kept here rather than in one of the
tools, so none of them imports another.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
from typing import TYPE_CHECKING, Final

import probatio

from homeassistant.core import Context, split_entity_id, valid_entity_id
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import config_validation as cv, entity_registry as er
from homeassistant.helpers.entity_platform import DATA_ENTITY_PLATFORM
from homeassistant.loader import IntegrationNotFound, async_get_integration
from homeassistant.util.hass_dict import HassKey

from .helper_collections import async_get_storage_collection
from .llm_tools import error
from .usage_finding import async_find_usages

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext, ToolResult
    from homeassistant.util.json import JsonObjectType

# The helpers that live in a storage collection, each with Spook's create
# and delete actions on top. Persons and tags are no helpers, but are kept
# and changed the same way, so these tools take them too.
UI_HELPER_DOMAINS: Final = (
    "counter",
    "input_boolean",
    "input_button",
    "input_datetime",
    "input_number",
    "input_select",
    "input_text",
    "person",
    "schedule",
    "tag",
    "timer",
)

# Where a helper comes from, by the name a model reads.
UI: Final = "ui"
CONFIG_ENTRY: Final = "config_entry"
YAML: Final = "yaml"

_WRITING: HassKey[asyncio.Lock] = HassKey("spook_helper_writing")

ENTITY_ID_DESCRIPTION = (
    "The helper, by the entity ID of one of its entities, like "
    "'input_boolean.guest_mode' or 'sensor.outside_average'."
)


@dataclass(frozen=True, slots=True)
class Helper:
    """One helper that can be changed, and how."""

    entity_id: str
    #: The integration the helper belongs to, like `timer` or `template`.
    integration: str
    source: str
    #: The ID the storage collection keeps a UI helper by.
    item_id: str | None = None
    entry: ConfigEntry | None = None

    def entity_ids(self, hass: HomeAssistant) -> list[str]:
        """Return every entity of this helper.

        A config entry can hold more than one, and they all go with it.
        """
        if self.entry is None:
            return [self.entity_id]

        entries = er.async_entries_for_config_entry(
            er.async_get(hass), self.entry.entry_id
        )
        return sorted(entry.entity_id for entry in entries) or [self.entity_id]

    def as_dict(self, hass: HomeAssistant) -> JsonObjectType:
        """Return the helper the way a tool hands it over."""
        helper: JsonObjectType = {
            "helper": self.integration,
            "source": self.source,
            "entity_ids": list(self.entity_ids(hass)),
        }
        if self.item_id is not None:
            helper["collection_id"] = self.item_id
        if self.entry is not None:
            helper["config_entry_id"] = self.entry.entry_id
            helper["title"] = self.entry.title
        return helper


def writing(hass: HomeAssistant) -> asyncio.Lock:
    """Return the lock the helper tools hold while they look and write.

    What a helper is gets looked up again under it, right before the
    change, so a helper deleted in the UI meanwhile is not written to.
    """
    return hass.data.setdefault(_WRITING, asyncio.Lock())


def caller(llm_context: LLMContext) -> Context:
    """Return the context to act in, as the person who asked.

    Spook's actions check for an administrator themselves, and Home
    Assistant's logbook says who did it.
    """
    user_id = llm_context.context.user_id if llm_context.context else None
    return Context(user_id=user_id)


async def async_is_helper_integration(hass: HomeAssistant, domain: str) -> bool:
    """Return whether the integration says of itself it is a helper."""
    try:
        integration = await async_get_integration(hass, domain)
    except IntegrationNotFound:
        return False
    return integration.integration_type == "helper"


def action_fields(hass: HomeAssistant, domain: str, action: str) -> list[object]:
    """Return the fields of one of Spook's helper actions, as a form shows them.

    One field at a time: a validator that has no form to show, like the slug
    of an entity ID, would otherwise take the whole list down with it. That
    one is still named, with whether it is required.
    """
    service = hass.services.async_services_for_domain(domain).get(action)
    if service is None or not isinstance(service.schema, probatio.Schema):
        return []

    fields: list[object] = []
    for marker, validator in service.schema.schema.items():
        try:
            fields.extend(
                probatio.to_field_list(
                    probatio.Schema({marker: validator}),
                    custom_serializer=cv.custom_serializer,
                )
            )
        except ValueError:
            fields.append(
                {
                    "name": str(marker),
                    "required": isinstance(marker, probatio.Required),
                }
            )
    return fields


def _yaml_refusal(entity_id: str, integration: str) -> ToolResult:
    """Return why a helper from YAML is left alone, and where it is."""
    if integration in UI_HELPER_DOMAINS:
        where = f"under '{integration}:' in configuration.yaml or in a package"
    else:
        where = (
            f"in the YAML of the {integration} integration, in "
            "configuration.yaml or a file or package it includes"
        )
    return error(
        f"{entity_id} is set up in YAML, {where}. Home Assistant does not "
        "keep which file. Only the YAML can change or remove it, and a "
        "reload or restart then picks that up. Nothing was changed."
    )


def _yaml_platform(hass: HomeAssistant, entity_id: str) -> str | None:
    """Return the integration that runs an entity without a config entry.

    An entity from YAML without a unique ID is not in the entity registry,
    so the running platforms are the only ones that know where it is from.
    """
    for platforms in hass.data.get(DATA_ENTITY_PLATFORM, {}).values():
        for platform in platforms:
            if platform.config_entry is None and entity_id in platform.entities:
                return platform.platform_name
    return None


async def async_lookup(hass: HomeAssistant, entity_id: str) -> Helper | ToolResult:
    """Return the helper an entity belongs to, or why it cannot be changed."""
    entity_id = entity_id.strip().lower()
    if not valid_entity_id(entity_id):
        return error(f"{entity_id!r} is not an entity ID. {ENTITY_ID_DESCRIPTION}")

    registry_entry = er.async_get(hass).async_get(entity_id)

    # Made with a config flow: the entry is what is changed and removed.
    if registry_entry is not None and registry_entry.config_entry_id is not None:
        return await _async_config_entry_lookup(hass, entity_id, registry_entry)

    if (domain := split_entity_id(entity_id)[0]) in UI_HELPER_DOMAINS:
        return _ui_lookup(hass, entity_id, domain, registry_entry)

    return await _async_yaml_lookup(hass, entity_id, registry_entry)


async def _async_config_entry_lookup(
    hass: HomeAssistant, entity_id: str, registry_entry: er.RegistryEntry
) -> Helper | ToolResult:
    """Return the helper behind a config entry, if it is one of a helper."""
    entry = hass.config_entries.async_get_entry(registry_entry.config_entry_id or "")
    if entry is None:
        return _not_a_helper(entity_id, registry_entry.platform)
    if not await async_is_helper_integration(hass, entry.domain):
        return _not_a_helper(entity_id, entry.domain)
    return Helper(entity_id, entry.domain, CONFIG_ENTRY, entry=entry)


def _ui_lookup(
    hass: HomeAssistant,
    entity_id: str,
    domain: str,
    registry_entry: er.RegistryEntry | None,
) -> Helper | ToolResult:
    """Return the UI helper in its storage collection, or where it is instead."""
    try:
        stored = async_get_storage_collection(hass, domain).data
    except HomeAssistantError as err:
        return error(f"Could not look at the {domain} helpers: {err}")

    # The registry, not the running entities: a disabled helper is not
    # running, but it is still there, the same rule as Spook's delete.
    if (
        registry_entry is not None
        and registry_entry.platform == domain
        and registry_entry.unique_id in stored
    ):
        return Helper(entity_id, domain, UI, item_id=registry_entry.unique_id)

    if registry_entry is None and hass.states.get(entity_id) is None:
        return _unknown(entity_id)

    return _yaml_refusal(entity_id, domain)


async def _async_yaml_lookup(
    hass: HomeAssistant, entity_id: str, registry_entry: er.RegistryEntry | None
) -> ToolResult:
    """Return why an entity without a config entry is not changed here."""
    integration = (
        registry_entry.platform
        if registry_entry is not None
        else _yaml_platform(hass, entity_id)
    )
    if integration is None:
        return _unknown(entity_id)
    if not await async_is_helper_integration(hass, integration):
        return _not_a_helper(entity_id, integration)
    return _yaml_refusal(entity_id, integration)


def _unknown(entity_id: str) -> ToolResult:
    """Return that there is nothing by this entity ID."""
    return error(
        f"There is no helper {entity_id}. Home Assistant has no entity by "
        "that ID, so nothing was changed."
    )


def _not_a_helper(entity_id: str, integration: str) -> ToolResult:
    """Return that an entity is not one of a helper."""
    return error(
        f"{entity_id} comes from the {integration} integration, which is "
        "not a helper. These tools only change helpers. Nothing was changed."
    )


async def async_used_by(
    hass: HomeAssistant,
    entity_ids: list[str],
    *,
    unreadable_dashboards: set[str] | None = None,
) -> list[dict[str, str]]:
    """Return what uses any of these entities, the way spook__find_usages does.

    Given `unreadable_dashboards`, the URL path of a dashboard that would not
    load goes in it, so whoever asked can say it was not read.
    """
    used_by: dict[tuple[str, str, str], dict[str, str]] = {}
    for entity_id in entity_ids:
        for usage in await async_find_usages(
            hass, entity_id, ("entity",), unreadable_dashboards=unreadable_dashboards
        ):
            used_by.setdefault(
                (usage.kind, usage.id, entity_id),
                {**usage.as_dict(), "uses": entity_id},
            )
    return list(used_by.values())
