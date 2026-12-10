"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.helpers.llm import ToolResult

from ....house.network_devices import Known, device_row, matches, network_devices
from ....house.network_sources import SOURCES, read_network
from ....llm_tools.base import (
    DEFAULT_LIMIT,
    MAX_LIMIT,
    READ_ONLY,
    AbstractSpookTool,
    ToolGroup,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

# What to do about a device Home Assistant does not know yet.
_NEXT = (
    "A device under discovered waits to be set up: config__configure_flow "
    "with its flow_id sets it up, spook__ignore_discovery stops Home "
    "Assistant offering it. spook__new_devices_review lists every waiting "
    "discovery. Anything else unknown has no integration that found it: "
    "spook__search_catalog may know one by its name, maker or model."
)


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """List the devices Home Assistant heard on the network, and which it knows."""

    domain = DOMAIN
    name = "spook__network_devices"
    group = ToolGroup.HOME_AT_A_GLANCE
    icon = "mdi:lan"
    title = "List devices on the network"
    description = (
        "What is on the network, as Home Assistant's network discovery heard "
        "it: the DHCP, SSDP (UPnP) and Zeroconf (mDNS, Bonjour) browsers of "
        "its settings in one list. Use it when someone asks what is on their "
        "network, which devices are not in Home Assistant yet, what an IP "
        "address, MAC address or hostname is, or the IP address of a printer, "
        "TV, speaker or other device, like after a network scan. One row per "
        "device, put together from every source by MAC or IP address, sorted "
        "by IP address: IP, MAC, hostname, name, manufacturer and model, the "
        "sources that heard it, its UPnP services and its mDNS services with "
        "type, port and a few TXT properties. Each row says whether Home "
        "Assistant knows it (known): the devices it has for that MAC address "
        "or UPnP ID, with area and integration, and the integration entries "
        "set up for its address. A device without a MAC address in Home "
        "Assistant, like one over MQTT, is matched by the IP address or "
        "hostname of its configuration URL, with matched_by "
        "configuration_url. A discovery waiting to be set up shows under "
        "discovered, one somebody ignored under ignored. Only what Home "
        "Assistant heard already, nothing is asked on the network: a device "
        "that never announced itself is not here, and a source that is not "
        "running says so in notes. Changes nothing."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "source",
                description=(
                    "Only devices this source heard: dhcp, ssdp or zeroconf. "
                    "What the other sources heard of them still shows."
                ),
            ): probatio.In(SOURCES),
            probatio.Optional(
                "unknown_only",
                description=(
                    "Only devices Home Assistant does not know yet (default: false)."
                ),
                default=False,
            ): bool,
            probatio.Optional(
                "query",
                description=(
                    "Only devices with this in their name, hostname, IP "
                    "address, MAC address, manufacturer or model."
                ),
            ): probatio.All(str, probatio.Length(min=1)),
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of devices to return "
                    f"(default: {DEFAULT_LIMIT}, max: {MAX_LIMIT})."
                ),
                default=DEFAULT_LIMIT,
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=1, max=MAX_LIMIT)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Read what network discovery heard, and tell which devices are known."""
        heard = read_network(hass)
        known = Known(hass)

        rows = [
            device_row(known, device) for device in network_devices(heard.sightings)
        ]

        if (source := args.get("source")) is not None:
            rows = [row for row in rows if source in row["sources"]]
        if args["unknown_only"]:
            rows = [row for row in rows if not row["known"]]
        if (query := args.get("query")) is not None:
            rows = [row for row in rows if matches(row, query.strip())]

        limit = args["limit"]
        shown = rows[:limit]
        unknown = sum(1 for row in rows if not row["known"])

        data: JsonObjectType = {
            "total": len(rows),
            "known": len(rows) - unknown,
            "unknown": unknown,
            "devices": shown,
            "truncated": len(rows) > limit,
        }
        if unknown:
            data["next"] = _NEXT
        if heard.notes:
            data["notes"] = heard.notes
        return ToolResult(data=data)
