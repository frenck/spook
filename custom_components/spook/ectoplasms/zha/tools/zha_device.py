"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.helpers.llm import ToolResult

from ....llm_tools.base import READ_ONLY, AbstractSpookTool, ToolGroup, error
from ..devices import (
    ZHA_DOMAIN,
    DeviceNotFoundError,
    async_device_proxy,
    async_device_row,
    details,
    is_active_coordinator,
    neighbours,
    parent,
    resolved_from,
    routes,
    sleeps,
)

if TYPE_CHECKING:
    from homeassistant.components.zha.helpers import ZHADeviceProxy
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType


def _device(hass: HomeAssistant, proxy: ZHADeviceProxy) -> JsonObjectType:
    """Return everything this tool tells about one device."""
    gateway_proxy = proxy.gateway_proxy
    ieee = proxy.device.ieee

    row: JsonObjectType = {
        **async_device_row(hass, proxy),
        **details(proxy),
        "is_active_coordinator": is_active_coordinator(proxy),
    }
    if row["device_type"] == "end_device":
        row["sleeps"] = sleeps(proxy)

    # zigpy keeps what the last topology scan found, and no time for it.
    row["neighbours"] = neighbours(hass, gateway_proxy, ieee)
    row["routes"] = routes(hass, gateway_proxy, ieee)
    if row["device_type"] == "end_device" and (
        found := parent(hass, gateway_proxy, ieee)
    ):
        row["parent"] = found

    return row


def _next(row: JsonObjectType) -> str:
    """Return what to call now, for what this device needs."""
    if row["is_active_coordinator"]:
        return (
            "Nothing for this device itself: it is the coordinator, Home "
            "Assistant's own radio. spook__zha_network tells how the network "
            "is doing."
        )

    # A device ZHA lost does not hear a reconfigure or a command either.
    if not row["available"]:
        return (
            "Nothing to send it while it is unavailable: it would not hear "
            "it. Have the person check its power and whether it is in range. "
            "The action zha.remove with its IEEE address only when the "
            "person says the device is gone for good: it removes the device "
            "from the Zigbee network and from Home Assistant, and pairing it "
            "again is the only way back."
        )

    steps = []
    if row.get("sleeps"):
        steps.append(
            "spook__zha_reconfigure when its values or reports look wrong, "
            "right after the person wakes it by pressing a button on it: it "
            "only listens for a moment after waking up"
        )
    else:
        steps.append(
            "spook__zha_reconfigure when its values or reports look wrong, "
            "or after a firmware update"
        )
    steps.append(
        "the actions zha.set_zigbee_cluster_attribute and "
        "zha.issue_zigbee_cluster_command with its IEEE address, to change "
        "a setting or send a command the entities do not offer, once the "
        "person agrees"
    )
    return "; ".join(steps) + "."


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Tell how one Zigbee device is doing, and where it sits in the network."""

    domain = ZHA_DOMAIN
    name = "spook__zha_device"
    group = ToolGroup.TROUBLESHOOTING
    icon = "mdi:zigbee"
    title = "Zigbee device"
    description = (
        "One Zigbee device of ZHA in depth: its IEEE address, type, power "
        "source, whether it is available, when it was last seen, LQI and "
        "RSSI, manufacturer, model, the quirk ZHA applies, its endpoints, and "
        "where it sits in the network: its neighbours with their LQI, "
        "relationship and depth, its routes with destination and next hop, "
        "and for an end device the router it hangs off. "
        "Use it when one Zigbee device is offline, unavailable, slow or "
        "unreliable, to see its signal, battery or mains power, quirk, and "
        "the router or repeater it goes through. "
        "Neighbours and "
        "routes are what the last topology scan found; the parent is worked "
        "out from them, and derived_from says how. Use spook__zha_network to "
        "find the devices that are unavailable."
    )
    annotations = READ_ONLY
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
        """Read the device, as the network knows it now."""
        try:
            proxy = async_device_proxy(hass, args["device_id"])
        except DeviceNotFoundError as err:
            return error(str(err))

        row = _device(hass, proxy)
        return ToolResult(
            data={
                **row,
                **resolved_from(row, args["device_id"]),
                "next": _next(row),
            }
        )
