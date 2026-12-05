"""A Matter server's network the way Home Assistant's Matter keeps one, for X-ray.

The Matter client is real: its topology models, how it parses what the
server sends, and how it hands a pushed topology to whoever listens. Only
its connection to the server stands in, answering every command with the
topology of this network and keeping what was sent. What Home Assistant's
Matter wraps around the client stands in at exactly the boundary Spook
reads: `entry.runtime_data.adapter.matter_client`. The Home Assistant side
of that boundary is pinned on the installed Home Assistant's own files, in
`test_xray_matter.py`.
"""

from __future__ import annotations

import asyncio
from dataclasses import replace
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any

from matter_server.client.client import MatterClient
from matter_server.common.helpers.util import dataclass_to_dict
from matter_server.common.models import (
    CommandMessage,
    EventMessage,
    EventType,
    MatterNodeData,
    NetworkTopology,
    NetworkTopologyConnection,
    NetworkTopologyNode,
    ServerInfoMessage,
    SuccessResultMessage,
    TopologyDirectionInfo,
)
from pytest_homeassistant.common import MockConfigEntry

from homeassistant.config_entries import ConfigEntryState
from homeassistant.helpers import device_registry as dr

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

# A Matter node's descriptor, and the Thread Border Router Management
# cluster's feature map, as attribute paths: endpoint, cluster, attribute.
_DESCRIPTOR = "0/29/0"
_BORDER_ROUTER_MANAGEMENT = "1/1106/65532"

# The server's words for Thread's link quality, 0 to 3.
_WORDS = ("none", "weak", "medium", "strong")


class _Connection:  # pylint: disable=too-few-public-methods
    """The client's connection to the server: answers, and keeps what was sent."""

    def __init__(self, network: Matter, schema_version: int) -> None:
        """Connect, to a server of this schema."""
        self.network = network
        self.connected = True
        #: Whether the server answers what it is sent.
        self.answers = True
        #: Set once the server is sent anything.
        self.asked = asyncio.Event()
        self.sent: list[CommandMessage] = []
        self.server_info = ServerInfoMessage(
            fabric_id=1,
            compressed_fabric_id=network.fabric,
            schema_version=schema_version,
            min_supported_schema_version=11,
            sdk_version="matter.js test",
            wifi_credentials_set=True,
            thread_credentials_set=True,
            bluetooth_enabled=False,
        )

    async def send_message(self, message: CommandMessage) -> None:
        """Keep the message, and answer it the way the server does, as JSON."""
        self.sent.append(message)
        self.asked.set()
        if not self.answers:
            return
        answer = SuccessResultMessage(
            message_id=message.message_id,
            result=dataclass_to_dict(self.network.topology()),
        )
        asyncio.get_running_loop().call_soon(self.network.receive, answer)


