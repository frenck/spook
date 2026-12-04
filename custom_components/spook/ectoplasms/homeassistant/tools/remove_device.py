"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....llm_tools import AbstractSpookTool, error
from ....registry_removing import (
    CONFIRM_FIELDS,
    NOT_WHAT_WAS_SHOWN,
    after_removal,
    async_device_removal,
    async_remove_device,
    device_removable,
    entry_row,
)
from ....thing_tools import ThingNotFoundError, async_find_thing

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Remove one device its integration let go of, after showing what uses it."""

    domain = DOMAIN
    name = "spook__remove_device"
    title = "Remove a device"
    description = (
        "Remove one device that its integration no longer needs, like a "
        "device that was unpaired, broke or moved house, with its entities. "
        "Like the Delete on a device page: only while its integration is "
        "loaded and supports removing devices, and only once that "
        "integration agrees, which it does not for a device it still sees. "
        "Two steps: without confirm it removes nothing, and returns the "
        "device, its entities and every automation, script, scene, "
        "dashboard and helper using them, with a confirm token. Show that to "
        "the person. Only after they agree, call again with confirm set to "
        "that token. It refuses when anything in the list changed since. "
        "To remove everything of an integration, use "
        "spook__remove_config_entry."
    )
    # A removed device only comes back when its integration adds it again.
    annotations = ToolAnnotations(
        read_only=False, destructive=True, idempotent=False, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "device",
                description="The device: its device ID, or its name.",
            ): probatio.All(str, probatio.Length(min=1)),
            **CONFIRM_FIELDS,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """List what goes along, or remove the device once that is confirmed."""
        try:
            thing = async_find_thing(hass, args["device"].strip(), "device")
        except ThingNotFoundError as err:
            return error(str(err))

        confirm: str | None = args.get("confirm")
        limit: int = args["limit"]

        # Asked on the confirming call too: its integration can have
        # unloaded since the list was shown.
        if isinstance(removable := device_removable(hass, thing.id), str):
            return error(removable)

        device = removable.device
        described = {
            "device": {
                "device_id": device.id,
                "name": device.name_by_user or device.name,
            },
            "config_entry": entry_row(removable.entry),
        }
        removal = await async_device_removal(hass, device)
        token = removal.token("device", device.id)

        if confirm is None:
            return ToolResult(
                data={
                    "action": "nothing_removed",
                    **described,
                    **removal.as_dict(limit),
                    "confirm": token,
                    "next": (
                        "Show the person the device, its entities and what "
                        "uses them. Only when they agree, call again with "
                        "confirm set to this confirm token. Its integration "
                        "has the last word, and refuses a device it still "
                        "sees."
                    ),
                }
            )

        if confirm != token:
            return error(NOT_WHAT_WAS_SHOWN)

        if (failure := await async_remove_device(hass, device.id)) is not None:
            return error(failure)

        return ToolResult(
            data={
                "action": "removed",
                **described,
                **removal.as_dict(limit),
                "broken_references": removal.places(),
                "next": after_removal(removal.places()),
            }
        )
