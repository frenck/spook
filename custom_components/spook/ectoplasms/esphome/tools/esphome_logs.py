"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.helpers.llm import ToolResult

from ....llm_tools.base import READ_ONLY, AbstractSpookTool, ToolGroup, error
from ..devices import (
    DISABLED,
    ESPHOME_DOMAIN,
    DeviceNotFoundError,
    async_describe,
    async_device,
    async_resolved_from,
)
from ..logs import (
    LOG_LEVELS,
    AlreadyListeningError,
    async_listen,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

DEFAULT_SECONDS: Final = 15
MAX_SECONDS: Final = 60

# Nothing heard at these levels is good news: what was not there.
_NOTHING_WRONG: Final = {
    "error": "No errors",
    "warn": "No errors or warnings",
}

# Logs only come over a connection: what is left for a device without one.
_OFFLINE: Final = (
    "The device is not connected to Home Assistant right now, so there are "
    "no logs to listen to. Have the person check its power and Wi-Fi. A "
    "device on deep sleep only connects when it wakes up. Logs from the "
    "moment it starts are in the ESPHome Device Builder, over USB, when the "
    "device does not get on the network at all."
)


def _next(row: JsonObjectType, *, dump_config: bool) -> str:
    """Return what to look at next, for what the logs showed."""
    device = "spook__esphome_device for its version, configuration and update."
    if not row.get("lines"):
        return device

    # The configuration dump starts with the lines a boot logs too.
    reboot = (
        "The startup lines at the top are the configuration dump asked for, "
        "not a reboot."
        if dump_config
        else "Startup lines that come again are a reboot."
    )
    return (
        "Read the lines marked [E] and [W] first: an error, a component "
        "marked failed, or a warning that a component took too long. "
        f"{reboot} {device}"
    )


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Listen to the logs of one ESPHome device for a little while."""

    domain = ESPHOME_DOMAIN
    name = "spook__esphome_logs"
    group = ToolGroup.TROUBLESHOOTING
    icon = "mdi:console-line"
    title = "ESPHome device logs"
    description = (
        "Listen to the live logs of one ESPHome device (an ESP32, ESP8266 "
        "or other ESPHome node) for a few seconds, and get the log lines "
        "back: errors, warnings, sensor readings, Wi-Fi drops, reboots, "
        "components that failed or take too long. Over the connection Home "
        "Assistant already has with it, at the level asked for; optionally "
        "with the configuration the device dumps. Colours stripped, "
        "secrets scrubbed, at most 500 lines. "
        "Use it when an ESPHome device acts weird, keeps rebooting, drops "
        "offline, reads wrong values or does not respond, to see what the "
        "device itself says. "
        "It waits the whole time asked, up to 60 seconds. A device that is "
        "offline has nothing to listen to. Use spook__esphome_device for its "
        "version, YAML configuration and firmware update."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Required(
                "device_id",
                description="The device ID of the ESPHome device.",
            ): str,
            probatio.Optional(
                "seconds",
                default=DEFAULT_SECONDS,
                description=(
                    f"How long to listen, in seconds. {DEFAULT_SECONDS} by "
                    f"default, at most {MAX_SECONDS}."
                ),
            ): probatio.All(int, probatio.Range(min=1, max=MAX_SECONDS)),
            probatio.Optional(
                "level",
                default="debug",
                description=(
                    "The least important level to include. debug by default; "
                    "verbose and very_verbose only show what the device's "
                    "configuration lets through."
                ),
            ): probatio.In(list(LOG_LEVELS)),
            probatio.Optional(
                "dump_config",
                default=False,
                description=(
                    "Ask the device to log its configuration first, as it "
                    "does at startup: which components it runs, and which "
                    "failed to set up."
                ),
            ): bool,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Listen to the device, and return what it said."""
        try:
            found = async_device(hass, args["device_id"])
        except DeviceNotFoundError as err:
            return error(str(err))

        row: JsonObjectType = {
            **async_describe(hass, found),
            **async_resolved_from(hass, found, args["device_id"]),
        }
        if found.runtime is None:
            row["lines"] = None
            row["lines_reason"] = found.problem
            return ToolResult(data=row)
        if not row["available"]:
            row["lines"] = None
            row["lines_reason"] = DISABLED if row.get("disabled_by") else _OFFLINE
            return ToolResult(data=row)

        try:
            heard = await async_listen(
                hass,
                found,
                seconds=args["seconds"],
                level=LOG_LEVELS[args["level"]],
                dump_config=args["dump_config"],
            )
        except AlreadyListeningError:
            return error(
                "Spook already listens to the logs of this device. Wait for "
                "that to finish, then ask again."
            )

        if heard.problem is not None:
            row["lines"] = None
            row["lines_reason"] = heard.problem
            return ToolResult(data=row)

        row["level"] = args["level"]
        row["seconds"] = args["seconds"]
        row["lines"] = heard.lines
        if heard.full:
            row["stopped_early"] = (
                f"Stopped listening at {len(heard.lines)} lines. A lower level, "
                "like info or warn, covers more time."
            )
        if not heard.lines and args["level"] in _NOTHING_WRONG:
            row["note"] = (
                f"{_NOTHING_WRONG[args['level']]} while Spook listened: a good "
                "sign, for that while."
            )
        elif not heard.lines:
            row["note"] = (
                "The device logged nothing at this level while Spook "
                "listened. Its configuration can set its logger to a less "
                "verbose level than asked for, and a sensor that only "
                "reports a change logs nothing while it does not change."
            )

        # The device can drop off while Spook listens: that is worth
        # telling, it is likely what the person sees too.
        if not getattr(found.runtime, "available", False):
            row["available"] = False
            row["disconnected_while_listening"] = True

        row["next"] = _next(row, dump_config=args["dump_config"])
        return ToolResult(data=row)
