"""Spook - Your homie."""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....const import LOGGER
from ....llm_tools import DEFAULT_LIMIT, AbstractSpookTool
from ..nodes import (
    CONNECTION_DROPPED,
    ZWAVE_JS_DOMAIN,
    NodeNotFoundError,
    async_describe_node,
    async_node_of_device,
    caller_cancelled,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType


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


async def _async_ping(
    hass: HomeAssistant, device_id: str, pinged: dict[tuple[str, int], str]
) -> JsonObjectType:
    """Ping the node of one device, and return whether it answered.

    The node is found right before its ping, not up front: the pings
    before it take their time, and the network can lose the node, or its
    server, in the meantime. A node is pinged once, also when two of the
    devices asked for are the same node, like a device and one of its
    endpoints.
    """
    # pylint: disable-next=import-outside-toplevel
    from zwave_js_server.exceptions import BaseZwaveJSServerError  # noqa: PLC0415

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

    pinged[entry.entry_id, node.node_id] = device_id
    try:
        responded = await node.async_ping()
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


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Ping Z-Wave devices, and tell which answered."""

    domain = ZWAVE_JS_DOMAIN
    name = "spook__zwave_ping"
    title = "Ping Z-Wave devices"
    description = (
        "Ping the nodes of one or more Z-Wave devices, one after the other, "
        "and tell for each whether it responded and its node status after. "
        "A node that is asleep is not pinged: it would only answer once it "
        "wakes up. One that fails does not stop the rest. Use "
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
        """Ping each node, one at a time.

        Never side by side: a Z-Wave network is one radio, and every node on
        it waits for the one before.
        """
        pinged: dict[tuple[str, int], str] = {}
        results = [
            await _async_ping(hass, device_id, pinged)
            for device_id in dict.fromkeys(args["device_ids"])
        ]
        return ToolResult(
            data={
                "results": results,
                "next": (
                    "spook__zwave_node with a device_id for why one did not "
                    "respond: its routes, signal and dropped commands."
                ),
            }
        )
