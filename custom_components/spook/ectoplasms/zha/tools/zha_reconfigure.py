"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....llm_tools.base import AbstractSpookTool, ToolGroup, error
from ..devices import (
    ZHA_DOMAIN,
    DeviceNotFoundError,
    async_describe,
    async_device_proxy,
    async_start_reconfigure,
    busy,
    is_active_coordinator,
    is_green_power,
    resolved_from,
    sleeps,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

_STARTED = (
    "ZHA reconfigures the device in the background: it interviews it "
    "again, then binds its clusters and sets up its reporting. That can "
    "take minutes. Spook does not wait for it, so this does not say "
    "whether it worked."
)

# Only for a device whose node descriptor says so: a fact about the
# device, not a guess about why a reconfigure might not work.
_WAKE_IT = (
    "It is an end device that does not listen while idle, as it told the "
    "network when it joined: it only hears ZHA for a moment after it wakes "
    "up. Have the person wake it now, like by pressing a button on it."
)


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Reconfigure a Zigbee device, like the Reconfigure button on its page."""

    domain = ZHA_DOMAIN
    name = "spook__zha_reconfigure"
    group = ToolGroup.TROUBLESHOOTING
    icon = "mdi:zigbee"
    title = "Reconfigure Zigbee device"
    description = (
        "Start reconfiguring one Zigbee device of ZHA, the same as the "
        "Reconfigure button on its device page: ZHA interviews it again, "
        "then binds its clusters and sets up how it reports. "
        "Use it when a Zigbee device stopped reporting, shows stale values, "
        "a button or sensor does nothing, or after a firmware update or "
        "pairing it again. "
        "It runs in the "
        "background and can take minutes; this tells it started, not whether "
        "it worked. A battery device that sleeps only hears it right after "
        "it wakes up: have the person press a button on it. Not for the "
        "coordinator. Use spook__zha_device to see the device first, and "
        "again afterwards."
    )
    # Sends the device its configuration again. Leaves the device, its
    # entities and its settings in place.
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=True, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "device_id",
                description="The device ID of the Zigbee device.",
            ): str,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Find the device, and start reconfiguring it right away.

        Nothing is awaited between finding the device and starting: the
        network can lose it, or ZHA can unload, in the meantime.
        """
        try:
            proxy = async_device_proxy(hass, args["device_id"])
        except DeviceNotFoundError as err:
            return error(str(err))

        if is_active_coordinator(proxy):
            return error(
                "This is the coordinator, Home Assistant's own Zigbee radio. "
                "It has nothing to reconfigure."
            )
        if is_green_power(proxy):
            return error(
                "This is a Green Power device: it only sends, and cannot be "
                "interviewed or configured."
            )
        if (reason := busy(proxy)) is not None:
            return error(f"Spook did not reconfigure it now: {reason} Ask again later.")

        async_start_reconfigure(proxy)

        described = async_describe(hass, proxy)
        result: JsonObjectType = {
            **described,
            **resolved_from(described, args["device_id"]),
            "started": True,
            "note": _STARTED,
        }
        if sleeps(proxy):
            result["wake_it"] = _WAKE_IT
        result["next"] = (
            "spook__zha_device in a few minutes: whether it is available, and "
            "when it was last seen."
        )
        return ToolResult(data=result)
