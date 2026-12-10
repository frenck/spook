"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from aiohasupervisor import SupervisorBadRequestError
from aiohasupervisor.models import AddonState
import probatio

from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....llm_tools.base import ToolGroup, conversation_language, error
from ....system.apps import (
    AbstractSpookAppTool,
    UnknownAppError,
    async_store,
    close_matches,
    describe_app_options,
    find_app,
    start_on_boot,
    supervisor_message,
    unknown_app,
)

if TYPE_CHECKING:
    from aiohasupervisor import SupervisorClient

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


def _next(required_but_empty: list[str], *, running: bool) -> str:
    """Return what to do now that the app is there."""
    if running:
        return "The app is installed and running. spook__app_info shows it in full."

    if required_but_empty:
        return (
            "The app is installed, not started. Some options are required and "
            "have no value: the app does not start until they are set. "
            "spook__app_info shows every option. Set them on the app's page "
            "under Settings > Apps, then start it there."
        )
    return (
        "The app is installed, not started. spook__app_info shows its "
        "options. Start it on its page under Settings > Apps."
    )


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookAppTool):
    """Install an app from the app store."""

    name = "spook__app_install"
    group = ToolGroup.APPS_AND_UPDATES
    icon = "mdi:package-variant-closed-plus"
    title = "Install an app"
    description = (
        "Install a Home Assistant app (formerly add-on) from the app store, by "
        "its slug or name. Use it when someone wants to install or add an app "
        "or add-on, like Mosquitto, Node-RED or Z-Wave JS. For custom "
        "integrations, cards and themes, use spook__marketplace_install "
        "instead. Waits until it is installed, which can take minutes: the "
        "Supervisor downloads, or sometimes builds, the app. Does not start "
        "it. Returns the installed version, whether it starts on boot, and the "
        "required options that are still empty. Refuses an app that is already "
        "installed, or that does not run on this machine, with the reason. "
        "spook__app_search finds the slug."
    )
    # Installing twice is refused, not repeated.
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=False, open_world=False
    )
    doing = "install the app"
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
        """Install the app, then read back what it is like now."""
        reference: str = args["app"]
        store, _ = await async_store(client)
        if (app := find_app(store, reference)) is None:
            return unknown_app(
                UnknownAppError(reference, close_matches(store, reference)),
                installed_only=False,
            )

        if app.installed:
            return error(
                f"{app.name} ({app.slug}) is installed already, version "
                f"{app.version}. Nothing was installed. spook__app_info shows it."
            )

        # The Supervisor checks this itself when installing too. Asked
        # first, the reason it gives comes back as it is, before anything
        # is downloaded.
        try:
            await client.store.addon_availability(app.slug)
        except SupervisorBadRequestError as err:
            reason = supervisor_message(str(err)) or "the Supervisor gave no reason"
            return error(
                f"{app.name} ({app.slug}) can not be installed on this "
                f"machine: {reason}. Nothing was installed."
            )
        if not app.available:
            return error(
                f"{app.name} ({app.slug}) does not run on this machine, or "
                "needs a newer Home Assistant. Nothing was installed."
            )

        await client.store.install_addon(app.slug)

        info = await client.addons.addon_info(app.slug)
        _, required_but_empty = describe_app_options(
            info, conversation_language(hass, llm_context)
        )
        running = info.state == AddonState.STARTED
        return ToolResult(
            data={
                "action": "installed",
                "slug": info.slug,
                "name": info.name,
                "version": info.version,
                "state": str(info.state),
                "running": running,
                "start_on_boot": start_on_boot(info),
                "required_but_empty": required_but_empty,
                "next": _next(required_but_empty, running=running),
            }
        )
