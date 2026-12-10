"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....llm_tools.base import DEFAULT_LIMIT, AbstractSpookTool, ToolGroup
from ..nodes import (
    MATTER_DOMAIN,
    TOOL_BUDGET,
    Budget,
    NodeNotFoundError,
    async_ask,
    async_describe_node,
    async_node_of_device,
    resolved_from,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

# How long a ping takes is up to the server; the client waits without a
# limit of its own. Read in the source of both servers:
#
# - python-matter-server looks the node up in mDNS for up to three seconds,
#   then pings all its addresses at once, for up to ten seconds each, or a
#   minute for a node whose Thread role is sleepy end device.
# - The OHF Matter Server (matterjs-server) looks the node up again, then
#   pings all its addresses at once for up to ten seconds each.
#
# A sleepy node that does not answer outlasts the budget of the tool on
# the first: it is told as Spook running out of time, not as no answer.

_OUT_OF_TIME = "Not pinged: Spook's time for this call ran out first."


def _row(
    described: JsonObjectType,
    *,
    pinged: bool,
    responded: bool | None = None,
    addresses: dict[str, bool] | None = None,
) -> JsonObjectType:
    """Return one device's row, with the same keys every time.

    Next to them an error when something failed, or a reason when it was
    not pinged on purpose, and where a device led to the node it is on.
    """
    return {
        "device_id": described.get("device_id"),
        "name": described.get("name"),
        "node_id": described.get("node_id"),
        "pinged": pinged,
        "responded": responded,
        "addresses": addresses,
    }


async def _async_ping(
    hass: HomeAssistant, device_id: str, pinged: dict[int, str], budget: Budget
) -> JsonObjectType:
    """Ping the node of one device, and return which of its addresses answered.

    The node is found right before its ping, not up front: the pings before
    it take their time, and the server can drop the node, or the
    connection, in the meantime. Nothing is awaited between finding it and
    pinging it. A node is pinged once, also when two of the devices asked
    for are on the same node, like two devices of one bridge.
    """
    try:
        adapter, node = async_node_of_device(hass, device_id)
    except NodeNotFoundError as err:
        return {**_row({"device_id": device_id}, pinged=False), "error": str(err)}

    described = async_describe_node(hass, adapter, node)
    resolved = resolved_from(described, device_id, node)

    if (earlier := pinged.get(node.node_id)) is not None:
        return {
            **_row(described, pinged=False),
            **resolved,
            "reason": f"The same node as device {earlier}: pinged once, there.",
        }
    if budget.left() <= 0:
        return {**_row(described, pinged=False), **resolved, "reason": _OUT_OF_TIME}

    pinged[node.node_id] = device_id
    client = adapter.matter_client
    asked = await async_ask(
        client, budget, TOOL_BUDGET, lambda: client.ping_node(node.node_id)
    )
    if asked.problem is not None:
        return {**_row(described, pinged=True), **resolved, "error": asked.problem}

    # Each address the server pinged, and whether it answered.
    addresses = dict(asked.value or {})
    row = {
        **_row(
            described,
            pinged=True,
            responded=any(addresses.values()),
            addresses=addresses,
        ),
        **resolved,
    }
    if not addresses:
        row["reason"] = "The Matter server found no IP address to ping it on."
    return row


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
            "spook__matter_ping again with device_ids "
            f"{', '.join(late)}: Spook ran out of time before it reached them"
        )
    steps.append(
        "spook__matter_node with a device_id for why one did not respond: its "
        "network, IP addresses and links"
    )
    return "; ".join(steps) + "."


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Ping Matter devices, and tell which answered."""

    domain = MATTER_DOMAIN
    name = "spook__matter_ping"
    group = ToolGroup.TROUBLESHOOTING
    icon = "spook:mesh-node"
    title = "Ping Matter devices"
    description = (
        "Have the Matter server ping the nodes of one or more Matter devices "
        "on their IP addresses, one node after the other, and tell for each "
        "address whether it answered. "
        "Use it when someone asks whether a Matter device is reachable, "
        "online or responding, like after it went unavailable. "
        "A device bridged by a Matter bridge "
        "pings the bridge; a node is pinged once. A Thread device that "
        "sleeps answers once it wakes up, which can take a while. Spook "
        f"answers within {TOOL_BUDGET} seconds: devices it did not get to "
        "are told, to ping in another call. One that fails does not stop the "
        "rest. Use spook__matter_network to find the nodes that are "
        "unavailable."
    )
    # An IP ping from the Matter server. Changes nothing that stays.
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=True, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "device_ids",
                description=(
                    f"The device IDs of the Matter devices, at most {DEFAULT_LIMIT}."
                ),
            ): probatio.All([str], probatio.Length(min=1, max=DEFAULT_LIMIT)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Ping each node, one at a time, within the budget of the tool.

        Never side by side: a ping to a node that sleeps waits on its
        parent, and a burst of them all at once is no help to a Thread
        network that already struggles.
        """
        budget = Budget()
        pinged: dict[int, str] = {}
        requested = list(dict.fromkeys(args["device_ids"]))
        results = [
            await _async_ping(hass, device_id, pinged, budget)
            for device_id in requested
        ]
        return ToolResult(data={"results": results, "next": _next(results, requested)})
