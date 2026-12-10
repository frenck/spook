"""Spook - Your homie."""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.config_entries import ConfigEntryState, OperationNotAllowed
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....llm_tools.base import AbstractSpookTool, ToolGroup, error
from ....llm_tools.config_entries import (
    ENTRY_ID_FIELD,
    find_entry,
    ignored_refusal,
    unknown_entry,
)
from ....ui_helpers.writing import writing
from ....usage.registry_removing import entry_row

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

_NOTHING: Final = "Nothing was changed."

#: What the tool takes, and what Home Assistant keeps it as. The switches
#: read the way the system options dialog reads: on is enabled.
_TITLE: Final = "title"
_NEW_ENTITIES: Final = "enable_new_entities"
_POLLING: Final = "enable_polling"


def _settings(entry: ConfigEntry) -> JsonObjectType:
    """Return what the tool changes, as it is now."""
    return {
        _TITLE: entry.title,
        _NEW_ENTITIES: not entry.pref_disable_new_entities,
        _POLLING: not entry.pref_disable_polling,
    }


def _changes(entry: ConfigEntry, args: dict[str, Any]) -> dict[str, Any]:
    """Return what differs from what the entry has, the way Home Assistant takes it."""
    changes: dict[str, Any] = {}
    if _TITLE in args and args[_TITLE] != entry.title:
        changes["title"] = args[_TITLE]
    if _NEW_ENTITIES in args and args[_NEW_ENTITIES] == entry.pref_disable_new_entities:
        changes["pref_disable_new_entities"] = not args[_NEW_ENTITIES]
    if _POLLING in args and args[_POLLING] == entry.pref_disable_polling:
        changes["pref_disable_polling"] = not args[_POLLING]
    return changes


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Rename an integration entry, or change its system options."""

    domain = DOMAIN
    name = "spook__update_config_entry"
    group = ToolGroup.REPAIRS_AND_IDEAS
    icon = "spook:puzzle-cog"
    title = "Change an integration entry"
    description = (
        "Rename one config entry of an integration, or change its system "
        "options, like Rename and System options in its menu under Settings, "
        "Devices & services. Use it when someone wants to rename an "
        "integration entry, stop or start polling it, or keep new entities "
        "from being added enabled; to enable or disable an entry, use "
        "spook__enable_config_entry or spook__disable_config_entry. "
        "enable_new_entities: whether entities the "
        "integration finds later are added enabled. enable_polling: whether "
        "Home Assistant polls it for changes; off, its entities only change "
        "when an automation or a person asks for an update. A change to "
        "polling reloads the entry, as the UI does. Only what is given "
        "changes. Returns the settings before and after. "
        "config__get_config_entries gives the entry_id."
    )
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=True, open_world=False
    )
    parameters = probatio.Schema(
        {
            **ENTRY_ID_FIELD,
            # Stripped in the tool: a Strip here reaches a model as a format
            # no JSON Schema knows.
            probatio.Optional(_TITLE, description="The new name of the entry."): (
                probatio.All(str, probatio.Length(min=1))
            ),
            probatio.Optional(
                _NEW_ENTITIES,
                description="Whether entities found later are added enabled.",
            ): bool,
            probatio.Optional(
                _POLLING, description="Whether Home Assistant polls it for changes."
            ): bool,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Change what was given, and reload when polling changed."""
        entry_id = args["entry_id"].strip()
        if _TITLE in args:
            args[_TITLE] = args[_TITLE].strip()
            if not args[_TITLE]:
                return error(f"A {_TITLE} needs more than spaces. {_NOTHING}")

        # Only the entry is a call that changes nothing, and that is more
        # likely a mistake than a wish.
        if not {_TITLE, _NEW_ENTITIES, _POLLING} & args.keys():
            return error(
                f"Give a {_TITLE}, {_NEW_ENTITIES} or {_POLLING} to change. {_NOTHING}"
            )

        async with writing(hass):
            if (entry := find_entry(hass, entry_id)) is None:
                return error(unknown_entry(entry_id, _NOTHING))
            if (refusal := ignored_refusal(entry, _NOTHING)) is not None:
                return error(refusal)

            before = _settings(entry)
            if not (changes := _changes(entry, args)):
                return ToolResult(
                    data={
                        "action": "unchanged",
                        "config_entry": entry_row(entry),
                        "settings": before,
                    }
                )

            hass.config_entries.async_update_entry(entry, **changes)
            data: dict[str, Any] = {"action": "updated"}

            # Like the system options dialog: an integration reads whether
            # to poll when it sets up, so a loaded one is reloaded for it.
            if (
                "pref_disable_polling" in changes
                and entry.state is ConfigEntryState.LOADED
            ):
                # In a task of its own and shielded, like switching an entry
                # off: a conversation that ends mid reload must not leave
                # the integration half unloaded.
                reload = hass.async_create_task(
                    hass.config_entries.async_reload(entry.entry_id),
                    f"spook reload config entry {entry.entry_id}",
                )
                try:
                    reloaded = await asyncio.shield(reload)
                except OperationNotAllowed:
                    # It does not unload: saved the setting is, but only a
                    # restart has the integration pick it up.
                    reloaded = False
                data["reloaded"] = reloaded
                if not reloaded and entry.state in (
                    ConfigEntryState.LOADED,
                    ConfigEntryState.FAILED_UNLOAD,
                ):
                    data["note"] = (
                        f"{entry.domain} could not unload, so it runs with "
                        "the old polling setting until Home Assistant restarts."
                    )

        return ToolResult(
            data={
                **data,
                "config_entry": entry_row(entry),
                "before": before,
                "after": _settings(entry),
            }
        )
