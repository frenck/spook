"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.config_entries import SOURCE_IGNORE, UnknownEntry
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....llm_tools.base import AbstractSpookTool, ToolGroup, error
from ....llm_tools.config_entries import find_entry, unknown_entry
from ....ui_helpers.writing import writing
from ....usage.registry_removing import async_remove_entry

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext

_NOTHING: Final = "Nothing was changed."


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Stop ignoring a discovery, so Home Assistant can offer it again."""

    domain = DOMAIN
    name = "spook__unignore_discovery"
    group = ToolGroup.REPAIRS_AND_IDEAS
    icon = "mdi:radar"
    title = "Stop ignoring a discovery"
    description = (
        "Stop ignoring a discovered device or service, like Stop ignoring "
        "under the ignored integrations in Settings, Devices & services. Use "
        "it when someone wants an ignored device or integration back, or to "
        "un-ignore something; when they only ask why a discovered device no "
        "longer shows up, find its ignored entry first and ask. To ignore "
        "one, use spook__ignore_discovery. It "
        "removes the ignored entry, so Home Assistant can offer the device "
        "again once it finds it: right away when it knows where it found it, "
        "otherwise the next time it sees it. config__get_config_entries "
        "lists ignored entries with source 'ignore', and gives the entry_id."
    )
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=False, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "entry_id",
                description=(
                    "The entry_id of the ignored entry, the short one "
                    "config__get_config_entries gives or the full one."
                ),
            ): probatio.All(str, probatio.Length(min=1)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Remove the ignored entry, the way the UI stops ignoring."""
        entry_id = args["entry_id"].strip()

        async with writing(hass):
            if (entry := find_entry(hass, entry_id)) is None:
                return error(unknown_entry(entry_id, _NOTHING))

            # Removing an entry in use is another thing entirely, with a
            # tool of its own that shows what goes first.
            if entry.source != SOURCE_IGNORE:
                return error(
                    f"{entry.title} ({entry.domain}) is not an ignored "
                    "discovery, it is an integration entry. "
                    f"spook__remove_config_entry removes one. {_NOTHING}"
                )

            try:
                await async_remove_entry(hass, entry.entry_id)
            except UnknownEntry:
                return error(f"{entry.title} was removed just now, by somebody else.")
            except HomeAssistantError as err:
                return error(f"{entry.title} could not be removed: {err}")

        # Home Assistant only knows where to look again when the discovery
        # told it, which an entry ignored before it kept that does not.
        found_again = (
            "Home Assistant looks for it again now: when it is still there, "
            "it shows up under Discovered."
            if entry.discovery_keys
            else "It shows up under Discovered again the next time Home "
            "Assistant finds it."
        )
        return ToolResult(
            data={
                "action": "unignored",
                "integration": entry.domain,
                "title": entry.title,
                "next": found_again,
            }
        )
