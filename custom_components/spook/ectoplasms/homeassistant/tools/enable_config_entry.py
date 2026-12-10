"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....llm_tools.base import AbstractSpookTool, ToolGroup, error
from ....llm_tools.config_entries import (
    ENTRY_ID_FIELD,
    async_set_disabled,
    find_entry,
    ignored_refusal,
    unknown_entry,
)
from ....ui_helpers.writing import writing
from ....usage.registry_removing import entry_row

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext

_NOTHING = "Nothing was enabled."


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Enable one disabled config entry again, and say how it set up."""

    domain = DOMAIN
    name = "spook__enable_config_entry"
    group = ToolGroup.REPAIRS_AND_IDEAS
    icon = "mdi:puzzle-outline"
    title = "Enable an integration entry"
    description = (
        "Enable one disabled config entry of an integration again, like "
        "Enable in its menu under Settings, Devices & services. Use it when "
        "someone wants to turn an integration back on, or re-enable one "
        "that was disabled. It sets up, "
        "and the devices and entities that were disabled along with it come "
        "back. What somebody disabled by hand stays disabled. Returns the "
        "entry with its state after setting up: 'setup_retry' or "
        "'setup_error' means it is enabled, but its integration could not "
        "set it up. config__get_config_entries gives the entry_id, and says "
        "which entries are disabled."
    )
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=True, open_world=False
    )
    parameters = probatio.Schema(ENTRY_ID_FIELD)

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Enable the entry, and return how it set up."""
        entry_id = args["entry_id"].strip()

        # The lock the removing tools hold, so the entry does not go while
        # it is switched on.
        async with writing(hass):
            if (entry := find_entry(hass, entry_id)) is None:
                return error(unknown_entry(entry_id, _NOTHING))
            if (refusal := ignored_refusal(entry, _NOTHING)) is not None:
                return error(refusal)
            if entry.disabled_by is None:
                return error(
                    f"{entry.title} ({entry.domain}) is not disabled, it is "
                    f"{entry.state.value}. config__reload_config_entry sets "
                    f"it up again. {_NOTHING}"
                )

            if isinstance(
                result := await async_set_disabled(hass, entry, disabled=False), str
            ):
                return error(result)

        data: dict[str, Any] = {"action": "enabled", "config_entry": entry_row(entry)}
        if result["require_restart"]:
            data["note"] = (
                f"{entry.domain} did not set up cleanly. Restart Home "
                "Assistant to finish enabling it."
            )
        return ToolResult(data=data)
