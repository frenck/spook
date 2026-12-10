"""Spook - Your homie."""

from __future__ import annotations

from collections import Counter
from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.core import callback
from homeassistant.helpers.llm import ToolResult

from ....llm_tools.base import (
    DEFAULT_LIMIT,
    MAX_LIMIT,
    READ_ONLY,
    AbstractSpookTool,
    ToolGroup,
    error,
)
from ..nodes import (
    CONNECTED,
    MATTER_DOMAIN,
    NOT_CONNECTED_REASONS,
    NOT_LOADED,
    Budget,
    async_adapter,
    async_networks,
    async_node_row,
    async_topology,
    connection,
    server_summary,
    topology_nodes,
)

if TYPE_CHECKING:
    from matter_server.client.models.node import MatterNode
    from matter_server.common.models import NetworkTopologyNode

    from homeassistant.components.matter.adapter import MatterAdapter
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

_UNAVAILABLE: Final = "unavailable"
_ALL: Final = "all"
_BRIDGES: Final = "bridges"
# As the Matter server names the network of a node in its topology.
_NETWORK_TYPES: Final = ("thread", "wifi", "ethernet")


def _not_read(entry: ConfigEntry[Any], state: str) -> JsonObjectType:
    """Return a server Spook could not read, and say why."""
    return {
        "entry_id": entry.entry_id,
        "title": entry.title,
        "state": state,
        "config_entry_state": entry.state.value,
        "error": (
            f"Spook could not look at the Matter network: {NOT_CONNECTED_REASONS[state]}."
        ),
    }


def _wanted(
    node: MatterNode, wanted: str, known: dict[int, NetworkTopologyNode]
) -> bool:
    """Return whether the filter asked for takes this node."""
    if wanted == _ALL:
        return True
    if wanted == _UNAVAILABLE:
        return not node.available
    if wanted == _BRIDGES:
        return node.is_bridge_device
    found = known.get(node.node_id)
    return found is not None and found.network_type == wanted


@callback
def _row(
    hass: HomeAssistant,
    adapter: MatterAdapter,
    node: MatterNode,
    known: dict[int, NetworkTopologyNode] | None,
) -> JsonObjectType:
    """Return one node, with its network and role where the topology tells them."""
    row = async_node_row(hass, adapter, node)
    if known is not None and (place := known.get(node.node_id)) is not None:
        row["network_type"] = place.network_type
        if place.role is not None:
            row["role"] = place.role
    return row


def _counts(
    nodes: list[MatterNode], known: dict[int, NetworkTopologyNode] | None
) -> JsonObjectType:
    """Return how many nodes there are, how many are gone, and on which network.

    Per network only with a topology: without one, the server does not say.
    """
    counts: JsonObjectType = {
        "node_count": len(nodes),
        "available_count": sum(node.available for node in nodes),
        "unavailable_count": sum(not node.available for node in nodes),
        "bridge_count": sum(node.is_bridge_device for node in nodes),
    }
    if known is not None:
        counts["network_type_counts"] = dict(
            sorted(
                Counter(
                    known[node.node_id].network_type
                    for node in nodes
                    if node.node_id in known
                ).items()
            )
        )
        # So the counts per network add up to the nodes.
        counts["not_in_topology_count"] = _not_in_topology(nodes, known)
    return counts


def _not_in_topology(
    nodes: list[MatterNode], known: dict[int, NetworkTopologyNode]
) -> int:
    """Return how many nodes the server's topology has nothing on."""
    return sum(node.node_id not in known for node in nodes)


def _next(
    rows: list[JsonObjectType], offset: int, total: int, wanted: str, *, read: bool
) -> str:
    """Return what to call now, for the rest of the list or what it found.

    Nothing found is only nothing when Spook could look.
    """
    if not read:
        return (
            "Spook could not read the Matter network: the error says why. Ask "
            "again once Home Assistant is connected to the Matter server."
        )
    if offset and offset >= total:
        return (
            f"The offset {offset} is past the end: there are {total} nodes "
            f"with filter '{wanted}'. Ask again with a lower offset."
        )

    steps = []
    after = offset + len(rows)
    if total > after:
        steps.append(
            f"spook__matter_network with filter '{wanted}' and an offset of "
            f"{after} for the rest of the {total} nodes"
        )
    if any(not row["available"] for row in rows):
        steps.append(
            "spook__matter_node with a device_id for the network, fabrics and "
            "links of a node that is unavailable; spook__matter_ping to see "
            "whether the Matter server reaches it on its IP addresses"
        )
    elif rows:
        steps.append(
            "spook__matter_node with a device_id for the network, fabrics and "
            "links of one node"
        )
    if not steps:
        return "Nothing more to look at."
    return "; ".join(steps) + "."


