"""Fixtures for the tests of Spook's app tools.

The Supervisor is not there in a test, so its client is a stand-in that
answers with the models of the Supervisor's own client library, as the
real one would. Swapped in where Home Assistant's Supervisor integration
hands its client out.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from contextlib import contextmanager
from dataclasses import dataclass, field, replace
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any
from unittest.mock import patch
from uuid import UUID

from aiohasupervisor import SupervisorError, SupervisorNotFoundError
from aiohasupervisor.models import (
    AddonBoot,
    AddonsConfigValidate,
    AddonsOptions,
    AddonsSecurityOptions,
    AddonsStats,
    AddonsUninstall,
    Discovery,
    HomeAssistantInfo,
    HostInfo,
    InstalledAddon,
    InstalledAddonComplete,
    MountsInfo,
    NetworkInfo,
    OSInfo,
    ResolutionInfo,
    RootInfo,
    StoreAddon,
    StoreInfo,
    Suggestion,
    SupervisorInfo,
    SupervisorOptions,
)
from aiohasupervisor.models.addons import Repository
from aiohasupervisor.models.host import DiskUsage

from homeassistant.components import hassio
from homeassistant.core import Context
from homeassistant.helpers.llm import LLMContext, ToolInput
from homeassistant.setup import async_setup_component

from custom_components.spook.llm_tools import base as llm_tools
from custom_components.spook.const import DOMAIN
import pytest

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable, Iterator

    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import ToolResult

type CallTool = Callable[..., Awaitable[ToolResult]]

# Where voluptuous' `humanize_error` cuts the repr of what it checked.
_HUMANIZE_MAX = 500

APP_TOOLS = {
    "spook__app_info",
    "spook__app_install",
    "spook__app_search",
    "spook__app_set_options",
    "spook__app_set_settings",
    "spook__app_stats",
    "spook__app_uninstall",
}

SYSTEM_TOOLS = {
    "spook__apply_suggestion",
    "spook__set_update_channel",
    "spook__system_issues",
}

_BASE: dict[str, Any] = {
    "advanced": False,
    "available": True,
    "build": False,
    "description": "",
    "homeassistant": None,
    "icon": True,
    "logo": True,
    "repository": "core",
    "stage": "stable",
    "update_available": False,
    "url": None,
    "version_latest": "1.0.0",
    "version": "1.0.0",
    "detached": False,
    "arch": ["amd64"],
    "documentation": True,
}

_COMPLETE: dict[str, Any] = {
    "apparmor": "default",
    "auth_api": False,
    "docker_api": False,
    "full_access": False,
    "homeassistant_api": False,
    "host_network": False,
    "host_pid": False,
    "ingress": False,
    "long_description": None,
    "rating": 6,
    "signed": False,
    "hassio_api": False,
    "hassio_role": "default",
    "hostname": "app",
    "dns": [],
    "protected": True,
    "boot": "auto",
    "boot_config": "auto",
    "options": {},
    "schema": [],
    "machine": [],
    "network": None,
    "network_description": None,
    "host_ipc": False,
    "host_uts": False,
    "host_dbus": False,
    "privileged": [],
    "changelog": True,
    "stdin": False,
    "gpio": False,
    "usb": False,
    "uart": False,
    "kernel_modules": False,
    "devicetree": False,
    "udev": False,
    "video": False,
    "audio": False,
    "startup": "application",
    "services": [],
    "discovery": [],
    "translations": {},
    "webui": None,
    "ingress_entry": None,
    "ingress_url": None,
    "ingress_port": None,
    "ingress_panel": None,
    "audio_input": None,
    "audio_output": None,
    "auto_update": False,
    "ip_address": "172.30.33.1",
    "watchdog": False,
    "devices": [],
    "system_managed": False,
    "system_managed_config_entry": None,
    # Only the client of Home Assistant 2026.12 knows it. An older one
    # leaves a field it does not know alone.
    "log_format": "journald",
}


def installed_app(slug: str, name: str, **fields: Any) -> InstalledAddonComplete:
    """Return an installed app, as the Supervisor tells about one in full."""
    return InstalledAddonComplete.from_dict(
        {**_BASE, **_COMPLETE, "slug": slug, "name": name, "state": "started"} | fields
    )


def store_app(slug: str, name: str, **fields: Any) -> StoreAddon:
    """Return an app in the store, as the Supervisor lists it."""
    return StoreAddon.from_dict(
        {**_BASE, "slug": slug, "name": name, "installed": False} | fields
    )


def humanized(reason: str, checked: Any) -> str:
    """Return a refusal the way voluptuous' `humanize_error` words it.

    The Supervisor's errors carry it: the reason, then what it checked, as
    a repr cut at 500 characters. For an app's options, all of them.
    """
    got = repr(checked)
    if len(got) > _HUMANIZE_MAX:
        got = got[: _HUMANIZE_MAX - 3] + "..."
    return f"{reason}. Got {got}"


def stats(memory: int, **fields: Any) -> AddonsStats:
    """Return what an app uses, as the Supervisor reads it."""
    return AddonsStats.from_dict(
        {
            "cpu_percent": 1.234,
            "memory_usage": memory,
            "memory_limit": 4 * 1024**3,
            "memory_percent": 12.345,
            "network_rx": 1536,
            "network_tx": 512,
            "blk_read": 10 * 1024**2,
            "blk_write": 0,
        }
        | fields
    )


def _system() -> dict[str, dict[str, Any]]:
    """Return what the Supervisor tells about a healthy Home Assistant OS system.

    As the JSON it answers with, by the client's method that asks it. A
    test changes what it needs.
    """
    return {
        "root": {
            "supervisor": "2026.12.0",
            "homeassistant": "2026.12.0",
            "hassos": "17.0",
            "docker": "28.3.3",
            "hostname": "homeassistant",
            "operating_system": "Home Assistant OS 17.0",
            "features": ["reboot", "shutdown", "network", "haos", "mount", "disk"],
            "machine": "green",
            "machine_id": None,
            "arch": "aarch64",
            "state": "running",
            "supported_arch": ["aarch64"],
            "supported": True,
            "channel": "stable",
            "logging": "info",
            "timezone": "Europe/Amsterdam",
        },
        "host": {
            "agent_version": "1.7.2",
            "apparmor_version": "3.1.2",
            "chassis": "embedded",
            "virtualization": "",
            "cpe": None,
            "deployment": "production",
            "disk_free": 20.5,
            "disk_total": 30.0,
            "disk_used": 9.5,
            "disk_life_time": 10.0,
            "features": ["reboot", "network", "haos", "mount"],
            "hostname": "homeassistant",
            "llmnr_hostname": None,
            "kernel": "6.12.40-haos",
            "operating_system": "Home Assistant OS 17.0",
            "timezone": "Europe/Amsterdam",
            "dt_utc": None,
            "dt_synchronized": True,
            "use_ntp": True,
            "startup_time": 12.5,
            "boot_timestamp": None,
            "broadcast_llmnr": True,
            "broadcast_mdns": True,
        },
        "os": {
            "version": "17.0",
            "version_latest": "17.1",
            "version_pending": None,
            "update_available": True,
            "board": "green",
            "boot": "B",
            "data_disk": "/dev/mmcblk0",
            "boot_slots": {
                "A": {"state": "inactive", "status": "good", "version": "16.3"},
                "B": {"state": "active", "status": "good", "version": "17.0"},
            },
        },
        "network": {
            "interfaces": [
                {
                    "interface": "wlan0",
                    "type": "wireless",
                    "enabled": True,
                    "connected": False,
                    "primary": False,
                    "mac": "AA:BB:CC:DD:EE:02",
                    "ipv4": None,
                    "ipv6": None,
                    "wifi": {
                        "mode": "infrastructure",
                        "auth": "wpa-psk",
                        "ssid": "Ghosts",
                        "signal": 60,
                    },
                    "vlan": None,
                    "mdns": None,
                    "llmnr": None,
                },
                {
                    "interface": "end0",
                    "type": "ethernet",
                    "enabled": True,
                    "connected": True,
                    "primary": True,
                    "mac": "AA:BB:CC:DD:EE:01",
                    "ipv4": {
                        "method": "auto",
                        "ready": True,
                        "address": ["192.168.1.10/24"],
                        "nameservers": ["192.168.1.1"],
                        "gateway": "192.168.1.1",
                        "route_metric": None,
                    },
                    "ipv6": None,
                    "wifi": None,
                    "vlan": None,
                    "mdns": None,
                    "llmnr": None,
                },
            ],
            "docker": {
                "interface": "hassio",
                "address": "172.30.32.0/23",
                "gateway": "172.30.32.1",
                "dns": "172.30.32.3",
            },
            "host_internet": True,
            "supervisor_internet": True,
        },
        "mounts": {
            "default_backup_mount": "nas",
            "mounts": [
                {
                    "name": "nas",
                    "type": "cifs",
                    "usage": "backup",
                    "server": "nas.local",
                    "share": "backups",
                    "read_only": False,
                    "state": "failed",
                    "user_path": None,
                }
            ],
        },
        "supervisor": {
            "version": "2026.12.0",
            "version_latest": "2026.12.1",
            "update_available": True,
            "channel": "stable",
            "arch": "aarch64",
            "supported": True,
            "healthy": True,
            "ip_address": "172.30.32.2",
            "timezone": "Europe/Amsterdam",
            "logging": "info",
            "debug": False,
            "debug_block": False,
            "diagnostics": None,
            "auto_update": True,
            "country": None,
            "detect_blocking_io": False,
            "feature_flags": {},
        },
        "homeassistant": {
            "version": "2026.12.0",
            "version_latest": "2026.12.0",
            "update_available": False,
            "machine": "green",
            "ip_address": "172.30.32.1",
            "arch": "aarch64",
            "image": "ghcr.io/home-assistant/green-homeassistant",
            "boot": True,
            "port": 8123,
            "ssl": False,
            "watchdog": True,
            "audio_input": None,
            "audio_output": None,
            "backups_exclude_database": False,
            "duplicate_log_file": False,
        },
    }


def issue(kind: str, uuid: str, context: str, **fields: Any) -> dict[str, Any]:
    """Return an issue, as the Supervisor lists one."""
    return {
        "type": kind,
        "context": context,
        "reference": None,
        "uuid": uuid,
        "reference_extra": None,
    } | fields


def suggestion(kind: str, uuid: str, context: str, **fields: Any) -> dict[str, Any]:
    """Return a suggestion, as the Supervisor lists one."""
    return issue(kind, uuid, context, auto=False) | fields


@dataclass
# What it holds, and what it was asked: one stand-in for all of it.
# pylint: disable-next=too-many-instance-attributes,too-many-public-methods
class Supervisor:
    """The Supervisor, as far as the app tools ask it things."""

    installed: dict[str, InstalledAddonComplete] = field(default_factory=dict)
    store: list[StoreAddon] = field(default_factory=list)
    repositories: list[Repository] = field(default_factory=list)
    stats: dict[str, AddonsStats | SupervisorError] = field(default_factory=dict)
    down: bool = False
    asked_for_stats: list[str] = field(default_factory=list)
    #: Why an app in the store does not run on this machine, by its slug.
    unavailable: dict[str, SupervisorError] = field(default_factory=dict)
    #: What an app from the store is like once installed, by its slug.
    installs_as: dict[str, dict[str, Any]] = field(default_factory=dict)
    discoveries: list[Discovery] = field(default_factory=list)
    uninstalled: list[tuple[str, AddonsUninstall | None]] = field(default_factory=list)
    # What the Supervisor's check of an app's options says, by slug: the
    # reason it does not take them, and whether a password is leaked.
    invalid: dict[str, str] = field(default_factory=dict)
    pwned: dict[str, bool | None] = field(default_factory=dict)
    # Run while the options are being checked, like someone saving them.
    while_validating: Callable[[], None] | None = None
    # Everything about an installed app that fails to be read, by its slug.
    failing_info: dict[str, SupervisorError] = field(default_factory=dict)
    # A write that fails, by the name of the client's method.
    failing_writes: dict[str, SupervisorError] = field(default_factory=dict)
    # What a save leaves as it was, by what the client sends: a setting the
    # Supervisor takes without a word, and does not apply.
    ignores: set[str] = field(default_factory=set)
    # What was sent, as the client sends it, in order.
    written: list[tuple[str, str, dict[str, Any]]] = field(default_factory=list)
    #: What it tells about the system, as JSON, by what is asked.
    system: dict[str, dict[str, Any]] = field(default_factory=_system)
    # The resolution center, as JSON: its issues and suggestions, why the
    # system is unhealthy or unsupported, and which suggestion fixes which
    # issue, by the issue's uuid.
    issues: list[dict[str, Any]] = field(default_factory=list)
    suggestions: list[dict[str, Any]] = field(default_factory=list)
    unhealthy: list[str] = field(default_factory=list)
    unsupported: list[str] = field(default_factory=list)
    fixes: dict[str, list[str]] = field(default_factory=dict)
    # Issues that are listed, and gone by the time their suggestions are
    # asked for, by uuid.
    vanishing: set[str] = field(default_factory=set)
    # Run when a suggestion is applied, like the fix the Supervisor runs.
    while_applying: Callable[[], None] | None = None
    # What was done to the resolution center: the action and the uuid.
    resolved: list[tuple[str, UUID]] = field(default_factory=list)
    # How often the Supervisor was reloaded.
    reloads: int = 0
    #: Its storage breakdown, as JSON, or how asking for it fails.
    disk_usage: dict[str, Any] | SupervisorError = field(
        default_factory=lambda: {
            "id": "root",
            "label": "Root",
            "total_bytes": 64 * 1024**3,
            "used_bytes": 20 * 1024**3,
            "children": [
                {
                    "id": "addons_data",
                    "label": "addons_data",
                    "used_bytes": 3 * 1024**3,
                    "children": [
                        {
                            "id": "a0d7b954_vscode",
                            "label": "a0d7b954_vscode",
                            "used_bytes": 2 * 1024**3,
                        },
                        {
                            "id": "core_mosquitto",
                            "label": "core_mosquitto",
                            "used_bytes": 1024**2,
                        },
                    ],
                },
                {
                    "id": "addons_config",
                    "label": "addons_config",
                    "used_bytes": 1024**2,
                    "children": [
                        {
                            "id": "a0d7b954_vscode",
                            "label": "a0d7b954_vscode",
                            "used_bytes": 1024**2,
                        },
                    ],
                },
                {"id": "media", "label": "media", "used_bytes": 1024**3},
            ],
        }
    )

    def _answer(self) -> None:
        """Fail, the way a Supervisor that is restarting does."""
        if self.down:
            msg = "Supervisor is restarting"
            raise SupervisorError(msg)

    async def list(self) -> list[InstalledAddon]:
        """Return the installed apps, as the short list has them."""
        self._answer()
        return [
            InstalledAddon.from_dict(app.to_dict()) for app in self.installed.values()
        ]

    async def addon_info(self, slug: str) -> InstalledAddonComplete:
        """Return everything about an installed app."""
        self._answer()
        if slug not in self.installed:
            msg = f"App {slug} is not installed"
            raise SupervisorError(msg)
        if slug in self.failing_info:
            raise self.failing_info[slug]
        return self.installed[slug]

    async def addon_stats(self, slug: str) -> AddonsStats:
        """Return what an app uses, or fail for that one app."""
        self._answer()
        self.asked_for_stats.append(slug)
        result = self.stats[slug]
        if isinstance(result, SupervisorError):
            raise result
        return result

    async def addon_availability(self, slug: str) -> None:
        """Fail for an app that does not run on this machine, with the reason."""
        self._answer()
        if slug in self.unavailable:
            raise self.unavailable[slug]

    async def install_addon(self, slug: str) -> None:
        """Install an app from the store: there, not started."""
        self._answer()
        app = next(app for app in self.store if app.slug == slug)
        self.installed[slug] = installed_app(
            slug,
            app.name,
            version=app.version_latest,
            state="stopped",
            **self.installs_as.get(slug, {}),
        )

    async def uninstall_addon(
        self, slug: str, options: AddonsUninstall | None = None
    ) -> None:
        """Uninstall an app, and say how it was asked."""
        self._answer()
        self.uninstalled.append((slug, options))
        del self.installed[slug]

    async def discovery_list(self) -> list[Discovery]:
        """Return the discovery messages of the installed apps."""
        self._answer()
        return list(self.discoveries)

    async def addon_config_validate(
        self, slug: str, config: dict[str, Any]
    ) -> AddonsConfigValidate:
        """Return what the Supervisor says of an app's options.

        Worded the way it words a refusal: voluptuous' `humanize_error`,
        with the repr of every option it checked after it, raw.
        """
        self._answer()
        if self.while_validating is not None:
            self.while_validating()
        if slug not in self.invalid:
            return AddonsConfigValidate(
                message="", valid=True, pwned=self.pwned.get(slug, False)
            )
        return AddonsConfigValidate(
            message=humanized(self.invalid[slug], config),
            valid=False,
            pwned=self.pwned.get(slug, False),
        )

    def _update(self, slug: str, **changes: Any) -> None:
        """Change an installed app, as the Supervisor keeps it."""
        if "boot" in changes:
            changes["boot"] = AddonBoot(changes["boot"])
        self.installed[slug] = replace(self.installed[slug], **changes)

    async def set_addon_options(self, slug: str, options: AddonsOptions) -> None:
        """Save an app's options and settings, only what was sent."""
        self._answer()
        if (failure := self.failing_writes.get("set_addon_options")) is not None:
            raise failure
        sent = options.to_dict()
        self.written.append(("set_addon_options", slug, sent))
        if "boot" in sent and self.installed[slug].boot_config == "manual_only":
            msg = f"App {slug} boot option is set to manual_only"
            raise SupervisorError(msg)
        self._update(
            slug,
            **{name: value for name, value in sent.items() if name not in self.ignores},
        )

    async def set_addon_security(
        self, slug: str, options: AddonsSecurityOptions
    ) -> None:
        """Change an app's protection mode."""
        self._answer()
        if (failure := self.failing_writes.get("set_addon_security")) is not None:
            raise failure
        sent = options.to_dict()
        self.written.append(("set_addon_security", slug, sent))
        self._update(slug, **sent)

    async def info(self) -> StoreInfo:
        """Return the store: its apps and its repositories."""
        self._answer()
        return StoreInfo(addons=list(self.store), repositories=list(self.repositories))

    async def root_info(self) -> RootInfo:
        """Return the system, in short."""
        self._answer()
        return RootInfo.from_dict(self.system["root"])

    async def host_info(self) -> HostInfo:
        """Return the host."""
        self._answer()
        return HostInfo.from_dict(self.system["host"])

    async def get_disk_usage(self, max_depth: int = 1) -> DiskUsage:
        """Return the storage breakdown, the folder of each app two levels deep."""
        self._answer()
        if isinstance(self.disk_usage, SupervisorError):
            raise self.disk_usage
        assert max_depth == 2  # noqa: PLR2004
        return DiskUsage.from_dict(self.disk_usage)

    async def os_info(self) -> OSInfo:
        """Return Home Assistant OS, refused like on another operating system."""
        self._answer()
        if "haos" not in self.system["root"]["features"]:
            msg = "Not supported with this operating system"
            raise SupervisorError(msg)
        return OSInfo.from_dict(self.system["os"])

    async def network_info(self) -> NetworkInfo:
        """Return the network interfaces."""
        self._answer()
        return NetworkInfo.from_dict(self.system["network"])

    async def mounts_info(self) -> MountsInfo:
        """Return the network storage."""
        self._answer()
        return MountsInfo.from_dict(self.system["mounts"])

    async def supervisor_info(self) -> SupervisorInfo:
        """Return the Supervisor."""
        self._answer()
        return SupervisorInfo.from_dict(self.system["supervisor"])

    async def set_supervisor_options(self, options: SupervisorOptions) -> None:
        """Save the Supervisor's options, only what was sent."""
        self._answer()
        sent = options.to_dict()
        self.written.append(("set_supervisor_options", "supervisor", sent))
        self.system["supervisor"] |= sent
        self.system["root"] |= {
            key: value for key, value in sent.items() if key in self.system["root"]
        }

    async def reload_supervisor(self) -> None:
        """Reload the Supervisor, or fail the way the write that fails says."""
        self._answer()
        if (failure := self.failing_writes.get("reload")) is not None:
            raise failure
        self.reloads += 1

    async def homeassistant_info(self) -> HomeAssistantInfo:
        """Return Home Assistant, as the Supervisor runs it."""
        self._answer()
        return HomeAssistantInfo.from_dict(self.system["homeassistant"])

    async def resolution_info(self) -> ResolutionInfo:
        """Return the resolution center."""
        self._answer()
        return ResolutionInfo.from_dict(
            {
                "unsupported": list(self.unsupported),
                "unhealthy": list(self.unhealthy),
                "issues": list(self.issues),
                "suggestions": list(self.suggestions),
                "checks": [],
            }
        )

    async def suggestions_for_issue(self, issue: UUID) -> list[Suggestion]:
        """Return the suggestions that fix an issue."""
        self._answer()
        if issue.hex in self.vanishing or not any(
            UUID(item["uuid"]) == issue for item in self.issues
        ):
            msg = "The supplied UUID is not a valid issue"
            raise SupervisorNotFoundError(msg)
        wanted = self.fixes.get(issue.hex, [])
        return [
            Suggestion.from_dict(item)
            for item in self.suggestions
            if UUID(item["uuid"]).hex in wanted
        ]

    def _take(self, suggestion: UUID) -> None:
        """Drop a suggestion, as the Supervisor does once it is done with it."""
        if not any(UUID(item["uuid"]) == suggestion for item in self.suggestions):
            msg = "The supplied UUID is not a valid suggestion"
            raise SupervisorNotFoundError(msg)
        self.suggestions = [
            item for item in self.suggestions if UUID(item["uuid"]) != suggestion
        ]

    async def apply_suggestion(self, suggestion: UUID) -> None:
        """Apply a suggestion, and drop the issues it fixes."""
        self._answer()
        if (failure := self.failing_writes.get("apply_suggestion")) is not None:
            raise failure
        if self.while_applying is not None:
            self.while_applying()
        self._take(suggestion)
        self.resolved.append(("applied", suggestion))
        self.issues = [
            item
            for item in self.issues
            if suggestion.hex not in self.fixes.get(UUID(item["uuid"]).hex, [])
        ]

    async def dismiss_suggestion(self, suggestion: UUID) -> None:
        """Dismiss a suggestion. The issues it fixes stay."""
        self._answer()
        self._take(suggestion)
        self.resolved.append(("dismissed", suggestion))


