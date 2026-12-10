"""Spook - Your homie."""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....const import LOGGER
from ....llm_tools.base import DEFAULT_LIMIT, AbstractSpookTool, ToolGroup
from ..nodes import (
    CONNECTION_DROPPED,
    ZWAVE_JS_DOMAIN,
    NodeNotFoundError,
    async_describe_node,
    async_node_of_device,
    caller_cancelled,
)

if TYPE_CHECKING:
    from zwave_js_server.model.node import Node

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

# Home Assistant's MCP server cancels a tool call that runs past 60 seconds
# (TIMEOUT in homeassistant/components/mcp_server/http.py), and the
# assistant then gets nothing at all, not even the pings that were done.
# A node that is awake but out of reach can keep the driver busy for a
# while, so the pings stop within this, with room to spare.
TOOL_BUDGET: Final = 45

_OUT_OF_TIME = "Not pinged: Spook's time for this call ran out first."


def _row(
    described: JsonObjectType,
    *,
    pinged: bool,
    responded: bool | None = None,
    status: str | None = None,
) -> JsonObjectType:
    """Return one device's row, with the same keys every time.

    Next to them an error when something failed, or a reason when it was
    not pinged on purpose.
    """
    return {
        "device_id": described.get("device_id"),
        "node_id": described.get("node_id"),
        "name": described.get("name"),
        "pinged": pinged,
        "responded": responded,
        "status": status,
    }


async def _async_ping_node(
    node: Node, described: JsonObjectType, left: float
) -> JsonObjectType:
    """Ping one node over the radio, waiting at most `left` seconds."""
    # pylint: disable-next=import-outside-toplevel
    from zwave_js_server.exceptions import BaseZwaveJSServerError  # noqa: PLC0415

    try:
        async with asyncio.timeout(left):
            responded = await node.async_ping()
    # Stopping the wait leaves nothing behind: the client drops its record
    # of the command, and ignores an answer that comes in after. The driver
    # is not told, and finishes the ping by itself.
    except TimeoutError:
        return {
            **_row(described, pinged=True),
            "error": (
                f"Spook stopped waiting: its time for this call, {TOOL_BUDGET} "
                "seconds, ran out before the node answered."
            ),
        }
    # The client cancels what it waits for when its connection drops. That
    # is this ping failing, unless the tool itself is stopped.
    except asyncio.CancelledError:
        if caller_cancelled():
            raise
        return {**_row(described, pinged=True), "error": CONNECTION_DROPPED}
    # The network can fail in any way, and one node failing is no reason to
    # leave the rest alone.
    # pylint: disable-next=broad-exception-caught
    except Exception as err:  # noqa: BLE001
        # Z-Wave JS refusing or losing its connection is told. Anything else
        # is a bug, for the log.
        if not isinstance(err, (BaseZwaveJSServerError, HomeAssistantError)):
            LOGGER.exception("Pinging Z-Wave node %s failed", node.node_id)
        return {
            **_row(described, pinged=True),
            "error": str(err) or type(err).__name__,
        }

    return _row(
        described,
        pinged=True,
        responded=responded,
        status=node.status.name.lower(),
    )


async def _async_ping(
    hass: HomeAssistant,
    device_id: str,
    pinged: dict[tuple[str, int], str],
    ends: float,
) -> JsonObjectType:
    """Ping the node of one device, and return whether it answered.

    The node is found right before its ping, not up front: the pings
    before it take their time, and the network can lose the node, or its
    server, in the meantime. A node is pinged once, also when two of the
    devices asked for are the same node, like a device and one of its
    endpoints.

    The ping stops at `ends`, the time on the event loop where the budget
    of the tool runs out.
    """
    try:
        entry, node = async_node_of_device(hass, device_id)
    except NodeNotFoundError as err:
        return {**_row({"device_id": device_id}, pinged=False), "error": str(err)}

    described = {**async_describe_node(hass, node), "device_id": device_id}
    status = node.status.name.lower()

    if (earlier := pinged.get((entry.entry_id, node.node_id))) is not None:
        return {
            **_row(described, pinged=False, status=status),
            "reason": f"The same node as device {earlier}: pinged once, there.",
        }

    # Z-Wave JS holds a command for a sleeping node until it wakes up, which
    # can be hours away. The ping would wait all that time, and every node
    # after it with it.
    if status == "asleep":
        return {
            **_row(described, pinged=False, status=status),
            "reason": "Not pinged: it is asleep, and only answers once it wakes up.",
        }

    if (left := ends - asyncio.get_running_loop().time()) <= 0:
        return {**_row(described, pinged=False, status=status), "reason": _OUT_OF_TIME}

    pinged[entry.entry_id, node.node_id] = device_id
    return await _async_ping_node(node, described, left)


def _next(results: list[JsonObjectType], requested: list[str]) -> str:
    """Return what to call now: the devices Spook ran out of time for, then why."""
    late = [
        device_id
        for device_id, row in zip(requested, results, strict=True)
        if row.get("reason") == _OUT_OF_TIME
    ]
    steps = []
    if late:
        steps.append(
            "spook__zwave_ping again with device_ids "
            f"{', '.join(late)}: Spook ran out of time before it reached them"
        )
    steps.append(
        "spook__zwave_node with a device_id for why one did not respond: its "
        "routes, signal and dropped commands"
    )
    return "; ".join(steps) + "."


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Ping Z-Wave devices, and tell which answered."""

    domain = ZWAVE_JS_DOMAIN
    name = "spook__zwave_ping"
    group = ToolGroup.TROUBLESHOOTING
    icon = "mdi:z-wave"
    title = "Ping Z-Wave devices"
    description = (
        "Ping the nodes of one or more Z-Wave devices, one after the other, "
        "and tell for each whether it responded and its node status after. "
        "Use it when someone asks whether a Z-Wave device is reachable or "
        "alive, or to revive a node marked dead. "
        "A node that is asleep is not pinged: it would only answer once it "
        f"wakes up. Spook answers within {TOOL_BUDGET} seconds: devices it "
        "did not get to are told, to ping in another call. One that fails "
        "does not stop the rest. Use "
        "spook__zwave_network to find the nodes that are dead."
    )
    # Sends a frame over the radio. Changes nothing that stays.
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=True, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "device_ids",
                description=(
                    f"The device IDs of the Z-Wave devices, at most {DEFAULT_LIMIT}."
                ),
            ): probatio.All([str], probatio.Length(min=1, max=DEFAULT_LIMIT)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Ping each node, one at a time, within the budget of the tool.

        Never side by side: a Z-Wave network is one radio, and every node on
        it waits for the one before.
        """
        ends = asyncio.get_running_loop().time() + TOOL_BUDGET
        pinged: dict[tuple[str, int], str] = {}
        requested = list(dict.fromkeys(args["device_ids"]))
        results = [
            await _async_ping(hass, device_id, pinged, ends) for device_id in requested
        ]
        return ToolResult(data={"results": results, "next": _next(results, requested)})
