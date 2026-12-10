"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.config_entries import UnknownEntry, UnknownSubEntry
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....llm_tools.base import AbstractSpookTool, ToolGroup, error
from ....llm_tools.config_entries import (
    ENTRY_ID_FIELD,
    find_entry,
    find_subentry,
    unknown_entry,
)
from ....ui_helpers.writing import writing
from ....usage.registry_removing import (
    CONFIRM_FIELDS,
    after_removal,
    async_subentry_removal,
    entry_row,
)

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry, ConfigSubentry
    from homeassistant.core import HomeAssistant
    from homeassistant.exceptions import HomeAssistantError
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

_NOTHING: Final = "Nothing was removed."


def _subentry_row(subentry: ConfigSubentry) -> JsonObjectType:
    """Return a part of an entry the way the list shows it."""
    return {
        "subentry_id": subentry.subentry_id,
        "subentry_type": subentry.subentry_type,
        "title": subentry.title,
    }


def _gone(entry: ConfigEntry, subentry: ConfigSubentry, err: HomeAssistantError) -> str:
    """Return why nothing was removed: it, or its entry, went meanwhile."""
    if isinstance(err, UnknownEntry):
        return (
            f"{entry.title}, the entry {subentry.title} belongs to, was "
            "removed just now, by somebody else. Its subentries went with it."
        )
    return f"{subentry.title} was removed just now, by somebody else."


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Remove one part of a config entry, after showing what goes along."""

    domain = DOMAIN
    name = "spook__remove_config_subentry"
    group = ToolGroup.REPAIRS_AND_IDEAS
    icon = "mdi:puzzle-minus-outline"
    title = "Remove a part of an integration entry"
    description = (
        "Remove one subentry of a config entry, like deleting one of the "
        "parts listed under an integration entry in Settings, Devices & "
        "services: a conversation agent, a location or a sensor some "
        "integrations add that way. Its devices and entities go with it. Use "
        "it when someone wants to remove one part of an integration and keep "
        "the rest. For the whole entry, use spook__remove_config_entry. Two "
        "steps: without confirm it removes nothing, and returns the subentry, "
        "its devices and entities, the automations, scripts, scenes, "
        "dashboards and helpers Spook found using them, and any dashboard it "
        "could not read, with a confirm token. Show that to the person. Only "
        "after they agree, call again with confirm set to that token. It "
        "refuses when anything in the list changed since. "
        "config__get_config_entries gives the entry_id and the subentry_id."
    )
    prompt_hint = (
        "Before removing a part of an integration entry, call "
        "spook__remove_config_subentry without confirm and show the person "
        "what goes along and what uses it."
    )
    # A removed subentry only comes back by adding it again.
    annotations = ToolAnnotations(
        read_only=False, destructive=True, idempotent=False, open_world=False
    )
    parameters = probatio.Schema(
        {
            **ENTRY_ID_FIELD,
            probatio.Required(
                "subentry_id",
                description=(
                    "The subentry_id of the part, the short one "
                    "config__get_config_entries gives or the full one."
                ),
            ): probatio.All(str, probatio.Length(min=1)),
            **CONFIRM_FIELDS,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """List what goes along, or remove the subentry once that is confirmed."""
        entry_id = args["entry_id"].strip()
        subentry_id = args["subentry_id"].strip()
        confirm: str | None = args.get("confirm")
        limit: int = args["limit"]

        async with writing(hass):
            # Looked up and worked out again on the confirming call: what
            # the person agreed to may have changed in between.
            if (entry := find_entry(hass, entry_id)) is None:
                return error(unknown_entry(entry_id, _NOTHING))
            if (subentry := find_subentry(entry, subentry_id)) is None:
                return error(
                    f"{entry.title} ({entry.domain}) has no subentry "
                    f"{subentry_id}, or that short ID fits more than one. "
                    "config__get_config_entries lists its subentries. "
                    f"{_NOTHING}"
                )

            removal = await async_subentry_removal(hass, entry, subentry.subentry_id)
            described = {
                "config_entry": entry_row(entry),
                "subentry": _subentry_row(subentry),
            }
            # Its title and type are part of what the person agreed to: a
            # subentry renamed in between is not the one they saw.
            token = removal.token(
                "config_subentry",
                entry.entry_id,
                subentry.subentry_id,
                described["subentry"],
            )

            if confirm is None:
                return ToolResult(
                    data={
                        "action": "nothing_removed",
                        **described,
                        **removal.preview(
                            token,
                            limit,
                            "Show the person the subentry, what goes along "
                            "and what uses it. Only when they agree, call "
                            "again with confirm set to this confirm token.",
                        ),
                    }
                )

            # The last look, with nothing awaited between it and the
            # removal: a device or an entity can have joined the subentry
            # while Spook looked for what uses them.
            if (refusal := removal.why_not_now(confirm, token, limit)) is not None:
                return error(refusal)

            try:
                hass.config_entries.async_remove_subentry(entry, subentry.subentry_id)
            except (UnknownEntry, UnknownSubEntry) as err:
                return error(_gone(entry, subentry, err))

        return ToolResult(
            data={
                "action": "removed",
                **described,
                **removal.as_dict(limit),
                "broken_references": removal.broken(),
                "next": after_removal(removal.broken()),
            }
        )
