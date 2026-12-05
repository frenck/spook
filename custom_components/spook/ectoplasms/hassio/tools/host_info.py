"""Spook - Your homie."""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, Any, override

from aiohasupervisor.models import HostFeature
import probatio

from homeassistant.helpers.llm import ToolResult

from ....app_tools import AbstractSpookAppTool
from ....llm_tools import READ_ONLY

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable

    from aiohasupervisor import SupervisorClient
    from aiohasupervisor.models import (
        CIFSMountResponse,
        DiskMountResponse,
        HomeAssistantInfo,
        HostInfo,
        MountsInfo,
        NetworkInfo,
        NetworkInterface,
        NFSMountResponse,
        OSInfo,
        ResolutionInfo,
        RootInfo,
        SupervisorInfo,
    )

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType


def _machine(root: RootInfo, host: HostInfo, os: OSInfo | None) -> JsonObjectType:
    """Return what the machine is, and what runs on it."""
    return {
        "hostname": host.hostname or root.hostname,
        "board": os.board if os is not None else None,
        "machine": root.machine,
        "arch": root.arch,
        "chassis": host.chassis,
        "virtualization": host.virtualization or None,
        "operating_system": host.operating_system or root.operating_system,
        "kernel": host.kernel,
        "docker": root.docker,
    }


def _operating_system(os: OSInfo | None) -> JsonObjectType:
    """Return Home Assistant OS, its update and its boot slots.

    It keeps two slots: one it booted from, the other with the version
    before the last update, to go back to.
    """
    if os is None:
        return {
            "home_assistant_os": False,
            "note": (
                "This system does not run Home Assistant OS, so it has no "
                "operating system update or boot slots to show."
            ),
        }
    return {
        "home_assistant_os": True,
        "version": os.version,
        "latest_version": os.version_latest,
        "update_available": os.update_available,
        "booted_from": os.boot,
        "boot_slots": [
            {
                "slot": name,
                "booted": name == os.boot,
                "version": slot.version,
                "status": None if slot.status is None else str(slot.status),
            }
            for name, slot in sorted(os.boot_slots.items())
        ],
        "data_disk": os.data_disk,
    }


def _disk(host: HostInfo) -> JsonObjectType:
    """Return the data disk's use, in GB as the Supervisor counts it."""
    data: JsonObjectType = {
        "total_gb": host.disk_total,
        "used_gb": host.disk_used,
        "free_gb": host.disk_free,
        "used_percent": (
            round(host.disk_used / host.disk_total * 100, 1)
            if host.disk_total
            else None
        ),
    }
    # Only a disk that tells how worn it is, like an eMMC.
    if host.disk_life_time is not None:
        data["lifetime_used_percent"] = host.disk_life_time
    return data


def _interface(interface: NetworkInterface) -> JsonObjectType:
    """Return one network interface: how it connects, and its addresses."""
    data: JsonObjectType = {
        "interface": interface.interface,
        "type": str(interface.type),
        "primary": interface.primary,
        "enabled": interface.enabled,
        "connected": interface.connected,
        "mac": interface.mac,
    }
    if (ipv4 := interface.ipv4) is not None:
        data["ipv4"] = {
            "method": str(ipv4.method),
            "addresses": [str(address) for address in ipv4.address],
            "gateway": None if ipv4.gateway is None else str(ipv4.gateway),
            "nameservers": [str(server) for server in ipv4.nameservers],
        }
    if (ipv6 := interface.ipv6) is not None:
        data["ipv6"] = {
            "method": str(ipv6.method),
            "addresses": [str(address) for address in ipv6.address],
        }
    if (wifi := interface.wifi) is not None:
        data["wifi"] = {"ssid": wifi.ssid, "signal": wifi.signal}
    if (vlan := interface.vlan) is not None:
        data["vlan"] = {"id": vlan.id, "parent": vlan.parent}
    return data


def _network(network: NetworkInfo | None) -> JsonObjectType | None:
    """Return the network interfaces, the primary one first."""
    if network is None:
        return None
    return {
        "host_internet": network.host_internet,
        "supervisor_internet": network.supervisor_internet,
        "interfaces": [
            _interface(interface)
            for interface in sorted(
                network.interfaces, key=lambda interface: not interface.primary
            )
        ],
    }


