"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.const import CONF_LLM_HASS_API
from homeassistant.helpers import llm
from homeassistant.loader import IntegrationNotLoaded, async_get_loaded_integration

from ....const import DOMAIN, LLM_API_ID, LOGGER
from ....repairs import AbstractSpookRepair

if TYPE_CHECKING:
    from collections.abc import Iterator, Mapping

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

# Home Assistant's administrator API. Written out, because the constant is
# only there from 2026.11, and Spook's own API with it.
LLM_API_HOME_ASSISTANT = "homeassistant"

# The MCP server can serve every API there is, whatever it has selected.
ALL_LLM_APIS = "all_llm_apis"


def _selected_api_ids(settings: Mapping[str, Any]) -> list[str]:
    """Return the APIs selected in the settings of an agent or MCP server.

    Stored as a single ID by entries made before more than one could be
    selected, as a list since.
    """
    selected = settings.get(CONF_LLM_HASS_API)
    if isinstance(selected, str):
        return [selected]
    if isinstance(selected, list):
        return selected
    return []


def _integration_name(hass: HomeAssistant, entry: ConfigEntry) -> str:
    """Return the name of the integration an entry belongs to.

    Not the entry's title: the MCP server names its entry after the APIs it
    serves, which made the issue say "Home Assistant" for the MCP server.
    """
    try:
        return async_get_loaded_integration(hass, entry.domain).name
    except IntegrationNotLoaded:
        return entry.title


def _without_spook(entry: ConfigEntry, entry_name: str) -> Iterator[tuple[str, str]]:
    """Yield the ID and name of what selected the administrator API only.

    The entry itself, like the MCP server, and each of its subentries, like
    every conversation agent of an AI integration, by the name it was given.
    """
    places = [
        (entry.entry_id, entry_name, entry.data),
        (entry.entry_id, entry_name, entry.options),
        *(
            (subentry_id, subentry.title, subentry.data)
            for subentry_id, subentry in entry.subentries.items()
        ),
    ]
    for place_id, name, settings in places:
        if settings.get(ALL_LLM_APIS) is True:
            continue

        selected = _selected_api_ids(settings)
        if LLM_API_HOME_ASSISTANT in selected and LLM_API_ID not in selected:
            yield place_id, name


class SpookRepair(AbstractSpookRepair):
    """Spook repair finds assistants that lost Spook's tools.

    Spook's tools used to come along with Home Assistant's administrator API.
    They are an API of their own now, and a conversation agent or the MCP
    server only hands them out once that one is selected. Only what has the
    administrator API selected, and not Spook's, is reported: that is where
    the tools were before. Whoever never selected the administrator API
    never had Spook's tools, and is left alone.
    """

    domain = DOMAIN
    repair = "spook_tools_not_selected"
    inspect_config_entry_changed = True
    automatically_clean_up_issues = True
    # By the ID of the config entry every issue is filed under.
    excluded_by_label = "config_entry"

    async def async_inspect(self) -> None:
        """Trigger an inspection."""
        LOGGER.debug("Spook is inspecting: %s", self.repair)

        # Spook's API is not there on a Home Assistant that cannot hold it,
        # and then there is nothing to select.
        if not any(api.id == LLM_API_ID for api in llm.async_get_apis(self.hass)):
            self.async_found_nothing_to_look_at()
            return

        for entry in self.hass.config_entries.async_entries():
            if entry.disabled_by is not None:
                continue

            name = _integration_name(self.hass, entry)
            found = dict(_without_spook(entry, name))
            if not found:
                continue

            self.async_create_issue(
                issue_id=entry.entry_id,
                references=sorted(found),
                translation_placeholders={
                    "name": name,
                    "edit": f"/config/integrations/integration/{entry.domain}",
                    "assistants": "\n".join(
                        f"- {name}" for name in sorted(found.values())
                    ),
                },
            )
