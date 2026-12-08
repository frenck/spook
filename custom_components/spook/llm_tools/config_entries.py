"""Spook - Your homie. Finding an integration entry, a part of one, or a discovery.

By the IDs Home Assistant's own tools hand out: `config__get_config_entries`
and `config__get_flows_in_progress` give a short ID, like `hue:4f2a`, the
integration and the last characters of the full ID. Spook's tools take
those, and the full ID too, which is what the UI and Spook's own actions
use. A short ID that fits more than one is not guessed at.
"""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, Any, Final

import probatio

from homeassistant.config_entries import (
    DISCOVERY_SOURCES,
    SOURCE_IGNORE,
    ConfigEntryDisabler,
    ConfigEntryState,
    OperationNotAllowed,
    UnknownEntry,
)
from homeassistant.helpers.translation import async_get_translations

if TYPE_CHECKING:
    from homeassistant.config_entries import (
        ConfigEntry,
        ConfigFlowResult,
        ConfigSubentry,
    )
    from homeassistant.core import HomeAssistant
    from homeassistant.util.json import JsonObjectType

#: The fewest characters a short ID ends with, as Home Assistant hands them out.
_SHORT_ID_MIN_LENGTH: Final = 4

#: What every tool about one entry takes to find it.
ENTRY_ID_FIELD: Final = {
    probatio.Required(
        "entry_id",
        description=(
            "The entry_id of the config entry, the short one "
            "config__get_config_entries gives or the full one."
        ),
    ): probatio.All(str, probatio.Length(min=1)),
}


def _short(short_id: str, *, last: bool = False) -> tuple[str, str] | None:
    """Return the prefix and the suffix of a short ID, None if it is not one.

    A subentry type can hold a colon itself, so its short ID splits at the
    last one.
    """
    prefix, colon, suffix = (
        short_id.rpartition(":") if last else short_id.partition(":")
    )
    if not colon or not prefix or len(suffix) < _SHORT_ID_MIN_LENGTH:
        return None
    return prefix, suffix


def find_entry(hass: HomeAssistant, entry_id: str) -> ConfigEntry | None:
    """Return the config entry by its full ID or its short one, None if none fits."""
    entry_id = entry_id.strip()
    if (entry := hass.config_entries.async_get_entry(entry_id)) is not None:
        return entry

    if (short := _short(entry_id)) is None:
        return None

    domain, suffix = short
    matches = [
        entry
        for entry in hass.config_entries.async_entries(
            domain, include_ignore=True, include_disabled=True
        )
        if entry.entry_id.endswith(suffix)
    ]
    return matches[0] if len(matches) == 1 else None


def find_subentry(entry: ConfigEntry, subentry_id: str) -> ConfigSubentry | None:
    """Return the part of an entry by its full ID or its short one."""
    subentry_id = subentry_id.strip()
    if (subentry := entry.subentries.get(subentry_id)) is not None:
        return subentry

    if (short := _short(subentry_id, last=True)) is None:
        return None

    subentry_type, suffix = short
    matches = [
        subentry
        for subentry in entry.subentries.values()
        if subentry.subentry_type == subentry_type
        and subentry.subentry_id.endswith(suffix)
    ]
    return matches[0] if len(matches) == 1 else None


def find_flow(hass: HomeAssistant, flow_id: str) -> ConfigFlowResult | None:
    """Return the config flow in progress by its full ID or its short one."""
    flow_id = flow_id.strip()
    flows = hass.config_entries.flow.async_progress()
    if (flow := next((f for f in flows if f["flow_id"] == flow_id), None)) is not None:
        return flow

    if (short := _short(flow_id)) is None:
        return None

    domain, suffix = short
    matches = [
        flow
        for flow in hass.config_entries.flow.async_progress_by_handler(domain)
        if flow["flow_id"].endswith(suffix)
    ]
    return matches[0] if len(matches) == 1 else None


def unknown_entry(entry_id: str, nothing: str) -> str:
    """Return that there is no such entry, and where the IDs are."""
    return (
        f"There is no config entry {entry_id}, or that short ID fits more "
        "than one. config__get_config_entries lists them, with an entry_id "
        f"this takes. {nothing}"
    )


def ignored_refusal(entry: ConfigEntry, nothing: str) -> str | None:
    """Return why an ignored discovery is not an entry to change, None if it is not one."""
    if entry.source != SOURCE_IGNORE:
        return None
    return (
        f"{entry.title} ({entry.domain}) is not an integration in use: it is a "
        "discovery somebody chose to ignore. spook__unignore_discovery stops "
        f"ignoring it. {nothing}"
    )


def is_discovery(flow: ConfigFlowResult) -> bool:
    """Return whether a flow is a discovery, like the ones the UI shows to ignore."""
    return flow["context"].get("source") in DISCOVERY_SOURCES


async def async_flow_title(
    hass: HomeAssistant, flow: ConfigFlowResult, language: str
) -> str:
    """Return the title of a discovery, the way the UI shows it.

    The integration's flow title filled with what the discovery told, or
    the name it told, or else the name of the integration.
    """
    handler = flow["handler"]
    placeholders: dict[str, Any] = flow["context"].get("title_placeholders") or {}

    if placeholders:
        config = await async_get_translations(hass, language, "config", [handler])
        if template := config.get(f"component.{handler}.config.flow_title"):
            # A discovery can leave out a placeholder its flow title asks for.
            try:
                return template.format_map(placeholders)
            except KeyError, IndexError, ValueError:
                pass
        if name := placeholders.get("name"):
            return str(name)

    titles = await async_get_translations(hass, language, "title", [handler])
    return titles.get(f"component.{handler}.title", handler)


async def async_set_disabled(
    hass: HomeAssistant, entry: ConfigEntry, *, disabled: bool
) -> JsonObjectType | str:
    """Switch an entry off or on, like Disable and Enable in its menu do.

    Return its state after, and whether it takes a restart, or why it
    failed. Shielded like a removal: a conversation that goes away halfway
    would otherwise leave the entry switched, but not loaded or unloaded.
    """
    switch = hass.async_create_task(
        hass.config_entries.async_set_disabled_by(
            entry.entry_id, ConfigEntryDisabler.USER if disabled else None
        ),
        f"spook {'disable' if disabled else 'enable'} config entry {entry.entry_id}",
    )
    try:
        done = await asyncio.shield(switch)
    except UnknownEntry:
        return f"{entry.title} was removed just now, by somebody else."
    except OperationNotAllowed:
        # It would not unload: switched it is, but only a restart finishes it.
        return {"state": entry.state.value, "require_restart": True}

    # Like the UI: an entry that failed to set up says so in its state, and
    # a restart does not help that. Anything else that failed wants one.
    return {
        "state": entry.state.value,
        "require_restart": not done
        and entry.state
        not in (ConfigEntryState.SETUP_RETRY, ConfigEntryState.SETUP_ERROR),
    }
