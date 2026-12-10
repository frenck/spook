"""Spook - Your homie."""

from __future__ import annotations

import asyncio
import platform
from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.const import __version__
from homeassistant.helpers.llm import ToolResult
from homeassistant.util import dt as dt_util

from ....llm_tools.base import READ_ONLY, AbstractSpookTool, ToolGroup
from ....system.host import (
    WITHOUT_SUPERVISOR,
    async_network_adapters,
    async_serial_ports,
    read_machine,
    uptime,
)

# The Supervisor's client library is only there on a system with the
# Supervisor. Without it, the tool still tells what the kernel knows.
try:
    from ....system.host_supervisor import async_supervisor_sections
except ImportError:
    async_supervisor_sections = None

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

# What only the Supervisor knows. Without it, each is null with a reason.
_SUPERVISOR_SECTIONS: Final = (
    "operating_system",
    "network",
    "network_storage",
    "supervisor",
    "health",
)


def _own_machine() -> JsonObjectType:
    """Return what the machine is, as the kernel tells it without the Supervisor."""
    uname = platform.uname()
    return {
        "hostname": uname.node,
        "board": None,
        "machine": None,
        "arch": uname.machine,
        "chassis": None,
        "virtualization": None,
        "operating_system": uname.system,
        "kernel": uname.release,
        "docker": None,
    }


async def _async_from_supervisor(
    hass: HomeAssistant, not_known: dict[str, str]
) -> tuple[JsonObjectType, Any]:
    """Return the Supervisor's sections and its host, null with a reason without."""
    if async_supervisor_sections is None:
        answer: tuple[JsonObjectType, Any] | str = WITHOUT_SUPERVISOR
    else:
        answer = await async_supervisor_sections(hass, not_known)

    if not isinstance(answer, str):
        return answer

    not_known.update(dict.fromkeys(_SUPERVISOR_SECTIONS, answer))
    return {
        **dict.fromkeys(_SUPERVISOR_SECTIONS),
        "home_assistant": {"version": __version__},
    }, None


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Tell about the machine Home Assistant runs on."""

    name = "spook__host_info"
    group = ToolGroup.TROUBLESHOOTING
    icon = "mdi:server"
    title = "Show the host"
    description = (
        "Show the machine Home Assistant runs on. Use it when someone asks "
        "about their hardware, uptime, memory, CPU load or temperature, "
        "disk space, which USB stick or serial port to use for ZHA or "
        "Z-Wave, or why the system is unhealthy. Everywhere: hostname, "
        "architecture and kernel; when it booted and how long it has been "
        "up; memory used and free; how busy the processor is, measured over "
        "half a second, with the load average; the processor temperature "
        "and its sensor; disk use; and the serial ports, like a Zigbee or "
        "Z-Wave stick, with their stable /dev/serial/by-id path (the one to "
        "set up ZHA or Z-Wave JS with), vendor and product ID, serial number "
        "and the integrations or apps that use each. A port no integration "
        "or app names, while a running app can reach it, like Z-Wave JS UI "
        "that picks its port in its own settings, has used_by null, "
        "used_by_unknown saying why and may_be_used_by naming those apps: "
        "never say it is unused then. A port an integration "
        "is set up on that is not plugged in is listed too, first, with "
        "found false and the path it was set up with. The network adapters "
        "Home Assistant listens and announces itself on for discovery, like "
        "mDNS and SSDP (its network settings), with their IPv4 and IPv6 "
        "addresses, which are enabled and which is the default. On Home "
        "Assistant OS, "
        "also: the board, the Home Assistant OS version and its update, "
        "which boot slot it booted from and what the other slot holds; data "
        "disk wear. With the Supervisor, also: every network interface with its "
        "addresses, wifi or ethernet and which is primary; network storage "
        "and whether it is connected; the Supervisor and Home Assistant "
        "versions and their updates; and whether the system is healthy and "
        "supported, with reason codes that spook__system_issues explains. "
        "What is not known is null, and `not_known` says why. Changes nothing."
    )
    domain = DOMAIN
    annotations = READ_ONLY
    parameters = probatio.Schema({})

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Show the machine, the system and its health."""
        not_known: dict[str, str] = {}

        (
            (supervisor, host),
            reading,
            (ports, ports_reason),
            (adapters, adapters_reason),
        ) = await asyncio.gather(
            _async_from_supervisor(hass, not_known),
            hass.async_add_executor_job(read_machine, hass.config.config_dir),
            async_serial_ports(hass),
            async_network_adapters(hass),
        )

        # The Supervisor knows when the host booted, and the disk it counts
        # is the data disk, not the one the config happens to be on.
        booted_at = reading.booted_at
        if host is not None and host.boot_timestamp:
            booted_at = dt_util.utc_from_timestamp(host.boot_timestamp / 1_000_000)
            reading.not_known.pop("uptime", None)
        if host is not None:
            reading.not_known.pop("disk", None)
        not_known.update(reading.not_known)
        if ports_reason is not None:
            not_known["serial_ports"] = ports_reason
        if adapters_reason is not None:
            not_known["network_adapters"] = adapters_reason

        data: JsonObjectType = {
            "machine": supervisor.pop("machine", None) or _own_machine(),
            "uptime": None if booted_at is None else uptime(booted_at),
            "memory": reading.memory,
            "cpu": reading.cpu,
            "cpu_temperature": reading.cpu_temperature,
            "disk": supervisor.pop("disk", None) or reading.disk,
            "serial_ports": ports,
            "network_adapters": adapters,
            **supervisor,
        }
        if not_known:
            data["not_known"] = not_known
        return ToolResult(data=data)
