"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.helpers.llm import ToolResult

from ....llm_tools.base import READ_ONLY, AbstractSpookTool, ToolGroup, error
from ..nodes import (
    ZWAVE_JS_DOMAIN,
    NodeNotFoundError,
    async_describe_node,
    async_node_of_device,
    node_status,
)

if TYPE_CHECKING:
    from collections.abc import Callable

    from zwave_js_server.model.node import Node
    from zwave_js_server.model.statistics import RouteStatistics

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType, JsonValueType


def _rssi(row: JsonObjectType, read: Callable[[], int | None]) -> None:
    """Write down the signal strength, or the error the radio gave instead.

    Z-Wave JS raises for an RSSI that is an error code. Which error is a
    fact worth telling: no signal is not the same as not measured.
    """
    # pylint: disable-next=import-outside-toplevel
    from zwave_js_server.exceptions import RssiErrorReceived  # noqa: PLC0415

    try:
        rssi = read()
    except RssiErrorReceived as err:
        row["rssi_error"] = err.error.name.lower()
        return

    if rssi is not None:
        row["rssi"] = rssi


def _repeater_rssi(route: RouteStatistics) -> list[JsonValueType]:
    """Return the signal strength at each repeater, an error code by its name.

    Z-Wave JS raises for the whole list when one of them is an error code,
    so the list is read as it came then.
    """
    # pylint: disable-next=import-outside-toplevel
    from zwave_js_server.const import RssiError  # noqa: PLC0415

    # pylint: disable-next=import-outside-toplevel
    from zwave_js_server.exceptions import RepeaterRssiErrorReceived  # noqa: PLC0415

    try:
        return list(route.repeater_rssi)
    except RepeaterRssiErrorReceived:
        errors = {error.value: error.name.lower() for error in RssiError}
        return [errors.get(rssi, rssi) for rssi in route.data.get("repeaterRSSI", [])]


def _route(hass: HomeAssistant, node: Node, route: RouteStatistics) -> JsonObjectType:
    """Return a route a node used, with the nodes that repeated for it.

    Read as node IDs, not through the library's own nodes: a repeater can
    have left the network since, and the library then fails on all of them.
    """
    driver = node.client.driver
    known = driver.controller.nodes if driver is not None else {}

    def _node_ref(node_id: int) -> JsonObjectType:
        if (found := known.get(int(node_id))) is not None:
            return async_describe_node(hass, found)
        return {"node_id": node_id}

    row: JsonObjectType = {"protocol_data_rate": route.protocol_data_rate.name.lower()}
    _rssi(row, lambda: route.rssi)
    row["repeaters"] = [
        _node_ref(node_id) for node_id in route.data.get("repeaters", [])
    ]
    if repeater_rssi := _repeater_rssi(route):
        row["repeater_rssi"] = repeater_rssi
    if failed_between := route.data.get("routeFailedBetween"):
        row["route_failed_between"] = [_node_ref(node_id) for node_id in failed_between]

    return row


def _statistics(hass: HomeAssistant, node: Node) -> JsonObjectType:
    """Return what the network counted for a node, and how it reached it."""
    statistics = node.statistics
    row: JsonObjectType = {
        "commands_tx": statistics.commands_tx,
        "commands_rx": statistics.commands_rx,
        "commands_dropped_tx": statistics.commands_dropped_tx,
        "commands_dropped_rx": statistics.commands_dropped_rx,
        "timeout_response": statistics.timeout_response,
    }
    _rssi(row, lambda: statistics.rssi)
    if statistics.rtt is not None:
        row["rtt"] = statistics.rtt

    for key, route in (
        ("last_working_route", statistics.lwr),
        ("next_to_last_working_route", statistics.nlwr),
    ):
        if route is not None:
            row[key] = _route(hass, node, route)

    return row


