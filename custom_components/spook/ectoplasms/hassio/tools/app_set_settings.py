"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

from aiohasupervisor import SupervisorError
from aiohasupervisor.models import (
    AddonBoot,
    AddonBootConfig,
    AddonsOptions,
    AddonsSecurityOptions,
)
import probatio

from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....llm_tools.base import ToolGroup, error
from ....system.apps import (
    AbstractSpookAppTool,
    async_resolve_installed_app,
    supervisor_message,
)

if TYPE_CHECKING:
    from aiohasupervisor import SupervisorClient
    from aiohasupervisor.models import InstalledAddonComplete

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

# The settings this tool takes, in the order the app's page shows them.
_SETTINGS: Final = (
    "start_on_boot",
    "watchdog",
    "auto_update",
    "show_in_sidebar",
    "protection_mode",
)


def _settings(info: InstalledAddonComplete) -> dict[str, bool | None]:
    """Return the settings of an app as this tool names them.

    Show in sidebar is None for an app without one: it does not open
    inside Home Assistant.
    """
    return {
        "start_on_boot": info.boot == AddonBoot.AUTO,
        "watchdog": info.watchdog,
        "auto_update": info.auto_update,
        "show_in_sidebar": bool(info.ingress_panel) if info.ingress else None,
        "protection_mode": info.protected,
    }


def _refusal(info: InstalledAddonComplete, asked: dict[str, bool]) -> str | None:
    """Return why a setting asked for can not change on this app, if it can not."""
    current = _settings(info)
    if (
        "start_on_boot" in asked
        and asked["start_on_boot"] != current["start_on_boot"]
        and info.boot_config == AddonBootConfig.MANUAL_ONLY
    ):
        return (
            f"{info.name} is only ever started by hand. The app itself sets "
            "that, so it can not start on boot."
        )
    if "show_in_sidebar" in asked and not info.ingress:
        return (
            f"{info.name} does not open inside Home Assistant, so it has no "
            "sidebar item to show."
        )
    return None


def _options(changes: dict[str, bool]) -> AddonsOptions | None:
    """Return what the Supervisor is sent for the settings that change.

    Only those: a setting it is not sent stays as it is.
    """
    fields: dict[str, Any] = {}
    if "start_on_boot" in changes:
        fields["boot"] = (
            AddonBoot.AUTO if changes["start_on_boot"] else AddonBoot.MANUAL
        )
    if "watchdog" in changes:
        fields["watchdog"] = changes["watchdog"]
    if "auto_update" in changes:
        fields["auto_update"] = changes["auto_update"]
    if "show_in_sidebar" in changes:
        fields["ingress_panel"] = changes["show_in_sidebar"]
    return AddonsOptions(**fields) if fields else None


def _answer(
    info: InstalledAddonComplete,
    asked: dict[str, bool],
    before: dict[str, bool | None],
    after: dict[str, bool | None],
) -> JsonObjectType:
    """Return each setting asked for: before and after, or unchanged.

    After is what the Supervisor holds now, read back. A setting it did not
    take is said to be not applied, never shown as if it were.
    """
    settings: JsonObjectType = {}
    not_applied: list[str] = []
    for name, value in asked.items():
        if before[name] == value:
            settings[name] = {"value": before[name], "unchanged": True}
            continue

        settings[name] = {"before": before[name], "after": after[name]}
        if after[name] != value:
            settings[name]["asked"] = value
            settings[name]["applied"] = False
            not_applied.append(name)

    data: JsonObjectType = {"slug": info.slug, "name": info.name, "settings": settings}
    if not_applied:
        data["not_applied_note"] = (
            f"The Supervisor did not apply {', '.join(not_applied)}: read "
            "back, it is not as asked. Its log may say why."
        )

    if before["protection_mode"] and after["protection_mode"] is False:
        data["protection_note"] = (
            f"Protection mode is off: from its next start, {info.name} gets "
            "the extra access to the system it asks for, like full access to "
            "the hardware, the host's processes or Docker. Only for an app "
            "whose documentation asks for it. Turn it back on when it is not "
            "needed."
        )
    return data


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookAppTool):
    """Change the switches on the page of one installed app."""

    name = "spook__app_set_settings"
    group = ToolGroup.APPS_AND_UPDATES
    icon = "mdi:cog-outline"
    title = "Change the settings of an app"
    description = (
        "Change the settings on the page of one installed Home Assistant app "
        "(formerly add-on): start on boot, watchdog, auto update, show in "
        "sidebar, and protection mode. Use it when someone wants an app or "
        "add-on to start at boot, restart when it crashes, update "
        "automatically, or show in or leave the sidebar. Only the settings "
        "given change. Answers with each one before and after, as read back "
        "from the Supervisor: one it did not apply says so. A setting already "
        "as asked is unchanged, not an error. For the options on its "
        "Configuration tab, use spook__app_set_options instead."
    )
    # The same settings asked twice leave the app the same.
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=True, open_world=False
    )
    doing = "change the app's settings"
    parameters = probatio.Schema(
        {
            probatio.Required(
                "app",
                description=(
                    "The app, by its slug like 'core_mosquitto' (preferred), "
                    "or by its name like 'Mosquitto broker'."
                ),
            ): str,
            probatio.Optional(
                "start_on_boot",
                description="Start the app when the system starts.",
            ): bool,
            probatio.Optional(
                "watchdog",
                description="Start the app again when it crashes.",
            ): bool,
            probatio.Optional(
                "auto_update",
                description="Update the app on its own when a new version is out.",
            ): bool,
            probatio.Optional(
                "show_in_sidebar",
                description=(
                    "Show the app in the sidebar. Only for an app that opens "
                    "inside Home Assistant."
                ),
            ): bool,
            probatio.Optional(
                "protection_mode",
                description=(
                    "Keep the app from reaching more of the system than it "
                    "needs. Only turn it off when the app's documentation "
                    "asks for it."
                ),
            ): bool,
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
        """Send only what changes, then read it back."""
        asked = {name: args[name] for name in _SETTINGS if name in args}
        if not asked:
            return error(
                "Nothing to change: give at least one of "
                f"{', '.join(_SETTINGS)}. Nothing changed."
            )

        app = await async_resolve_installed_app(client, args["app"])
        info = await client.addons.addon_info(app.slug)
        if (refusal := _refusal(info, asked)) is not None:
            return error(f"{refusal} Nothing changed.")

        before = _settings(info)
        changes = {
            name: value for name, value in asked.items() if before[name] != value
        }

        if (options := _options(changes)) is not None:
            await client.addons.set_addon_options(app.slug, options)
        if "protection_mode" in changes:
            try:
                await client.addons.set_addon_security(
                    app.slug,
                    AddonsSecurityOptions(protected=changes["protection_mode"]),
                )
            except SupervisorError as err:
                if options is None:
                    raise
                # The others are saved already, and that is not hidden.
                # What is true now is read back, not assumed.
                reason = supervisor_message(str(err)) or type(err).__name__
                after = _settings(await client.addons.addon_info(app.slug))
                return ToolResult(
                    data={
                        "error": (
                            f"The Supervisor saved the other settings of "
                            f"{info.name}, but could not change protection "
                            f"mode: {reason}. Each setting below is as it "
                            "is now."
                        ),
                        **_answer(info, asked, before, after),
                    },
                    error=True,
                )

        after = (
            _settings(await client.addons.addon_info(app.slug)) if changes else before
        )
        return ToolResult(data=_answer(info, asked, before, after))