def llm_context(user: MockUser | None, language: str = "en") -> LLMContext:
    """Return the context a conversation agent hands a tool."""
    return LLMContext(
        platform="test",
        context=None if user is None else Context(user_id=user.id),
        language=language,
        assistant="conversation",
        device_id=None,
    )


def offered(hass: HomeAssistant) -> set[str]:
    """Return the names of the tools on offer right now."""
    return {tool.name for tool in llm_tools.async_get_spook_tools(hass)}


@pytest.fixture(autouse=True)
async def spook_tools(hass: HomeAssistant) -> None:
    """Find Spook's tools, the way setting Spook up does."""
    assert await async_setup_component(hass, "homeassistant", {})
    hass.config.components.add(DOMAIN)
    await llm_tools.async_setup_spook_tools(hass)


@contextmanager
def supervisor_stand_in(hass: HomeAssistant) -> Iterator[Supervisor]:
    """Return the Supervisor stand-in, on a system with the integration loaded.

    For tests elsewhere that want the Supervisor too, like the host's.
    """
    hass.config.components.add("hassio")
    stand_in = Supervisor(
        repositories=[
            Repository(
                slug="core",
                name="Official apps",
                source="core",
                url="https://home-assistant.io/apps",
                maintainer="Home Assistant",
            ),
            Repository(
                slug="a0d7b954",
                name="Home Assistant Community Apps",
                source="https://github.com/hassio-addons/repository",
                url="https://addons.community",
                maintainer="Franck Nijhof",
            ),
        ]
    )
    client = SimpleNamespace(
        addons=SimpleNamespace(
            list=stand_in.list,
            addon_info=stand_in.addon_info,
            addon_stats=stand_in.addon_stats,
            uninstall_addon=stand_in.uninstall_addon,
            addon_config_validate=stand_in.addon_config_validate,
            set_addon_options=stand_in.set_addon_options,
            set_addon_security=stand_in.set_addon_security,
        ),
        store=SimpleNamespace(
            info=stand_in.info,
            addon_availability=stand_in.addon_availability,
            install_addon=stand_in.install_addon,
        ),
        discovery=SimpleNamespace(list=stand_in.discovery_list),
        info=stand_in.root_info,
        host=SimpleNamespace(
            info=stand_in.host_info, get_disk_usage=stand_in.get_disk_usage
        ),
        os=SimpleNamespace(info=stand_in.os_info),
        network=SimpleNamespace(info=stand_in.network_info),
        mounts=SimpleNamespace(info=stand_in.mounts_info),
        supervisor=SimpleNamespace(
            info=stand_in.supervisor_info,
            set_options=stand_in.set_supervisor_options,
            reload=stand_in.reload_supervisor,
        ),
        homeassistant=SimpleNamespace(info=stand_in.homeassistant_info),
        resolution=SimpleNamespace(
            info=stand_in.resolution_info,
            suggestions_for_issue=stand_in.suggestions_for_issue,
            apply_suggestion=stand_in.apply_suggestion,
            dismiss_suggestion=stand_in.dismiss_suggestion,
        ),
    )
    with patch.object(hassio, "get_supervisor_client", return_value=client):
        yield stand_in


@pytest.fixture
def supervisor(hass: HomeAssistant) -> Iterator[Supervisor]:
    """Return the Supervisor stand-in, on a system with the integration loaded."""
    with supervisor_stand_in(hass) as stand_in:
        yield stand_in


@pytest.fixture
def call(hass: HomeAssistant) -> CallTool:
    """Return what calls one of Spook's tools the way Home Assistant would."""

    async def _call(
        name: str, user: MockUser | None, *, language: str = "en", **tool_args: Any
    ) -> ToolResult:
        tools = llm_tools.async_get_spook_tools(hass)
        tool = next(tool for tool in tools if tool.name == name)
        return await tool.async_call(
            hass,
            ToolInput(tool_name=name, tool_args=tool_args),
            llm_context(user, language),
        )

    return _call
