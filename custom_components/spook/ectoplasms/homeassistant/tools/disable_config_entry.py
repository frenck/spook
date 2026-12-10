"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.config_entries import SOURCE_SYSTEM
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....const import DOMAIN as SPOOK_DOMAIN
from ....llm_tools.base import AbstractSpookTool, ToolGroup, error
from ....llm_tools.config_entries import (
    ENTRY_ID_FIELD,
    async_set_disabled,
    find_entry,
    ignored_refusal,
    unknown_entry,
)
from ....ui_helpers.writing import writing
from ....usage.registry_removing import (
    CONFIRM_FIELDS,
    async_entry_disabling,
    entry_row,
    last_entry_notes,
)

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext

_NOTHING = "Nothing was disabled."


def _refusal(entry: ConfigEntry) -> str | None:
    """Return why this entry may not be disabled, None if it may.

    What the UI has no Disable for, and what is off already.
    """
    if (refusal := ignored_refusal(entry, _NOTHING)) is not None:
        return refusal

    if entry.source == SOURCE_SYSTEM:
        return (
            f"{entry.title} ({entry.domain}) is a config entry Home Assistant "
            f"set up for itself. The UI has no Disable for it. {_NOTHING}"
        )

    # Disabling Spook unloads these tools in the middle of the call.
    if entry.domain == SPOOK_DOMAIN:
        return (
            "This is Spook itself, and these tools go with it. Disable it in "
            f"Settings, Devices & services. {_NOTHING}"
        )

    if entry.disabled_by is not None:
        return (
            f"{entry.title} ({entry.domain}) is disabled already, by "
            f"{entry.disabled_by.value}. {_NOTHING}"
        )
    return None


def _after(places: int) -> str:
    """Return what the places that use it see now, and how to undo it."""
    undo = "spook__enable_config_entry switches it back on."
    if not places:
        return f"Nothing Spook reads used any of it. {undo}"

    used = "1 place uses" if places == 1 else f"{places} places use"
    return (
        f"{used} what is disabled now, and finds it gone until it is "
        f"enabled again. {undo}"
    )


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Disable one config entry, after showing what goes off and what uses it."""

    domain = DOMAIN
    name = "spook__disable_config_entry"
    group = ToolGroup.REPAIRS_AND_IDEAS
    icon = "spook:puzzle-off"
    title = "Disable an integration entry"
    description = (
        "Disable one config entry of an integration, like Disable in its "
        "menu under Settings, Devices & services: it unloads, and its devices "
        "and entities are disabled with it until it is enabled again. Use "
        "it when someone wants to turn off, pause or stop an integration "
        "without removing it. To remove it for good, use "
        "spook__remove_config_entry instead. Two "
        "steps: without confirm it changes nothing, and returns the entry, "
        "its enabled devices and entities, the automations, scripts, scenes, "
        "dashboards and helpers Spook found using them, any dashboard it "
        "could not read, and whether it is the last entry of its integration "
        "in use, with a confirm token. Show that to the person. Only after "
        "they agree, call again with confirm set to that token. It refuses "
        "when anything in the list changed since. Refuses what the UI has no "
        "Disable for, like an entry Home Assistant set up itself, and an "
        "ignored discovery. spook__enable_config_entry undoes it."
    )
    prompt_hint = (
        "Before disabling an integration entry, call "
        "spook__disable_config_entry without confirm and show the person "
        "what goes off and what uses it."
    )
    # Everything of the entry stops until it is enabled again: for an
    # integration the house runs on, that is the whole house.
    annotations = ToolAnnotations(
        read_only=False, destructive=True, idempotent=True, open_world=False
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
        """List what goes off, or disable the entry once that is confirmed."""
        entry_id = args["entry_id"].strip()
        confirm: str | None = args.get("confirm")
        limit: int = args["limit"]

        # The lock the removing tools hold, so the entry does not go while
        # it is switched off.
        async with writing(hass):
            # Looked up and worked out again on the confirming call: what
            # the person agreed to may have changed in between.
            if (entry := find_entry(hass, entry_id)) is None:
                return error(unknown_entry(entry_id, _NOTHING))
            if (refusal := _refusal(entry)) is not None:
                return error(refusal)

            disabling = await async_entry_disabling(hass, entry)

            # Part of the token: whether it is the last entry in use, and
            # what needs it, are warnings the person agreed to as well.
            notes = last_entry_notes(hass, entry)
            described = {"config_entry": entry_row(entry), **notes}
            token = disabling.token("disable_config_entry", entry.entry_id, notes)

            if confirm is None:
                return ToolResult(
                    data={
                        "action": "nothing_disabled",
                        **described,
                        **disabling.preview(
                            token,
                            limit,
                            "Show the person the entry, what goes off and "
                            "what uses it. Only when they agree, call again "
                            "with confirm set to this confirm token.",
                        ),
                    }
                )

            # The last look, with nothing awaited between it and the
            # switch: a device or an entity can have joined the entry while
            # Spook looked for what uses them.
            if (refusal := disabling.why_not_now(confirm, token, limit)) is not None:
                return error(refusal)

            if isinstance(
                result := await async_set_disabled(hass, entry, disabled=True), str
            ):
                return error(result)

        data: dict[str, Any] = {
            "action": "disabled",
            **described,
            # Its state now, unloaded, not the state the list showed.
            "config_entry": entry_row(entry),
            **disabling.as_dict(limit),
            "next": _after(disabling.broken()),
        }
        if result["require_restart"]:
            data["note"] = (
                f"{entry.domain} did not unload cleanly. Restart Home "
                "Assistant to finish disabling it."
            )
        return ToolResult(data=data)
