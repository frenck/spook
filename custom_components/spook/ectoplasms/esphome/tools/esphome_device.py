"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.const import STATE_ON, STATE_UNAVAILABLE, STATE_UNKNOWN
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.llm import ToolResult

from ....llm_tools.base import READ_ONLY, AbstractSpookTool, ToolGroup, error
from ..builder import async_builder, async_configuration, configuration_file_names
from ..devices import (
    DISABLED,
    ESPHOME_DOMAIN,
    DeviceNotFoundError,
    EsphomeDevice,
    async_describe,
    async_device,
    async_device_of_entry,
    async_entries,
    async_resolved_from,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

# What an update entity tells about the firmware, from its state.
_UPDATE_ATTRIBUTES: Final = (
    "installed_version",
    "latest_version",
    "in_progress",
    "update_percentage",
    "skipped_version",
    "release_url",
    "release_summary",
)

# What a row of the list keeps: enough to pick the device to look at.
_LIST_KEYS: Final = (
    "device_id",
    "title",
    "name",
    "host",
    "available",
    "disabled_by",
    "unavailable_reason",
    "esphome_version",
    "project_name",
    "project_version",
)


def _updates(hass: HomeAssistant, found: EsphomeDevice) -> list[JsonObjectType]:
    """Return the firmware update entities of a device, with what they tell.

    ESPHome makes one from the Device Builder, for the firmware it would
    build now, under the device's MAC address. A device can have one of its
    own too, for firmware its project publishes. The config entry has the
    MAC address too, for when the entry does not run.
    """
    mac_address = (
        getattr(getattr(found.runtime, "device_info", None), "mac_address", None)
        or found.entry.unique_id
        or ""
    ).lower()
    updates: list[JsonObjectType] = []
    for entity in er.async_entries_for_config_entry(
        er.async_get(hass), found.entry.entry_id
    ):
        if entity.domain != "update":
            continue

        row: JsonObjectType = {
            "entity_id": entity.entity_id,
            "source": (
                "device_builder"
                if mac_address and entity.unique_id.lower() == mac_address
                else "device"
            ),
        }
        if entity.disabled_by is not None:
            row["update_available"] = None
            row["disabled_by"] = entity.disabled_by.value
            updates.append(row)
            continue

        state = hass.states.get(entity.entity_id)
        if state is None or state.state in (STATE_UNAVAILABLE, STATE_UNKNOWN):
            row["update_available"] = None
            row["state"] = state.state if state else None
            updates.append(row)
            continue

        row["update_available"] = state.state == STATE_ON
        for attribute in _UPDATE_ATTRIBUTES:
            if (value := state.attributes.get(attribute)) not in (None, ""):
                row[attribute] = value

        # An update entity of a project can come without any version, as
        # Everything Presence One 1.2.5 does: off, but it cannot tell.
        if "latest_version" not in row:
            row["update_available"] = None
            row["update_available_reason"] = (
                "The update entity knows no latest version, so it cannot tell."
            )
        updates.append(row)
    return updates


def _update_available(updates: list[JsonObjectType]) -> bool | None:
    """Return whether any update entity has an update, or None if none can tell."""
    told = [
        update["update_available"]
        for update in updates
        if update["update_available"] is not None
    ]
    return any(told) if told else None


def _list(hass: HomeAssistant) -> list[JsonObjectType]:
    """Return every ESPHome device, short, with whether it has an update."""
    devices: list[JsonObjectType] = []
    for entry in async_entries(hass):
        found = async_device_of_entry(entry)
        described = async_describe(hass, found)
        row: JsonObjectType = {
            key: described[key] for key in _LIST_KEYS if key in described
        }
        row["update_available"] = _update_available(_updates(hass, found))
        devices.append(row)
    return devices


def _next(row: JsonObjectType) -> str:
    """Return what to do next, for how the device is doing."""
    steps = []
    if row.get("disabled_by"):
        steps.append(DISABLED)
    elif row.get("available"):
        steps.append(
            "spook__esphome_logs to see what the device logs, when it acts weird."
        )
    else:
        steps.append(
            "The device is offline: have the person check its power and "
            "Wi-Fi. A device on deep sleep is only there when it is awake."
        )
    if _update_available(row["updates"]):
        steps.append(
            "A firmware update is there: Home Assistant's update.install on "
            "its update entity builds and installs it, after asking the "
            "person. It needs the device online."
        )
    return " ".join(steps)


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Tell what one ESPHome device runs, or list them all."""

    domain = ESPHOME_DOMAIN
    name = "spook__esphome_device"
    group = ToolGroup.TROUBLESHOOTING
    icon = "mdi:chip"
    title = "ESPHome device"
    description = (
        "One ESPHome device (an ESP32, ESP8266 or other ESPHome node) in "
        "depth: whether it is online, its ESPHome version and when its "
        "firmware was compiled, its project name and version, model, "
        "manufacturer, MAC address and IP address or host, whether it sleeps "
        "(deep sleep), its firmware update (OTA) entities with the installed "
        "and latest version, whether an update is in progress and its "
        "release notes, what the ESPHome Device Builder (dashboard) knows of "
        "it, and its YAML configuration when Home Assistant can read it, "
        "with secrets left as !secret references. Without a device ID, a "
        "short list of every ESPHome device. "
        "Use it when an ESPHome device acts up, to see its firmware version, "
        "whether it needs an update, or how it is configured. "
        "Installing an update is Home Assistant's update.install on the "
        "update entity. Use spook__esphome_logs for what the device logs."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "device_id",
                description=(
                    "The device ID of the ESPHome device. Leave out to list "
                    "every ESPHome device."
                ),
            ): str,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Read one device in depth, or list them all."""
        if (device_id := args.get("device_id")) is None:
            return ToolResult(data={"devices": _list(hass)})

        try:
            found = async_device(hass, device_id)
        except DeviceNotFoundError as err:
            return error(str(err))

        row: JsonObjectType = {
            **async_describe(hass, found),
            **async_resolved_from(hass, found, device_id),
            "updates": _updates(hass, found),
        }

        device_name = row.get("name") or found.entry.data.get("device_name")
        builder = async_builder(hass, device_name)
        row["device_builder"] = builder.device
        if builder.problem is not None:
            row["device_builder_reason"] = builder.problem

        configuration, problem = await async_configuration(
            hass,
            builder.addon_slug,
            configuration_file_names(builder.device, device_name),
        )
        row["configuration"] = configuration
        if problem is not None:
            row["configuration_reason"] = problem

        row["next"] = _next(row)
        return ToolResult(data=row)
