"""Spook - Your homie. Which LLM APIs an assistant has selected.

Read the same way by the repair about Spook's tools and by the tool that
checks how assistants are set up: one reader, so the two never disagree on
what an agent has selected.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

from homeassistant.const import CONF_LLM_HASS_API
from homeassistant.loader import IntegrationNotLoaded, async_get_loaded_integration

if TYPE_CHECKING:
    from collections.abc import Iterator, Mapping

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

# Home Assistant's administrator API. Written out, because the constant is
# only there from 2026.11, and Spook's own API with it.
LLM_API_HOME_ASSISTANT = "homeassistant"

# The MCP server can serve every API there is, whatever it has selected.
ALL_LLM_APIS = "all_llm_apis"


@dataclass(frozen=True, slots=True)
class ApiSelection:
    """The APIs selected in one place of a config entry.

    The entry itself, like the MCP server, or one of its subentries, like
    every conversation agent of an AI integration.
    """

    entry: ConfigEntry
    subentry_id: str | None
    name: str
    api_ids: list[str]
    all_apis: bool

    @property
    def place_id(self) -> str:
        """Return the ID of the subentry, or of the entry when it is that."""
        return self.subentry_id or self.entry.entry_id


def selected_api_ids(settings: Mapping[str, Any]) -> list[str]:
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


def integration_name(hass: HomeAssistant, entry: ConfigEntry) -> str:
    """Return the name of the integration an entry belongs to.

    Not the entry's title: the MCP server names its entry after the APIs it
    serves, which would make it read as "Home Assistant".
    """
    try:
        return async_get_loaded_integration(hass, entry.domain).name
    except IntegrationNotLoaded:
        return entry.title


def api_selections(entry: ConfigEntry, entry_name: str) -> Iterator[ApiSelection]:
    """Yield every place of an entry that can select APIs, and what it selected.

    The entry's data and its options, which integrations use both, and each
    subentry by the name it was given. A place that selected nothing is
    yielded too, with no APIs.
    """
    for settings in (entry.data, entry.options):
        yield ApiSelection(
            entry=entry,
            subentry_id=None,
            name=entry_name,
            api_ids=selected_api_ids(settings),
            all_apis=settings.get(ALL_LLM_APIS) is True,
        )

    for subentry_id, subentry in entry.subentries.items():
        yield ApiSelection(
            entry=entry,
            subentry_id=subentry_id,
            name=subentry.title,
            api_ids=selected_api_ids(subentry.data),
            all_apis=subentry.data.get(ALL_LLM_APIS) is True,
        )
