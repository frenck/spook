"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.diagnostics import DOMAIN
from homeassistant.config_entries import SOURCE_IGNORE
from homeassistant.helpers.llm import ToolResult

from ....const import LOGGER
from ....house.integration_diagnostics import (
    NoDiagnostics,
    async_entry_diagnostics,
    at_path,
    fitted,
    short_key,
    without_secrets,
)
from ....llm_tools.base import READ_ONLY, AbstractSpookTool, ToolGroup, error

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


def _entry_row(entry: ConfigEntry) -> dict[str, Any]:
    """Return a config entry, enough to pick it by."""
    return {
        "entry_id": entry.entry_id,
        "domain": entry.domain,
        "title": entry.title,
        "state": entry.state.value,
    }


def _find_entry(hass: HomeAssistant, args: dict[str, Any]) -> ConfigEntry | ToolResult:
    """Return the config entry asked for, or what to tell the model instead.

    By its ID, or by its domain when that has only one. With more than one,
    the model gets them all to pick from.
    """
    if "entry_id" in args:
        if (entry := hass.config_entries.async_get_entry(args["entry_id"])) is None:
            return error(f"There is no config entry {args['entry_id']!r}.")
        return entry

    if "domain" not in args:
        return error("Pass the entry_id, or the domain, of an integration.")

    domain = args["domain"].strip().casefold()
    entries = [
        entry
        for entry in hass.config_entries.async_entries(domain)
        if entry.source != SOURCE_IGNORE
    ]
    if not entries:
        return error(f"No integration {domain!r} is set up in this house.")

    if len(entries) > 1:
        return ToolResult(
            data={
                "entries": [_entry_row(entry) for entry in entries],
                "next": (
                    f"{domain!r} has {len(entries)} config entries. Ask again "
                    "with the entry_id of the one you want."
                ),
            }
        )

    return entries[0]


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Hand over the diagnostics of one integration, secrets left out."""

    domain = DOMAIN
    name = "spook__get_diagnostics"
    group = ToolGroup.TROUBLESHOOTING
    icon = "mdi:clipboard-pulse-outline"
    title = "Get diagnostics"
    description = (
        "The diagnostics of one integration's config entry: the same data as "
        "the 'Download diagnostics' button on its page, which says what the "
        "integration knows about its devices and connection. "
        "Use it when an integration or device misbehaves, for a bug report, "
        "or to see what an integration reports about its hardware, firmware "
        "or connection. To capture its debug log lines from now on, use "
        "spook__debug_start instead. "
        "Pick the entry "
        "by its entry ID, or by its domain when it has only one. Anything "
        "under a key that looks like a secret is redacted. A big answer "
        "comes back as an outline: pass a path to drill into one part. Not "
        "every integration has diagnostics."
    )
    annotations = READ_ONLY
    # Diagnostics carry addresses, serial numbers and where devices are, so
    # a request without a signed-in user, like one from a voice satellite,
    # gets nothing.
    about_people = True
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "entry_id",
                description=("The config entry ID, like the ones spook__health lists."),
            ): str,
            probatio.Optional(
                "domain",
                description=(
                    "The integration's domain, like 'hue'. Enough on its own "
                    "when it has one config entry."
                ),
            ): str,
            probatio.Optional(
                "path",
                description=(
                    "The part to return, as keys from the top down, like "
                    "['data', 'devices', '0']. A list item is picked by its "
                    "position, counted from 0."
                ),
                default=[],
            ): [str],
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Find the entry, ask its integration, and take the secrets out."""
        found = _find_entry(hass, args)
        if isinstance(found, ToolResult):
            return found
        entry = found

        try:
            diagnostics = await async_entry_diagnostics(hass, entry)
        except NoDiagnostics:
            return error(
                f"The {entry.domain} integration has no diagnostics for its "
                "config entries."
            )
        # An integration's own code, which can fail in any way it likes.
        # pylint: disable-next=broad-exception-caught
        except Exception as failure:  # noqa: BLE001
            LOGGER.debug(
                "The %s integration failed to put its diagnostics together",
                entry.domain,
                exc_info=True,
            )
            # Only the kind of failure: its message can carry what the
            # diagnostics would have redacted.
            return error(
                f"The {entry.domain} integration failed to put its diagnostics "
                f"together ({type(failure).__name__}). Its config entry is "
                f"{entry.state.value}, and some integrations only have "
                "diagnostics while loaded."
            )

        try:
            part = at_path(without_secrets(diagnostics), args["path"])
        except KeyError as nowhere:
            return error(str(nowhere.args[0]))

        # A key can be as long as an integration likes: the path it was
        # asked by comes back cut, or it alone could pass the cap.
        data: dict[str, Any] = {
            "entry": _entry_row(entry),
            "path": [short_key(step) for step in args["path"]],
        }
        data.update(fitted(part))
        return ToolResult(data=data)
