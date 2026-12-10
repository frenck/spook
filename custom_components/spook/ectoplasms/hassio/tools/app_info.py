"""Spook - Your homie."""

from __future__ import annotations

import re
from typing import TYPE_CHECKING, Any, override

from aiohasupervisor.models import AddonState
import probatio

from homeassistant.helpers.llm import ToolResult

from ....llm_tools.base import READ_ONLY, ToolGroup, conversation_language
from ....system.apps import (
    AbstractSpookAppTool,
    UnknownAppError,
    async_installed_apps,
    async_store,
    close_matches,
    describe_app_options,
    find_app,
    start_on_boot,
    store_row,
    unknown_app,
)

if TYPE_CHECKING:
    from collections.abc import Mapping

    from aiohasupervisor import SupervisorClient
    from aiohasupervisor.models import InstalledAddonComplete

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

# The placeholders of an app's web UI address, as the Supervisor hands it
# over and Home Assistant's frontend fills it in: the port it is mapped to
# on the host, and http or https by one of the app's options.
_PORT = re.compile(r"\[PORT:(\d+)\]")
_PROTOCOL = re.compile(r"\[PROTO:(\w+)\]")


def _web_ui(info: InstalledAddonComplete) -> JsonObjectType | None:
    """Return the address of the app's own web UI, None when it has none.

    The port is filled in the way the frontend does it. A port that is
    switched off in the app's network settings leaves no address to open.
    `[HOST]` stays: it is whatever address Home Assistant is opened on.
    """
    if not info.webui:
        return None

    network = info.network or {}
    closed = False

    def _port(match: re.Match[str]) -> str:
        nonlocal closed
        host_port = network.get(f"{match.group(1)}/tcp")
        if host_port is None:
            closed = True
            return match.group(0)
        return str(host_port)

    def _protocol(match: re.Match[str]) -> str:
        return "https" if info.options.get(match.group(1)) else "http"

    address = _PROTOCOL.sub(_protocol, _PORT.sub(_port, info.webui))
    if closed:
        return {
            "address": None,
            "note": (
                "Its web UI port is switched off in the app's network "
                "settings, so it can not be opened."
            ),
        }
    return {"address": address}


def _installed(
    info: InstalledAddonComplete, language: str, repositories: Mapping[str, str]
) -> JsonObjectType:
    """Return everything about an installed app, its secrets masked.

    Its repository by name, as `spook__app_search` shows it, and by slug.
    """
    options, required_but_empty = describe_app_options(info, language)
    data: JsonObjectType = {
        "slug": info.slug,
        "name": info.name,
        "description": info.description,
        "installed": True,
        "state": str(info.state),
        "running": info.state == AddonState.STARTED,
        "version": info.version,
        "latest_version": info.version_latest,
        "update_available": info.update_available,
        "stage": str(info.stage),
        "repository": repositories.get(info.repository, info.repository),
        "repository_slug": info.repository,
        "url": info.url,
        "start_on_boot": start_on_boot(info),
        "auto_update": info.auto_update,
        "watchdog": info.watchdog,
        "protection_mode": info.protected,
        "ingress": info.ingress,
        "web_ui": _web_ui(info),
        "options": options,
        "required_but_empty": required_but_empty,
    }

    # Only an app that opens inside Home Assistant can be in its sidebar.
    if info.ingress:
        data["show_in_sidebar"] = bool(info.ingress_panel)

    if info.schema is None:
        data["options_note"] = (
            "The app does not describe its options, so the Supervisor does "
            "not check them and nothing is known about them but their values."
        )
    if required_but_empty:
        data["required_note"] = (
            "These options are required and have no value. The app does not "
            "start until they are set."
        )
    if not info.available:
        data["available"] = False
        data["available_note"] = (
            "This version of the app does not run on this machine, or needs "
            "a newer Home Assistant."
        )
    return data


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookAppTool):
    """Tell everything about one installed app."""

    name = "spook__app_info"
    group = ToolGroup.APPS_AND_UPDATES
    icon = "mdi:package-variant-closed"
    title = "Show an app"
    description = (
        "Show one installed Home Assistant app (formerly add-on) in full: its "
        "state, version and whether an update waits, whether it starts on "
        "boot, updates itself, has the watchdog on, shows in the sidebar, and "
        "runs in protection mode, its web UI, and every option with its value, "
        "type, whether it is required, its choices or bounds, and the app's "
        "own name and description of it. Use it when someone asks about an app "
        "or add-on: whether it runs, its version, how it is configured, or "
        "which options it misses. Lists the required options that have no "
        "value. Passwords and other secrets are masked. For an app that is not "
        "installed, says so with what the store knows of it."
    )
    annotations = READ_ONLY
    doing = "read the app"
    parameters = probatio.Schema(
        {
            probatio.Required(
                "app",
                description=(
                    "The app, by its slug like 'core_mosquitto' (preferred), "
                    "or by its name like 'Mosquitto broker'."
                ),
            ): str,
        }
    )

    @override
    async def _async_run_with(
        self,
        hass: HomeAssistant,
        client: SupervisorClient,
        args: dict[str, Any],
        llm_context: LLMContext,
    ) -> ToolResult:
        """Show the app, or what the store knows of one not installed."""
        reference: str = args["app"]
        installed = await async_installed_apps(client)
        store, repositories = await async_store(client)
        if (app := find_app(installed, reference)) is not None:
            info = await client.addons.addon_info(app.slug)
            return ToolResult(
                data=_installed(
                    info, conversation_language(hass, llm_context), repositories
                )
            )

        if (in_store := find_app(store, reference)) is None:
            return unknown_app(
                UnknownAppError(
                    reference, close_matches([*installed, *store], reference)
                ),
                installed_only=False,
            )

        return ToolResult(
            data={
                **store_row(in_store, repositories),
                "installed": False,
                "note": (
                    "This app is not installed. It is in the app store, "
                    "under Settings > Apps > App store."
                ),
            }
        )
