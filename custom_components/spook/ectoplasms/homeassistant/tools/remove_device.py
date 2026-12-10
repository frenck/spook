"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....house.things import ThingNotFoundError, async_find_thing
from ....llm_tools.base import AbstractSpookTool, ToolGroup, error
from ....usage.registry_removing import (
    CONFIRM_FIELDS,
    after_removal,
    async_device_removal,
    async_get_component,
    async_remove_device,
    device_removable,
    entry_row,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext

    from ....usage.registry_removing import Removable, Removal


def _find(hass: HomeAssistant, reference: str) -> Removable | str:
    """Return the device by its ID or name, or why it may not be removed."""
    try:
        thing = async_find_thing(hass, reference.strip(), "device")
    except ThingNotFoundError as err:
        return str(err)
    return device_removable(hass, thing.id)


def _last_look(
    hass: HomeAssistant,
    device_id: str,
    removal: Removal,
    confirmed: tuple[str, str, int],
) -> Removable | str:
    """Return the device once more, or why the confirm may not remove it now.

    Nothing awaited in here, so it is the answer of the moment the
    integration is asked. `confirmed` is the confirm, the token of what is
    there now, and the limit the list was shown with.
    """
    confirm, token, limit = confirmed
    if (refusal := removal.why_not_now(confirm, token, limit)) is not None:
        return refusal
    return device_removable(hass, device_id)


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Remove one device its integration let go of, after showing what uses it."""

    domain = DOMAIN
    name = "spook__remove_device"
    group = ToolGroup.REPAIRS_AND_IDEAS
    icon = "spook:devices-off"
    title = "Remove a device"
    description = (
        "Remove one device that its integration no longer needs, like a "
        "device that was unpaired, broke or moved house, with its entities. "
        "Use it when someone wants to delete or get rid of an old, dead, "
        "broken or unpaired device. Like the Delete on a device page: only "
        "while its integration is loaded and supports removing devices. The "
        "integration decides whether the device may go, and it is removed "
        "only once the integration agrees. Two steps: without confirm it "
        "removes nothing, and returns the device, its entities and the "
        "automations, scripts, scenes, dashboards and helpers Spook found "
        "using them, naming any dashboard it could not read, with a confirm "
        "token. Show that to the person. Only after they agree, call again "
        "with confirm set to that token. It refuses when anything in the list "
        "changed since. To remove everything of an integration, use "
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
        # Asked on the confirming call too: its integration can have
        # unloaded since the list was shown.
        if isinstance(removable := _find(hass, args["device"]), str):
            return error(removable)

        confirm: str | None = args.get("confirm")
        limit: int = args["limit"]

        device = removable.device
        described = {
            "device": {
                "device_id": device.id,
                "name": device.name_by_user or device.name,
            },
            "config_entry": entry_row(removable.entry),
        }

        # Loaded ahead, so nothing is awaited between the last look and
        # asking the integration.
        if confirm is not None and isinstance(
            component := await async_get_component(hass, removable.entry.domain),
            str,
        ):
            return error(component)

        removal = await async_device_removal(hass, device)
        token = removal.token("device", device.id)

        if confirm is None:
            return ToolResult(
                data={
                    "action": "nothing_removed",
                    **described,
                    **removal.preview(
                        token,
                        limit,
                        "Show the person the device, its entities and what "
                        "uses them. Only when they agree, call again with "
                        "confirm set to this confirm token. Its integration "
                        "decides whether it may go: it is removed only "
                        "once the integration agrees.",
                    ),
                }
            )

        # The last look, with nothing awaited between it and the removal:
        # its integration can have unloaded, and something can have joined
        # the device, while Spook looked for what uses it.
        if isinstance(
            removable := _last_look(hass, device.id, removal, (confirm, token, limit)),
            str,
        ):
            return error(removable)

        if (
            failure := await async_remove_device(hass, removable, component, removal)
        ) is not None:
            return error(failure)

        return ToolResult(
            data={
                "action": "removed",
                **described,
                **removal.as_dict(limit),
                "broken_references": removal.broken(),
                "next": after_removal(removal.broken()),
            }
        )
