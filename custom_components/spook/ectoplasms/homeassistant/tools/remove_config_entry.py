"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.config_entries import UnknownEntry
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....llm_tools.base import AbstractSpookTool, ToolGroup, error
from ....llm_tools.config_entries import ENTRY_ID_FIELD, find_entry, unknown_entry
from ....ui_helpers.writing import writing
from ....usage.registry_removing import (
    CONFIRM_FIELDS,
    after_removal,
    async_entry_removal,
    async_remove_entry,
    entry_notes,
    entry_refusal,
    entry_row,
)

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType


async def _async_remove(
    hass: HomeAssistant, entry: ConfigEntry
) -> JsonObjectType | str:
    """Remove the entry, and return what Home Assistant said, or why it failed."""
    try:
        return await async_remove_entry(hass, entry.entry_id)
    except UnknownEntry:
        return f"{entry.title} was removed just now, by somebody else."
    except HomeAssistantError as err:
        return f"{entry.title} could not be removed: {err}"


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Remove one config entry, after showing what goes along and what uses it."""

    domain = DOMAIN
    name = "spook__remove_config_entry"
    group = ToolGroup.REPAIRS_AND_IDEAS
    icon = "mdi:puzzle-remove-outline"
    title = "Remove an integration entry"
    description = (
        "Remove one config entry of an integration, like deleting it in "
        "Settings, Devices & services, with all of its devices and entities. "
        "Use it when someone wants to delete or remove an integration, or one "
        "account or hub of it, with everything it brought. To switch one off "
        "for now, use spook__disable_config_entry. Two steps: without confirm "
        "it removes nothing, and returns the entry, its devices and entities, "
        "the automations, scripts, scenes, dashboards and helpers Spook found "
        "using them, any dashboard it could not read, and whether it is the "
        "last entry of its integration, with a confirm token. Show that to "
        "the person. Only after they agree, call again with confirm set to "
        "that token. It refuses when anything in the list changed since. "
        "Refuses what the UI has no delete for, like an entry Home Assistant "
        "set up itself, and an ignored discovery. config__get_config_entries "
        "gives the entry_id."
    )
    prompt_hint = (
        "Before removing an integration entry, call "
        "spook__remove_config_entry without confirm and show the person "
        "what goes along and what uses it."
    )
    # A removed entry only comes back by setting the integration up again.
    annotations = ToolAnnotations(
        read_only=False, destructive=True, idempotent=False, open_world=False
    )
    parameters = probatio.Schema(
        {
            **ENTRY_ID_FIELD,
            **CONFIRM_FIELDS,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """List what goes along, or remove the entry once that is confirmed."""
        entry_id = args["entry_id"].strip()
        confirm: str | None = args.get("confirm")
        limit: int = args["limit"]

        # The lock the helper tools hold: deleting a helper removes a config
        # entry too, and the two should not remove the same one at once.
        async with writing(hass):
            # Looked up and worked out again on the confirming call: what
            # the person agreed to may have changed in between.
            if (entry := find_entry(hass, entry_id)) is None:
                return error(unknown_entry(entry_id, "Nothing was removed."))
            if (refusal := entry_refusal(entry)) is not None:
                return error(refusal)

            removal = await async_entry_removal(hass, entry)

            # After the places were found, so they are what holds right now.
            # Part of the token: whether it is the last entry, and what
            # needs it, are warnings the person agreed to as well.
            notes = entry_notes(hass, entry)
            described = {"config_entry": entry_row(entry), **notes}
            token = removal.token("config_entry", entry.entry_id, notes)

            if confirm is None:
                return ToolResult(
                    data={
                        "action": "nothing_removed",
                        **described,
                        **removal.preview(
                            token,
                            limit,
                            "Show the person the entry, what goes along and "
                            "what uses it. Only when they agree, call again "
                            "with confirm set to this confirm token.",
                        ),
                    }
                )

            # The last look, with nothing awaited between it and the
            # removal: a device or an entity can have joined the entry
            # while Spook looked for what uses them.
            if (refusal := removal.why_not_now(confirm, token, limit)) is not None:
                return error(refusal)

            if isinstance(result := await _async_remove(hass, entry), str):
                return error(result)

        data: dict[str, Any] = {
            "action": "removed",
            **described,
            **removal.as_dict(limit),
            "broken_references": removal.broken(),
            "next": after_removal(removal.broken()),
        }
        if result.get("require_restart"):
            data["note"] = (
                f"{entry.domain} did not unload cleanly. Restart Home "
                "Assistant to finish removing it."
            )
        return ToolResult(data=data)
