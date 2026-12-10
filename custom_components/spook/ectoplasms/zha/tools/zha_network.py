"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.helpers.llm import ToolResult

from ....llm_tools.base import (
    DEFAULT_LIMIT,
    MAX_LIMIT,
    READ_ONLY,
    AbstractSpookTool,
    ToolGroup,
)
from ..devices import (
    ZHA_DOMAIN,
    async_device_row,
    async_gateway_proxy,
    async_networks,
    device_type,
    is_active_coordinator,
    network_summary,
)

if TYPE_CHECKING:
    from homeassistant.components.zha.helpers import (
        ZHADeviceProxy,
        ZHAGatewayProxy,
    )
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

_UNAVAILABLE: Final = "unavailable"
_ALL: Final = "all"
_ROUTERS: Final = "routers"
_END_DEVICES: Final = "end_devices"


def _not_running(entry: ConfigEntry[Any]) -> JsonObjectType:
    """Return a network that does not run, and say so."""
    return {
        "entry_id": entry.entry_id,
        "title": entry.title,
        "state": "not_loaded",
        "config_entry_state": entry.state.value,
        "error": (
            "Spook could not look at this network: ZHA is not loaded, or "
            "has no gateway running."
        ),
    }


def _wanted(proxy: ZHADeviceProxy, wanted: str) -> bool:
    """Return whether the filter asked for takes this device."""
    if wanted == _ALL:
        return True
    if wanted == _UNAVAILABLE:
        return not proxy.device.available
    if wanted == _ROUTERS:
        return device_type(proxy) == "router"
    return device_type(proxy) == "end_device"


def _devices(gateway_proxy: ZHAGatewayProxy) -> list[ZHADeviceProxy]:
    """Return the devices on the network, by IEEE address.

    Not the coordinator: that is Home Assistant's own radio, told about on
    its own, and ZHA always calls it available. One left over from a
    migration to another stick is a device like any other.
    """
    return sorted(
        (
            proxy
            for proxy in gateway_proxy.device_proxies.values()
            if not is_active_coordinator(proxy)
        ),
        key=lambda proxy: str(proxy.device.ieee),
    )


def _counts(devices: list[ZHADeviceProxy]) -> JsonObjectType:
    """Return how many devices there are, of each type, and how many are gone."""
    types = [device_type(proxy) for proxy in devices]
    return {
        "device_count": len(devices),
        "router_count": types.count("router"),
        "end_device_count": types.count("end_device"),
        "unavailable_count": sum(not proxy.device.available for proxy in devices),
    }


def _next(
    rows: list[JsonObjectType], offset: int, total: int, wanted: str, *, read: bool
) -> str:
    """Return what to call now, for the rest of the list or what it found.

    Nothing found is only nothing when Spook could look.
    """
    if not read:
        return (
            "Spook could not read the Zigbee network: the error says why. "
            "Ask again once ZHA is loaded."
        )
    if offset and offset >= total:
        return (
            f"The offset {offset} is past the end: there are {total} devices "
            f"with filter '{wanted}'. Ask again with a lower offset."
        )

    steps = []
    after = offset + len(rows)
    if total > after:
        steps.append(
            f"spook__zha_network with filter '{wanted}' and an offset of "
            f"{after} for the rest of the {total} devices"
        )
    if any(not row["available"] for row in rows):
        steps.append(
            "spook__zha_device with a device_id for the neighbours, routes "
            "and parent of a device that is unavailable"
        )
    elif rows:
        steps.append(
            "spook__zha_device with a device_id for the neighbours and routes "
            "of one device"
        )
    if not steps:
        return "Nothing more to look at."
    return "; ".join(steps) + "."


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Tell how the Zigbee network is doing, and which devices are not."""

    domain = ZHA_DOMAIN
    name = "spook__zha_network"
    group = ToolGroup.TROUBLESHOOTING
    icon = "mdi:zigbee"
    title = "Zigbee network"
    description = (
        "How the Zigbee network of ZHA is doing: the radio type, the "
        "coordinator, the channel, PAN ID and extended PAN ID, when the "
        "newest network backup was taken, and how many devices, routers and "
        "end devices there are, and how many are unavailable. "
        "Use it when someone asks whether their Zigbee network or mesh is "
        "ok, why Zigbee devices are unavailable, offline or slow, or about "
        "the coordinator or channel. Not for Zigbee2MQTT, which ZHA does not "
        "see: spook__mqtt_listen shows what Zigbee2MQTT publishes, not how "
        "its network is doing. "
        "Then the "
        "devices, with their device_id, IEEE address, type, power source, "
        "whether they are available, when they were last seen, LQI and RSSI. "
        "By default only the unavailable ones. Call it first when a Zigbee "
        "device is unavailable or slow. Use spook__zha_device for one device "
        "in depth."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "filter",
                description=(
                    "'unavailable' for the devices ZHA lost, 'all' for every "
                    "device, 'routers' or 'end_devices' for the devices of "
                    "that type (default: unavailable)."
                ),
                default=_UNAVAILABLE,
            ): probatio.In([_UNAVAILABLE, _ALL, _ROUTERS, _END_DEVICES]),
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of devices "
                    f"(default: {DEFAULT_LIMIT}, max: {MAX_LIMIT})."
                ),
                default=DEFAULT_LIMIT,
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=1, max=MAX_LIMIT)),
            probatio.Optional(
                "offset",
                description="How many devices to skip, for the next page (default: 0).",
                default=0,
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=0)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Read the network, and list the devices asked for."""
        entries = async_networks(hass)
        if not entries:
            return ToolResult(
                data={
                    "networks": [],
                    "next": (
                        "Nothing to look at: ZHA is not set up in this house, "
                        "or it is disabled."
                    ),
                }
            )

        wanted: str = args["filter"]
        networks: list[JsonObjectType] = []
        found: list[ZHADeviceProxy] = []
        read = False

        for entry in entries:
            if (gateway_proxy := async_gateway_proxy(hass, entry)) is None:
                # Told, not left out: a network nobody could look at is not
                # a network without unavailable devices.
                networks.append(_not_running(entry))
                continue

            read = True
            devices = _devices(gateway_proxy)
            networks.append(
                {**network_summary(entry, gateway_proxy), **_counts(devices)}
            )
            found.extend(proxy for proxy in devices if _wanted(proxy, wanted))

        offset: int = args["offset"]
        rows = [
            async_device_row(hass, proxy)
            for proxy in found[offset : offset + args["limit"]]
        ]

        return ToolResult(
            data={
                "networks": networks,
                "total": len(found),
                "devices": rows,
                "next": _next(rows, offset, len(found), wanted, read=read),
            }
        )
