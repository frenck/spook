"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.helpers import llm

from ....const import DOMAIN, LLM_API_ID, LOGGER
from ....llm_tools.api_selection import (
    LLM_API_HOME_ASSISTANT,
    api_selections,
    integration_name,
)
from ....repairs import AbstractSpookRepair

if TYPE_CHECKING:
    from collections.abc import Iterator

    from homeassistant.config_entries import ConfigEntry


def _without_spook(entry: ConfigEntry, entry_name: str) -> Iterator[tuple[str, str]]:
    """Yield the ID and name of what selected the administrator API only.

    The entry itself, like the MCP server, and each of its subentries, like
    every conversation agent of an AI integration, by the name it was given.
    """
    for selection in api_selections(entry, entry_name):
        if selection.all_apis:
            continue

        selected = selection.api_ids
        if LLM_API_HOME_ASSISTANT in selected and LLM_API_ID not in selected:
            yield selection.place_id, selection.name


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

            name = integration_name(self.hass, entry)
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
