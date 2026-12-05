"""Fixtures for the tests of Spook's app tools.

The Supervisor is not there in a test, so its client is a stand-in that
answers with the models of the Supervisor's own client library, as the
real one would. Swapped in where Home Assistant's Supervisor integration
hands its client out.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from dataclasses import dataclass, field, replace
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from aiohasupervisor import SupervisorError
from aiohasupervisor.models import (
    AddonBoot,
    AddonsConfigValidate,
    AddonsOptions,
    AddonsSecurityOptions,
    AddonsStats,
    AddonsUninstall,
    Discovery,
    InstalledAddon,
    InstalledAddonComplete,
    StoreAddon,
    StoreInfo,
)
from aiohasupervisor.models.addons import Repository

from homeassistant.components import hassio
from homeassistant.core import Context
from homeassistant.helpers.llm import LLMContext, ToolInput
from homeassistant.setup import async_setup_component

from custom_components.spook import llm_tools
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


@dataclass
# What it holds, and what it was asked: one stand-in for all of it.
# pylint: disable-next=too-many-instance-attributes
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


@pytest.fixture
def supervisor(hass: HomeAssistant) -> Iterator[Supervisor]:
    """Return the Supervisor stand-in, on a system with the integration loaded."""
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
    )
    with patch.object(hassio, "get_supervisor_client", return_value=client):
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