async def _async_read(
    hass: HomeAssistant, adapter: MatterAdapter, args: dict[str, Any]
) -> ToolResult:
    """Read the network of a server that is connected, and list the nodes asked for."""
    client = adapter.matter_client
    wanted: str = args["filter"]
    offset: int = args["offset"]

    topology, topology_problem = await async_topology(client, Budget())
    known = topology_nodes(topology) if topology is not None else None
    if wanted in _NETWORK_TYPES and known is None:
        return error(
            f"Spook cannot tell which nodes are on {wanted} without the "
            f"server's network topology: {topology_problem} Ask with filter "
            "'all', and use spook__matter_node for the network of one node."
        )

    # After the topology, not before: the server can add or drop a node
    # while it answers.
    nodes = sorted(client.get_nodes(), key=lambda node: node.node_id)
    found = [node for node in nodes if _wanted(node, wanted, known or {})]

    rows = [
        _row(hass, adapter, node, known)
        for node in found[offset : offset + args["limit"]]
    ]

    server = {
        **server_summary(adapter.config_entry, client),
        **_counts(nodes, known),
    }
    if topology_problem is not None:
        server["topology_unavailable"] = topology_problem

    data: JsonObjectType = {"server": server, "total": len(found)}
    # A network filter only takes the nodes the topology places: the gap is
    # told, not left to look like nodes that are not there.
    if (
        known is not None
        and wanted in _NETWORK_TYPES
        and (unplaced := _not_in_topology(nodes, known))
    ):
        data["not_in_topology"] = (
            f"{unplaced} nodes are not in the server's topology, so no network "
            "filter takes them: their network is not known. Filter 'all' "
            "lists them; spook__matter_node tells the network of one."
        )

    return ToolResult(
        data={
            **data,
            "devices": rows,
            "next": _next(rows, offset, len(found), wanted, read=True),
        }
    )


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Tell how the Matter network is doing, and which nodes are not."""

    domain = MATTER_DOMAIN
    name = "spook__matter_network"
    group = ToolGroup.TROUBLESHOOTING
    icon = "spook:mesh-network"
    title = "Matter network"
    description = (
        "How the Matter network is doing: the Matter server's SDK and schema "
        "version, fabric ID, whether Wi-Fi and Thread credentials are set and "
        "Bluetooth is on, and how many nodes and bridges there are, how many "
        "are unavailable, and on which network. "
        "Use it when someone asks whether their Matter network is ok, why "
        "Matter devices are unavailable, offline or slow, or how many they "
        "have. For the Thread network under it, use spook__thread_network. "
        "Then the nodes, with their "
        "device_id, node ID, whether they are available and bridge, and, "
        "where the server's topology tells it, their network type and role. "
        "By default only the unavailable ones. Call it first when a Matter "
        "device is unavailable or slow. Use spook__matter_node for one node "
        "in depth."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "filter",
                description=(
                    "'unavailable' for the nodes the server lost, 'all' for "
                    "every node, 'bridges' for the bridges, 'thread', 'wifi' "
                    "or 'ethernet' for the nodes on that network (default: "
                    "unavailable)."
                ),
                default=_UNAVAILABLE,
            ): probatio.In([_UNAVAILABLE, _ALL, _BRIDGES, *_NETWORK_TYPES]),
            probatio.Optional(
                "limit",
                description=(
                    f"Maximum number of nodes (default: {DEFAULT_LIMIT}, max: {MAX_LIMIT})."
                ),
                default=DEFAULT_LIMIT,
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=1, max=MAX_LIMIT)),
            probatio.Optional(
                "offset",
                description="How many nodes to skip, for the next page (default: 0).",
                default=0,
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=0)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Read the network, and list the nodes asked for."""
        entries = async_networks(hass)
        if not entries:
            return ToolResult(
                data={
                    "devices": [],
                    "next": (
                        "Nothing to look at: Matter is not set up in this "
                        "house, or it is disabled."
                    ),
                }
            )

        wanted: str = args["filter"]
        offset: int = args["offset"]

        # Told, not left out: a network nobody could look at is not a
        # network without unavailable nodes.
        if (adapter := async_adapter(hass)) is None:
            return ToolResult(
                data={
                    "server": _not_read(entries[0], NOT_LOADED),
                    "devices": [],
                    "next": _next([], offset, 0, wanted, read=False),
                }
            )

        if (state := connection(adapter.matter_client)) != CONNECTED:
            return ToolResult(
                data={
                    "server": _not_read(adapter.config_entry, state),
                    "devices": [],
                    "next": _next([], offset, 0, wanted, read=False),
                }
            )

        return await _async_read(hass, adapter, args)