def _power(node: Node) -> JsonObjectType:
    """Return what powers a node, and its battery when it has one.

    The power source is worked out, not read: Z-Wave has no single value
    for it. So it comes with what it was worked out from, and is "unknown"
    where the signs disagree: some battery devices listen all the time.
    """
    # pylint: disable-next=import-outside-toplevel
    from zwave_js_server.const import CommandClass  # noqa: PLC0415

    # pylint: disable-next=import-outside-toplevel
    from zwave_js_server.const.command_class.notification import (  # noqa: PLC0415
        PowerManagementNotificationEvent,
    )

    # pylint: disable-next=import-outside-toplevel
    from zwave_js_server.model.value import get_value_id_str  # noqa: PLC0415

    def _value(
        command_class: int, property_: str, property_key: str | None = None
    ) -> Any:
        value = node.values.get(
            get_value_id_str(node, command_class, property_, property_key=property_key)
        )
        return None if value is None else value.value

    battery = {
        key: value
        for key in ("level", "backup", "disconnected")
        if (value := _value(CommandClass.BATTERY, key)) is not None
    }
    has_battery = bool(battery) or any(
        command_class.id == CommandClass.BATTERY
        for command_class in node.command_classes
    )
    mains_status = _value(CommandClass.NOTIFICATION, "Power Management", "Mains status")
    listening = bool(node.is_listening)

    # The first sign that settles it, strongest first.
    if (
        mains_status
        == PowerManagementNotificationEvent.MAINS_STATUS_AC_MAINS_RE_CONNECTED
    ):
        source, derived_from = "mains", "mains_status"
    elif (
        mains_status
        == PowerManagementNotificationEvent.MAINS_STATUS_AC_MAINS_DISCONNECTED
    ):
        source, derived_from = "battery", "mains_status"
    elif battery.get("backup") is True:
        source, derived_from = "mains", "battery_is_backup"
    elif has_battery and not listening:
        source, derived_from = "battery", "battery_and_sleeps"
    elif not has_battery and listening:
        source, derived_from = "mains", "no_battery_and_always_listening"
    elif has_battery:
        source, derived_from = "unknown", "battery_and_always_listening"
    else:
        source, derived_from = "unknown", "no_battery_and_sleeps"

    power: JsonObjectType = {
        "power_source": source,
        "power_source_derived_from": derived_from,
    }
    if battery:
        power["battery"] = battery
    return power


def _node(hass: HomeAssistant, node: Node) -> JsonObjectType:
    """Return everything this tool tells about one node."""
    device_config = node.device_config
    row: JsonObjectType = {
        **async_describe_node(hass, node),
        **node_status(node),
        "manufacturer": device_config.manufacturer,
        "product_label": device_config.label,
        "product_description": device_config.description,
        "firmware_version": node.firmware_version,
        "is_controller_node": node.is_controller_node,
        "is_listening": node.is_listening,
        "is_routing": node.is_routing,
    }
    if (security_class := node.highest_security_class) is not None:
        row["highest_security_class"] = security_class.name.lower()

    # Before its interview is complete, what a node holds cannot be trusted:
    # a battery level can be one from before, or not there yet.
    if node.ready:
        row.update(_power(node))

    row["statistics"] = _statistics(hass, node)
    return row


def _next(row: JsonObjectType) -> str:
    """Return what to call now, for what this node needs."""
    if row["is_controller_node"]:
        return (
            "Nothing for this node itself: it is the controller, Home "
            "Assistant's own end of the network. spook__zwave_network tells "
            "how the network is doing."
        )

    steps = []
    # A sleeping node holds a ping until it wakes up.
    if row["status"] == "dead":
        steps.append("spook__zwave_ping to see whether it answers now")
    elif row["status"] != "asleep":
        steps.append("spook__zwave_ping to check it answers")

    if row["interview_complete"]:
        steps.append(
            "the action zwave_js.reinterview_node to interview it again, "
            "after a firmware update or when its values look wrong"
        )
    elif not row["interview_in_progress"]:
        steps.append(
            "the action zwave_js.reinterview_node to interview it again, "
            "once the person agrees"
        )

    steps.append("spook__zwave_config_parameters for its settings")
    return "; ".join(steps) + "."


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Tell how one Z-Wave node is doing, and how the network reaches it."""

    domain = ZWAVE_JS_DOMAIN
    name = "spook__zwave_node"
    group = ToolGroup.TROUBLESHOOTING
    icon = "mdi:z-wave"
    title = "Z-Wave node"
    description = (
        "One Z-Wave device in depth: its node status, interview, when it was "
        "last seen, battery, manufacturer, product and firmware, highest "
        "security class, whether it listens and routes, and the network's "
        "statistics for it: commands sent, received, dropped and timed out, "
        "RSSI in dBm, round-trip time in ms, and its last working and "
        "next-to-last working routes with the repeaters on them. "
        "Use it when one Z-Wave device is slow, dead, unreliable or drops "
        "commands, to see its signal, battery, firmware, security and its "
        "route through the mesh. "
        "Statistics "
        "count since the Z-Wave JS server started. The power source is "
        "worked out, not read: power_source_derived_from says from what. Use "
        "spook__zwave_network to find the nodes with a problem."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Required(
                "device_id",
                description="The device ID of the Z-Wave device.",
            ): str,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Read the node of the device, as the network knows it now."""
        try:
            _, node = async_node_of_device(hass, args["device_id"])
        except NodeNotFoundError as err:
            return error(str(err))

        row = _node(hass, node)
        return ToolResult(data={**row, "next": _next(row)})
