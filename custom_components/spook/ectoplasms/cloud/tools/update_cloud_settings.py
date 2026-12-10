"""Spook - Your homie."""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....llm_tools.base import AbstractSpookTool, ToolGroup, error
from ....llm_tools.cloud import CLOUD_DOMAIN, CLOUD_INTERNALS, signed_in_cloud

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

# How long the cloud's own settings page waits for Alexa to answer.
_ALEXA_TIMEOUT: Final = 10

# Each switch this tool takes, and the preference of the cloud it is. The
# preferences read it back by the same name they are updated with.
_SWITCHES: Final = {
    "remote_access": "remote_enabled",
    "alexa": "alexa_enabled",
    "alexa_report_state": "alexa_report_state",
    "google_assistant": "google_enabled",
    "google_report_state": "google_report_state",
    "webrtc_ice_servers": "cloud_ice_servers_enabled",
}

_DESCRIPTIONS: Final = {
    "remote_access": (
        "Remote access: reach this Home Assistant from anywhere through Home "
        "Assistant Cloud. Off closes that way in, at once."
    ),
    "alexa": "Amazon Alexa through Home Assistant Cloud.",
    "alexa_report_state": (
        "Have Home Assistant tell Alexa when an entity changes, so the Alexa "
        "app is up to date and routines can start on it. Turning it on "
        "checks with Amazon that the Alexa skill is linked."
    ),
    "google_assistant": "Google Assistant through Home Assistant Cloud.",
    "google_report_state": (
        "Have Home Assistant tell Google when an entity changes, so the "
        "Google Home app is up to date without asking."
    ),
    "webrtc_ice_servers": (
        "Let cameras stream over WebRTC through the cloud's relay servers "
        "when a direct connection does not work."
    ),
}


async def _async_alexa_refusal(cloud: Any) -> str | None:
    """Return why Alexa cannot report state, None when it can.

    What the cloud's own settings page checks before it turns this on: that
    Amazon hands out a token, which it only does to a linked skill. The
    answer is kept, so Alexa knows whether it may send.
    """
    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components.alexa import errors as alexa_errors  # noqa: PLC0415

    alexa_config = await cloud.client.get_alexa_config()
    try:
        async with asyncio.timeout(_ALEXA_TIMEOUT):
            await alexa_config.async_get_access_token()
    except TimeoutError:
        return "Amazon did not answer in time. Nothing was changed."
    except alexa_errors.NoTokenAvailable, alexa_errors.RequireRelink:
        await alexa_config.set_authorized(False)
        return (
            "The Home Assistant skill is not linked in the Alexa app. Link "
            "it again there first, then turn report state on. Nothing was "
            "changed."
        )

    await alexa_config.set_authorized(True)
    return None


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Switch what Home Assistant Cloud does on or off."""

    domain = CLOUD_DOMAIN
    name = "spook__update_cloud_settings"
    group = ToolGroup.VOICE_AND_AI
    icon = "mdi:cloud-cog-outline"
    title = "Change Home Assistant Cloud settings"
    description = (
        "Switch parts of Home Assistant Cloud (Nabu Casa) on or off, like "
        "its settings page does. Use it when someone wants to turn remote "
        "access or the remote UI on or off, connect or disconnect from "
        "outside, switch Alexa or Google Assistant through the cloud on or "
        "off, turn report state for Alexa or Google on or off, or let "
        "cameras use the cloud's WebRTC relay servers. Give only what "
        "changes. remote_access off closes that way in at once; on opens "
        "this Home Assistant to the internet at its remote URL. "
        "alexa_report_state on first checks with Amazon that the Alexa "
        "skill is linked, and refuses if not. Every switch is undone by "
        "setting it back. Says what changed and what already was that way. "
        "Not here: signing in or out, the secure devices PIN, and the "
        "subscription, which stay on the Home Assistant Cloud page. Read "
        "the current state with spook__cloud_status."
    )
    # Remote access and Alexa talk to Nabu Casa and Amazon.
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=True, open_world=True
    )
    parameters = probatio.Schema(
        {
            probatio.Optional(switch, description=description): probatio.All(
                # Pylint reads the validator factory as the validator itself.
                # pylint: disable-next=no-value-for-parameter
                probatio.Boolean(),
                bool,
            )
            for switch, description in _DESCRIPTIONS.items()
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Change what was asked, through the cloud's own preferences."""
        if not (wanted := {key: args[key] for key in _SWITCHES if key in args}):
            return error(
                f"Nothing to change: give one or more of {', '.join(_SWITCHES)}."
            )

        cloud, refusal = signed_in_cloud(hass)
        if refusal is not None:
            return error(refusal)

        try:
            prefs = cloud.client.prefs
            current = {
                switch: bool(getattr(prefs, attribute))
                for switch, attribute in _SWITCHES.items()
                if switch in wanted
            }
        except CLOUD_INTERNALS as err:
            return error(
                "Home Assistant Cloud could not be read: "
                f"{type(err).__name__}. Nothing was changed."
            )

        changing = {
            switch: value
            for switch, value in wanted.items()
            if current[switch] != value
        }

        try:
            if changing.get("alexa_report_state") and (
                alexa_refusal := await _async_alexa_refusal(cloud)
            ):
                return error(alexa_refusal)

            if changing:
                await prefs.async_update(
                    **{_SWITCHES[switch]: value for switch, value in changing.items()}
                )
        except CLOUD_INTERNALS as err:
            return error(
                "Home Assistant Cloud did not take the change: "
                f"{type(err).__name__}. Its settings page can."
            )

        data: JsonObjectType = {
            "changed": {
                switch: {"from": current[switch], "to": value}
                for switch, value in changing.items()
            },
            "already_that_way": sorted(set(wanted) - set(changing)),
        }
        if "remote_access" in changing:
            data["note"] = (
                "Remote access connects or disconnects in the background. "
                "spook__cloud_status says whether it is connected now."
            )
        return ToolResult(data=data)