class Matter:
    """A Matter server's network: its entry, its client, and its topology."""

    def __init__(
        self,
        hass: HomeAssistant,
        *,
        title: str = "Matter",
        fabric: int = 0xABCD,
        schema_version: int = 13,
    ) -> None:
        """Set up the entry and the client, with nothing in the network yet."""
        self.hass = hass
        self.fabric = fabric
        self.entry = MockConfigEntry(domain="matter", title=title)
        self.entry.add_to_hass(hass)
        self.nodes: list[NetworkTopologyNode] = []
        self.connections: list[NetworkTopologyConnection] = []

        self.client = MatterClient("ws://matter.invalid/ws", None)  # type: ignore[arg-type]
        self.connection = _Connection(self, schema_version)
        self.client.connection = self.connection  # type: ignore[assignment]
        self.entry.runtime_data = SimpleNamespace(
            adapter=SimpleNamespace(matter_client=self.client)
        )

    async def async_load(self) -> None:
        """Connect the client, then load the entry, the way Matter does."""
        await self.client.connect()
        self.entry.mock_state(self.hass, ConfigEntryState.LOADED)

    def receive(self, message: Any) -> None:
        """Hand the client a message from the server."""
        self.client._handle_incoming_message(message)  # noqa: SLF001 # pylint: disable=protected-access

    def topology(self) -> NetworkTopology:
        """Return the topology the server would build now."""
        return NetworkTopology(
            collected_at=1_764_800_000_000,
            nodes=list(self.nodes),
            connections=list(self.connections),
        )

    def push(self) -> None:
        """Send the topology as the server does when it changed, as JSON."""
        self.receive(
            EventMessage(
                event=EventType.NETWORK_TOPOLOGY_UPDATED,
                data=dataclass_to_dict(self.topology()),
            )
        )

    def add(
        self,
        node_id: int,
        role: str,
        name: str | None,
        *,
        network_type: str = "thread",
        border_router: bool = False,
    ) -> str | None:
        """Add a Matter node, and its device unless it has no name. Return the device ID.

        The server tells the client about the node, with its clusters: a
        border router has the Thread Border Router Management one. Registered
        the way Home Assistant's Matter does a node level device
        (`components/matter/helpers.py`, `get_node_device_identifier`).
        """
        attributes: dict[str, Any] = {_DESCRIPTOR: []}
        if border_router:
            attributes[_BORDER_ROUTER_MANAGEMENT] = 0
        commissioned = datetime(2026, 12, 1, tzinfo=UTC)
        self.receive(
            EventMessage(
                event=EventType.NODE_ADDED,
                data=dataclass_to_dict(
                    MatterNodeData(
                        node_id=node_id,
                        date_commissioned=commissioned,
                        last_interview=commissioned,
                        interview_version=6,
                        available=True,
                        attributes=attributes,
                    )
                ),
            )
        )
        self.nodes.append(
            NetworkTopologyNode(
                id=str(node_id),
                kind="matter",
                network_type=network_type,
                node_id=node_id,
                role=role,
                available=True,
                ext_address=f"{node_id:016X}" if network_type == "thread" else None,
            )
        )
        if name is None:
            return None

        identifier = f"deviceid_{self.fabric:016X}-{node_id:016X}-MatterNodeDevice"
        return (
            dr.async_get(self.hass)
            .async_get_or_create(
                config_entry_id=self.entry.entry_id,
                identifiers={("matter", identifier)},
                name=name,
            )
            .id
        )

    def add_border_router(self, ext_address: str, host_name: str | None) -> str:
        """Add a border router a node hears, the way the server lists one."""
        node = f"br_{ext_address}"
        self.nodes.append(
            NetworkTopologyNode(
                id=node,
                kind="border_router",
                network_type="thread",
                role="router",
                ext_address=ext_address,
                host_name=host_name,
                vendor_name="Home Assistant",
                model_name="OpenThread Border Router",
            )
        )
        return node

    def hears(self, by: str, of: str, lqi: int, *, rssi: int | None = None) -> None:
        """Note that a node's own table names another, with how well.

        The server folds both ways round of two nodes into one connection,
        the lower ID first, as the source.
        """
        info = TopologyDirectionInfo(strength=_WORDS[lqi], lqi=lqi, rssi=rssi)
        source, target = sorted((by, of))
        for number, connection in enumerate(self.connections):
            if (connection.source, connection.target) == (source, target):
                way = "source_to_target" if by == source else "target_to_source"
                self.connections[number] = replace(connection, **{way: info})
                return

        self.connections.append(
            NetworkTopologyConnection(
                source=source,
                target=target,
                network="thread",
                strength=info.strength,
                source_to_target=info if by == source else None,
                target_to_source=None if by == source else info,
            )
        )

    def forgets(self, by: str, of: str) -> None:
        """Take another node out of a node's own table."""
        source, target = sorted((by, of))
        way = "source_to_target" if by == source else "target_to_source"
        self.connections = [
            replace(connection, **{way: None})
            if (connection.source, connection.target) == (source, target)
            else connection
            for connection in self.connections
        ]

    def joins_wifi(self, node: str, bssid: str, rssi: int, strength: str) -> None:
        """Note how well a Wi-Fi node hears its access point, now."""
        access_point = f"ap_{bssid.replace(':', '')}"
        if all(found.id != access_point for found in self.nodes):
            self.nodes.append(
                NetworkTopologyNode(
                    id=access_point,
                    kind="wifi_ap",
                    network_type="wifi",
                    role="ap",
                    bssid=bssid,
                )
            )
        self.connections = [
            connection
            for connection in self.connections
            if (connection.source, connection.network) != (node, "wifi")
        ]
        self.connections.append(
            NetworkTopologyConnection(
                source=node,
                target=access_point,
                network="wifi",
                strength=strength,
                source_to_target=TopologyDirectionInfo(strength=strength, rssi=rssi),
            )
        )

    def commands(self) -> list[tuple[str, dict[str, Any] | None]]:
        """Return every command sent to the server, with its arguments."""
        return [(message.command, message.args) for message in self.connection.sent]