def _mount(
    mount: CIFSMountResponse | NFSMountResponse | DiskMountResponse,
) -> JsonObjectType:
    """Return one network storage, never its login."""
    return {
        "name": mount.name,
        "type": str(mount.type),
        "usage": str(mount.usage),
        "server": getattr(mount, "server", None),
        "share": getattr(mount, "share", None),
        "path": None if (path := getattr(mount, "path", None)) is None else str(path),
        "state": None if mount.state is None else str(mount.state),
        "read_only": mount.read_only,
    }


def _storage(mounts: MountsInfo | None) -> JsonObjectType | None:
    """Return the network storage, and which takes the backups."""
    if mounts is None:
        return None
    return {
        "default_backup_location": mounts.default_backup_mount,
        "mounts": [_mount(mount) for mount in mounts.mounts],
    }


def _versions(supervisor: SupervisorInfo, core: HomeAssistantInfo) -> JsonObjectType:
    """Return the Supervisor and Home Assistant, and their updates."""
    return {
        "supervisor": {
            "version": supervisor.version,
            "latest_version": supervisor.version_latest,
            "update_available": supervisor.update_available,
            "channel": str(supervisor.channel),
            "auto_update": supervisor.auto_update,
        },
        "home_assistant": {
            "version": core.version,
            "latest_version": core.version_latest,
            "update_available": core.update_available,
        },
    }


def _health(supervisor: SupervisorInfo, resolution: ResolutionInfo) -> JsonObjectType:
    """Return whether the system is healthy and supported, in short."""
    data: JsonObjectType = {
        "healthy": supervisor.healthy,
        "supported": supervisor.supported,
        "unhealthy_reasons": [str(reason) for reason in resolution.unhealthy],
        "unsupported_reasons": [str(reason) for reason in resolution.unsupported],
        "issues": len(resolution.issues),
        "suggestions": len(resolution.suggestions),
    }
    if (
        resolution.issues
        or resolution.unhealthy
        or resolution.unsupported
        or resolution.suggestions
    ):
        data["note"] = (
            "spook__system_issues explains each of these, with the "
            "suggestions that fix them."
        )
    return data


async def _async_if_able[T](ask: Callable[[], Awaitable[T]] | None) -> T | None:
    """Return what the Supervisor answers, None when the host can not do it."""
    if ask is None:
        return None
    return await ask()


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookAppTool):
    """Tell about the machine Home Assistant runs on."""

    name = "spook__host_info"
    title = "Show the host"
    description = (
        "Show the machine Home Assistant runs on, as its Supervisor knows "
        "it. Use it when someone asks about their hardware, disk space, "
        "the operating system version, network connections or why the "
        "system is unhealthy or unsupported. It gives: hostname, board, architecture, operating system and kernel; "
        "the Home Assistant OS version and its update, which boot slot it "
        "booted from and what the other slot holds; data disk use and wear; "
        "every network interface with its addresses, wifi or ethernet and "
        "which is primary; network storage and whether it is connected; "
        "the Supervisor and Home Assistant versions and their updates; and "
        "whether the system is healthy and supported, with reason codes "
        "that spook__system_issues explains. Memory is not in it: the "
        "Supervisor does not tell. Changes nothing."
    )
    annotations = READ_ONLY
    doing = "read the host"
    parameters = probatio.Schema({})

    @override
    async def _async_run_with(
        self,
        hass: HomeAssistant,
        client: SupervisorClient,
        args: dict[str, Any],
        llm_context: LLMContext,
    ) -> ToolResult:
        """Show the machine, the system and its health."""
        root = await client.info()
        features = {str(feature) for feature in root.features}

        # Asked only for what the host can do: a Supervisor on another
        # operating system has no Home Assistant OS to tell about, and
        # refuses the question.
        host, os, network, mounts, supervisor, core, resolution = await asyncio.gather(
            client.host.info(),
            _async_if_able(client.os.info if HostFeature.HAOS in features else None),
            _async_if_able(
                client.network.info if HostFeature.NETWORK in features else None
            ),
            _async_if_able(
                client.mounts.info if HostFeature.MOUNT in features else None
            ),
            client.supervisor.info(),
            client.homeassistant.info(),
            client.resolution.info(),
        )

        return ToolResult(
            data={
                "machine": _machine(root, host, os),
                "operating_system": _operating_system(os),
                "disk": _disk(host),
                "network": _network(network),
                "network_storage": _storage(mounts),
                **_versions(supervisor, core),
                "health": _health(supervisor, resolution),
            }
        )
