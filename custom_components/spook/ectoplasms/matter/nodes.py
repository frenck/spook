"""Spook - Your homie. The Matter nodes a tool is aimed at.

The one place Spook's Matter tools reach into the Matter integration
itself: the adapter it keeps for its server, the helpers it finds a node
with, and the schema version its own topology command asks for. The
Matter client under it has a public API, and the tools talk to that. Kept
here, so a change in the Matter integration breaks one module, not each
tool.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Final

from homeassistant.core import callback
from homeassistant.helpers import device_registry as dr

from ...const import LOGGER

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable

    from matter_server.client import MatterClient
    from matter_server.client.models.node import MatterNode
    from matter_server.common.models import (
        NetworkTopology,
        NetworkTopologyNode,
        TopologyDirectionInfo,
    )

    from homeassistant.components.matter.adapter import MatterAdapter
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant
    from homeassistant.util.json import JsonObjectType

# By value: importing the Matter integration needs its library, which is
# only there once it is set up. Every tool module is imported when Spook
# sets up, whether Matter is there or not. Its own code is imported in the
# functions below, which only run once it is.
MATTER_DOMAIN: Final = "matter"

CONNECTION_DROPPED: Final = "The connection to the Matter server dropped"

# How Home Assistant stands with the Matter server.
CONNECTED: Final = "connected"
DISCONNECTED: Final = "disconnected"
NOT_LOADED: Final = "not_loaded"

# Why there is nothing to read, by how it stands.
NOT_CONNECTED_REASONS: Final = {
    DISCONNECTED: "Home Assistant is not connected to the Matter server",
    NOT_LOADED: "The Matter integration is not loaded",
}

# Home Assistant's MCP server cancels a tool call that runs past 60
# seconds (TIMEOUT in homeassistant/components/mcp_server/http.py), and
# the assistant then gets nothing at all, not even what was done. Every
# Matter tool answers within this, with room to spare.
TOOL_BUDGET: Final = 45

# The topology is built from what the server has in its cache: no radio
# traffic, so it answers right away, or something is wrong.
TOPOLOGY_TIMEOUT: Final = 10


class NodeNotFoundError(Exception):
    """The Matter node of a device cannot be had. The message says why."""


# A clock with one question to answer: how much time is left.
# pylint: disable-next=too-few-public-methods
class Budget:
    """The time a tool has left to answer in, out of TOOL_BUDGET."""

    def __init__(self) -> None:
        """Start the clock."""
        self._loop = asyncio.get_running_loop()
        self._ends = self._loop.time() + TOOL_BUDGET

    def left(self) -> float:
        """Return the seconds left, zero or less once it ran out."""
        return self._ends - self._loop.time()


@dataclass(frozen=True, slots=True)
class Asked[T]:
    """What the Matter server answered, or why there is no answer.

    `timed_out` is set when Spook stopped waiting: the server was asked,
    and may still be at it. `dropped` when the connection dropped while
    Spook waited: how it went is not known.
    """

    value: T | None = None
    problem: str | None = None
    timed_out: bool = False
    dropped: bool = False


@callback
def async_networks(hass: HomeAssistant) -> list[ConfigEntry[Any]]:
    """Return the config entries of Matter, loaded or not.

    One that failed to set up is a server nobody can look at, which is
    worth telling. Disabled and ignored ones are not.
    """
    return hass.config_entries.async_entries(
        MATTER_DOMAIN, include_ignore=False, include_disabled=False
    )


@callback
def async_adapter(hass: HomeAssistant) -> MatterAdapter | None:
    """Return what the Matter integration keeps for its server, while it is loaded."""
    if not hass.config_entries.async_loaded_entries(MATTER_DOMAIN):
        return None

    # Private: the helper the Matter integration's own websocket commands
    # get its adapter, and with it the client, with. Matter takes one
    # server; the helper hands out that one.
    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components.matter.helpers import get_matter  # noqa: PLC0415

    return get_matter(hass)


def connection(client: MatterClient) -> str:
    """Return whether the client talks to its server right now.

    The Matter integration reloads once the connection drops. Until then,
    the client is there, without a server to ask.
    """
    if not client.connection.connected or client.server_info is None:
        return DISCONNECTED
    return CONNECTED


@callback
def async_node_of_device(
    hass: HomeAssistant, device_id: str
) -> tuple[MatterAdapter, MatterNode]:
    """Return the Matter adapter and the node of a device.

    A device bridged by a Matter bridge, or a part of a node like one
    socket of a power strip, resolves to the node it is on: the Matter
    server talks to nodes, not to what is on them.

    Raises NodeNotFoundError, saying why, for a device that is not there,
    not of Matter, while the server cannot be asked, or whose node the
    server does not know anymore.
    """
    # Private: the helper the Matter integration's own websocket commands
    # find a node with. Matching the device identifiers here would copy how
    # Matter writes them, bridged and child devices included.
    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components.matter.helpers import (  # noqa: PLC0415
        MissingNode,
        node_from_ha_device_id,
    )

    device, entry = dr.async_get_device_and_config_entry_for_domain(
        hass, device_id, domain=MATTER_DOMAIN
    )
    if device is None:
        msg = f"There is no device with ID {device_id}."
        raise NodeNotFoundError(msg)
    if entry is None:
        msg = f"Device {device_id} is not a Matter device."
        raise NodeNotFoundError(msg)

    adapter = async_adapter(hass)
    if adapter is None or adapter.config_entry.entry_id != entry.entry_id:
        msg = f"Spook could not look at the Matter network: {NOT_CONNECTED_REASONS[NOT_LOADED]}."
        raise NodeNotFoundError(msg)
    if (state := connection(adapter.matter_client)) != CONNECTED:
        msg = f"Spook could not look at the Matter network: {NOT_CONNECTED_REASONS[state]}."
        raise NodeNotFoundError(msg)

    try:
        node = node_from_ha_device_id(hass, device_id)
    except MissingNode as err:
        msg = f"The Matter server does not know device {device_id}: {err}"
        raise NodeNotFoundError(msg) from err

    if node is None:
        msg = f"The Matter server does not know the node of device {device_id} anymore."
        raise NodeNotFoundError(msg)

    return adapter, node


@callback
def async_describe_node_id(
    hass: HomeAssistant, adapter: MatterAdapter, node_id: int, name: str | None = None
) -> JsonObjectType:
    """Return who a node is: its device ID, name and node ID.

    By the device the Matter integration registers for the node itself,
    not for what it bridges. The name falls back to the one the node gives
    itself, then to its node ID.
    """
    # Private: how the Matter integration writes the identifier of the
    # device of a node.
    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components.matter.helpers import (  # noqa: PLC0415
        get_node_device_identifier,
    )

    device = None
    if (server_info := adapter.matter_client.server_info) is not None:
        device = dr.async_get(hass).async_get_device_by_identifier(
            get_node_device_identifier(server_info, node_id),
            adapter.config_entry.entry_id,
        )

    described: JsonObjectType = {}
    if device is not None:
        described["device_id"] = device.id
        name = device.name_by_user or device.name or name

    described["name"] = name or f"Node {node_id}"
    described["node_id"] = node_id
    return described


@callback
def async_describe_node(
    hass: HomeAssistant, adapter: MatterAdapter, node: MatterNode
) -> JsonObjectType:
    """Return who a node is: its device ID, name and node ID."""
    return async_describe_node_id(hass, adapter, node.node_id, node.name)


def resolved_from(
    described: JsonObjectType, requested: str, node: MatterNode
) -> JsonObjectType:
    """Return what to say when a device ID led to the node it is on, or nothing."""
    if described.get("device_id") == requested:
        return {}

    if node.is_bridge_device:
        how = (
            f"Device {requested} is bridged by this Matter bridge. The Matter "
            "server talks to the bridge, so this is about the bridge."
        )
    else:
        how = (
            f"Device {requested} is part of this Matter node. The Matter "
            "server talks to the node as a whole, so this is about the node."
        )
    return {"requested_device_id": requested, "resolved_to_node": how}


@callback
def async_node_row(
    hass: HomeAssistant, adapter: MatterAdapter, node: MatterNode
) -> JsonObjectType:
    """Return one node, compact: who, whether it is there, and whether it bridges."""
    return {
        **async_describe_node(hass, adapter, node),
        "available": node.available,
        "is_bridge": node.is_bridge_device,
    }


def bridged_device_count(node: MatterNode) -> int:
    """Return how many devices a bridge bridges: its endpoints that are one."""
    return sum(endpoint.is_bridged_device for endpoint in node.endpoints.values())


def server_summary(entry: ConfigEntry[Any], client: MatterClient) -> JsonObjectType:
    """Return what the Matter server tells about itself when the client connects."""
    server_info = client.server_info
    summary: JsonObjectType = {
        "entry_id": entry.entry_id,
        "title": entry.title,
        "state": connection(client),
    }
    if server_info is None:
        return summary

    return {
        **summary,
        "sdk_version": server_info.sdk_version,
        "schema_version": server_info.schema_version,
        "fabric_id": server_info.fabric_id,
        # As the operational names of its nodes write it, in mDNS and on
        # the Matter integration's own device identifiers.
        "compressed_fabric_id": f"{server_info.compressed_fabric_id:016X}",
        "wifi_credentials_set": server_info.wifi_credentials_set,
        "thread_credentials_set": server_info.thread_credentials_set,
        "bluetooth_enabled": server_info.bluetooth_enabled,
        "ble_proxy_enabled": server_info.ble_proxy_enabled,
    }


def _not_askable(client: MatterClient, wait: float) -> str | None:
    """Return why the server is not asked at all, or None when it is.

    The connection can drop between two questions of one tool, and the
    time of the tool can run out.
    """
    if (state := connection(client)) != CONNECTED:
        return f"{NOT_CONNECTED_REASONS[state]}."
    if wait <= 0:
        return "Not asked: Spook's time for this answer ran out first."
    return None


async def async_ask[T](
    client: MatterClient,
    budget: Budget,
    limit: float,
    call: Callable[[], Awaitable[T]],
) -> Asked[T]:
    """Ask the Matter server something, and wait for it a bounded time.

    At most `limit` seconds, and never past the budget of the tool. Stopping
    the wait leaves nothing behind: the client drops its record of the
    command however the wait ends, and only logs an answer that comes in
    after. The server is not told, and finishes by itself.
    """
    # pylint: disable-next=import-outside-toplevel
    from matter_server.client.exceptions import (  # noqa: PLC0415
        MatterClientException,
        ServerVersionTooOld,
    )

    # pylint: disable-next=import-outside-toplevel
    from matter_server.common.errors import MatterError  # noqa: PLC0415

    wait = min(limit, budget.left())
    if (reason := _not_askable(client, wait)) is not None:
        return Asked(problem=reason)

    try:
        async with asyncio.timeout(wait):
            return Asked(value=await call())
    # The client cancels what it waits for when its connection drops. That
    # is no answer, unless the tool itself is stopped.
    except asyncio.CancelledError:
        if caller_cancelled():
            raise
        return Asked(problem=f"{CONNECTION_DROPPED}.", dropped=True)
    except TimeoutError:
        if wait < limit:
            problem = (
                f"Spook's time for the whole answer, {TOOL_BUDGET} seconds, "
                "ran out before the Matter server answered."
            )
        else:
            problem = f"The Matter server did not answer within {limit} seconds."
        return Asked(problem=problem, timed_out=True)
    # The client refuses a command the server's schema does not have, before
    # it sends anything.
    except ServerVersionTooOld as err:
        schema = client.server_info.schema_version if client.server_info else "unknown"
        return Asked(
            problem=f"The Matter server does not support this, at schema version {schema}: {err}"
        )
    # The node and the server can fail in any way, and the rest of what a
    # tool tells still stands.
    # pylint: disable-next=broad-exception-caught
    except Exception as err:  # noqa: BLE001
        # Matter refusing, or losing its connection, is told. Anything else
        # is a bug, for the log.
        if not isinstance(err, (MatterError, MatterClientException)):
            LOGGER.exception("Asking the Matter server failed")
        return Asked(problem=str(err) or type(err).__name__)


async def async_topology(
    client: MatterClient, budget: Budget
) -> tuple[NetworkTopology | None, str | None]:
    """Return the network topology the Matter server knows, or why there is none.

    From the server's cache, not read from the nodes again: that costs
    radio traffic on every node, and is for a person to ask for. Asking
    also has the server send its topology updates to Home Assistant's
    connection from then on, as the topology page of the Matter settings
    does. The client hands them to whoever listens.
    """
    asked = await async_ask(
        client,
        budget,
        TOPOLOGY_TIMEOUT,
        lambda: client.get_network_topology(refresh=False),
    )
    return asked.value, asked.problem


def topology_nodes(topology: NetworkTopology) -> dict[int, NetworkTopologyNode]:
    """Return the Matter nodes of the topology, by node ID.

    The topology also has border routers, Wi-Fi access points and Thread
    devices of other fabrics in it: those are no Matter nodes of this
    server.
    """
    return {
        node.node_id: node
        for node in topology.nodes
        if node.kind == "matter" and node.node_id is not None
    }


def _direction(info: TopologyDirectionInfo) -> JsonObjectType:
    """Return one direction of a link, as the server observed it."""
    direction: JsonObjectType = {"strength": info.strength}
    if info.lqi is not None:
        direction["lqi"] = info.lqi
    if info.rssi is not None:
        direction["rssi"] = info.rssi
    return direction


@callback
def _async_other_end(
    hass: HomeAssistant,
    adapter: MatterAdapter,
    other: NetworkTopologyNode | None,
    other_id: str,
) -> JsonObjectType:
    """Return what is on the other end of a link, named where Home Assistant knows it."""
    if other is None:
        return {"topology_id": other_id}

    if other.kind == "matter" and other.node_id is not None:
        return {
            "kind": other.kind,
            **async_describe_node_id(hass, adapter, other.node_id),
        }

    found: JsonObjectType = {"kind": other.kind}
    for key in (
        "host_name",
        "vendor_name",
        "model_name",
        "network_name",
        "ssid",
        "bssid",
        "ext_address",
    ):
        if (value := getattr(other, key)) is not None:
            found[key] = value
    return found


@callback
def async_links(
    hass: HomeAssistant, adapter: MatterAdapter, topology: NetworkTopology, node_id: int
) -> list[JsonObjectType]:
    """Return the links of a node in the topology, seen from the node.

    A Thread link can be stronger one way than the other: each direction
    the server observed is told on its own, turned to read from this node.
    """
    own = topology_nodes(topology).get(node_id)
    if own is None:
        return []

    by_id = {node.id: node for node in topology.nodes}
    links: list[JsonObjectType] = []
    for link in topology.connections:
        if link.source == own.id:
            other_id, outgoing, incoming = (
                link.target,
                link.source_to_target,
                link.target_to_source,
            )
        elif link.target == own.id:
            other_id, outgoing, incoming = (
                link.source,
                link.target_to_source,
                link.source_to_target,
            )
        else:
            continue

        found: JsonObjectType = {
            "other_end": _async_other_end(hass, adapter, by_id.get(other_id), other_id),
            "network": link.network,
            "strength": link.strength,
        }
        if outgoing is not None:
            found["this_to_other"] = _direction(outgoing)
        if incoming is not None:
            found["other_to_this"] = _direction(incoming)
        if link.via_route_table is not None:
            found["via_route_table"] = link.via_route_table
        if link.path_cost is not None:
            found["path_cost"] = link.path_cost
        links.append(found)

    return links


def caller_cancelled() -> bool:
    """Return whether the tool itself is being stopped.

    Not just a command of it, cancelled by the Matter client because its
    connection dropped.
    """
    task = asyncio.current_task()
    return task is not None and task.cancelling() > 0
