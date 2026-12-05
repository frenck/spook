"""Spook's Matter tools, on Home Assistant's own integration.

A real config entry, set up the way Home Assistant does it, over the real
Matter client, with a made-up server under it: the connection to it is
the only thing replaced. Every command goes through the client, down to
the message it would send, and the answer comes back the way a server's
would, through the client's own message loop. What each command answers
is up to the test.

The nodes are fixtures of Home Assistant's own Matter tests
(tests/components/matter/fixtures/nodes in home-assistant/core), copied
as they are, with a few attributes set on top here.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
import json
from pathlib import Path
from typing import TYPE_CHECKING, Any, Final
from unittest.mock import patch

from matter_server.client import MatterClient
from matter_server.client.exceptions import ConnectionClosed
from matter_server.common.errors import MatterError
from matter_server.common.models import (
    APICommand,
    CommandMessage,
    ErrorResultMessage,
    EventMessage,
    EventType,
    ServerInfoMessage,
    SuccessResultMessage,
)
from pytest_homeassistant.common import MockConfigEntry

from homeassistant.config_entries import ConfigEntryState
from homeassistant.helpers import device_registry as dr
import pytest

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable, Iterator

    from aiohttp import ClientSession

    from homeassistant.core import HomeAssistant

MATTER = "matter"
FIXTURES = Path(__file__).parent / "fixtures"

FABRIC_ID = 12341234
COMPRESSED_FABRIC_ID = 0x1234ABCD

# The nodes, by node ID, and the fixture each is.
LIGHT = 30
SENSOR = 38
BRIDGE = 70
# The endpoint of the bridge that is the string lights it bridges, and
# how many devices it bridges in all.
STRING_LIGHTS = 2
BRIDGED_DEVICES = 7

# Home Assistant's own fabric, and the one of the Google Home the light is
# shared with too.
HOME_ASSISTANT_FABRIC = {"1": "", "2": 65521, "3": 1, "4": 1, "5": "", "254": 1}
GOOGLE_FABRIC = {"1": "", "2": 24582, "3": 77, "4": 9, "5": "Home", "254": 2}
VENDOR_NAMES = {"65521": "Nabu Casa", "24582": "Google"}

# What each node gets on top of its fixture: its fabrics, and the index of
# the fabric Home Assistant reads it on. The light is on Thread.
ATTRIBUTES: dict[int, dict[str, Any]] = {
    LIGHT: {
        "0/51/0": [
            {
                "0": "ot0",
                "1": True,
                "2": None,
                "3": None,
                "4": "niw6S1xtfo8=",
                "5": [],
                "6": [],
                "7": 4,
            }
        ],
        "0/62/1": [HOME_ASSISTANT_FABRIC, GOOGLE_FABRIC],
        "0/62/5": 1,
    },
    SENSOR: {"0/62/1": [HOME_ASSISTANT_FABRIC], "0/62/5": 1},
    BRIDGE: {"0/62/1": [HOME_ASSISTANT_FABRIC], "0/62/5": 1},
}
NODE_FIXTURES = {
    LIGHT: "mock_onoff_light",
    SENSOR: "mock_temperature_sensor",
    BRIDGE: "mock_bridge_rooms",
}

# The topology the server built: the light routes for the sensor, which
# sleeps and was lost, and hangs off a border router. The bridge is on
# Ethernet.
TOPOLOGY: dict[str, Any] = {
    "collected_at": 1764870000,
    "nodes": [
        {
            "id": "matter-30",
            "kind": "matter",
            "network_type": "thread",
            "node_id": LIGHT,
            "role": "router",
            "available": True,
        },
        {
            "id": "matter-38",
            "kind": "matter",
            "network_type": "thread",
            "node_id": SENSOR,
            "role": "sleepy_end_device",
            "available": False,
        },
        {
            "id": "matter-70",
            "kind": "matter",
            "network_type": "ethernet",
            "node_id": BRIDGE,
            "is_bridge": True,
            "available": True,
        },
        {
            "id": "br-1",
            "kind": "border_router",
            "network_type": "thread",
            "host_name": "Kitchen speaker",
            "vendor_name": "Google",
        },
    ],
    "connections": [
        {
            "source": "matter-30",
            "target": "br-1",
            "network": "thread",
            "strength": "strong",
            "source_to_target": {"strength": "strong", "lqi": 3, "rssi": -58},
            "target_to_source": {"strength": "strong", "lqi": 3, "rssi": -60},
        },
        {
            "source": "matter-38",
            "target": "matter-30",
            "network": "thread",
            "strength": "medium",
            "source_to_target": {"strength": "weak", "lqi": 1, "rssi": -90},
            "target_to_source": {"strength": "medium", "lqi": 2},
            "via_route_table": False,
        },
    ],
}

NOT_SUPPORTED_ICD: dict[str, Any] = {
    "supported": False,
    "lit_supported": False,
    "registered": False,
    "operating_mode": None,
    "awake": None,
    "available": None,
    "next_expected_checkin": None,
}

# The connection dropping, instead of an answer to a command.
DROPPED: Final = object()

# What a command answers: a value, an exception to answer with, or DROPPED.
# A coroutine function gets the arguments first, to take its time or pick.
Answer = Any


def node_data(node_id: int) -> dict[str, Any]:
    """Return a node as the server hands it over, from its fixture."""
    data = json.loads((FIXTURES / f"{NODE_FIXTURES[node_id]}.json").read_text())
    data["attributes"].update(ATTRIBUTES[node_id])
    # The sensor sleeps, and the server lost it.
    if node_id == SENSOR:
        data["available"] = False
    return data


def server_info(schema_version: int = 13) -> ServerInfoMessage:
    """Return what the server tells about itself when the client connects."""
    return ServerInfoMessage(
        fabric_id=FABRIC_ID,
        compressed_fabric_id=COMPRESSED_FABRIC_ID,
        schema_version=schema_version,
        min_supported_schema_version=11,
        sdk_version="2026.11.0",
        wifi_credentials_set=False,
        thread_credentials_set=True,
        bluetooth_enabled=True,
        ble_proxy_enabled=False,
    )


@dataclass
class FakeServer:
    """The Matter server under the client.

    Keeps every command it got, in order, and answers each from `answers`
    by its command name, the way a server answers: later, on the
    connection. A command without an answer succeeds without a result.
    """

    info: ServerInfoMessage = field(default_factory=server_info)
    nodes: list[dict[str, Any]] = field(
        default_factory=lambda: [node_data(node_id) for node_id in NODE_FIXTURES]
    )
    answers: dict[str, Answer] = field(
        default_factory=lambda: {
            APICommand.GET_NETWORK_TOPOLOGY: TOPOLOGY,
            APICommand.GET_NODE_IP_ADDRESSES: ["fd00::30"],
            APICommand.GET_VENDOR_NAMES: VENDOR_NAMES,
            APICommand.READ_ATTRIBUTE: {},
            APICommand.GET_ICD_STATE: NOT_SUPPORTED_ICD,
        }
    )
    sent: list[CommandMessage] = field(default_factory=list)
    # Whether the connection holds, while the integration is still loaded.
    up: bool = True
    # The connection the newest command came in over.
    connection: FakeConnection | None = None
    _answering: set[asyncio.Task[None]] = field(default_factory=set)

    def commands(self, command: str) -> list[dict[str, Any]]:
        """Return the arguments of the commands of one kind, in order."""
        return [
            message.args or {} for message in self.sent if message.command == command
        ]

    def take(self, connection: FakeConnection, message: CommandMessage) -> None:
        """Take a command, and answer it in a while."""
        self.sent.append(message)
        self.connection = connection

        if message.command == APICommand.START_LISTENING:
            connection.inbox.put_nowait(
                SuccessResultMessage(message_id=message.message_id, result=self.nodes)
            )
            return

        task = asyncio.get_running_loop().create_task(self._answer(connection, message))
        self._answering.add(task)
        task.add_done_callback(self._answering.discard)

    async def _answer(
        self, connection: FakeConnection, message: CommandMessage
    ) -> None:
        """Answer one command, as the server would."""
        answer = self.answers.get(message.command)
        if callable(answer):
            answer = await answer(message.args or {})

        if answer is DROPPED:
            # The connection drops instead of an answer: the client's message
            # loop ends, it stops waiting for every command, and the Matter
            # integration reloads, as it does on a real drop.
            connection.inbox.put_nowait(None)
            return

        if isinstance(answer, MatterError):
            reply: Any = ErrorResultMessage(
                message_id=message.message_id,
                error_code=answer.error_code,
                details=str(answer),
            )
        else:
            reply = SuccessResultMessage(message_id=message.message_id, result=answer)
        connection.inbox.put_nowait(reply)

    def remove_node(self, node_id: int) -> None:
        """Tell the client a node was removed, as the server does."""
        if self.connection is not None:
            self.connection.inbox.put_nowait(
                EventMessage(event=EventType.NODE_REMOVED, data=node_id)
            )

    def stop(self) -> None:
        """Stop answering what is still waiting for an answer."""
        for task in self._answering:
            task.cancel()


class FakeConnection:
    """The connection the client talks to the made-up server over."""

    def __init__(self, server: FakeServer, client: MatterClient) -> None:
        """Hang the connection between the client and the server."""
        self.server = server
        self.client = client
        self.server_info: ServerInfoMessage | None = None
        self.inbox: asyncio.Queue[Any] = asyncio.Queue()
        self._open = False

    @property
    def connected(self) -> bool:
        """Return whether the connection is open, and holds."""
        return self._open and self.server.up

    async def connect(self) -> None:
        """Connect, and get what the server tells about itself."""
        self._open = True
        self.server_info = self.server.info

    async def disconnect(self) -> None:
        """Close the connection, which ends the client's message loop."""
        self._open = False
        self.inbox.put_nowait(None)

    async def send_message(self, message: CommandMessage) -> None:
        """Send a command to the server."""
        self.server.take(self, message)

    async def receive_message_or_raise(self) -> Any:
        """Return the next message of the server, or raise once closed."""
        message = await self.inbox.get()
        if message is None:
            closed = "Connection was closed."
            raise ConnectionClosed(closed)
        return message


def waiting(client: MatterClient) -> dict[str, asyncio.Future[Any]]:
    """Return the commands the client still waits for an answer to, by message ID.

    Private, and read on purpose: whether a command Spook stopped waiting
    for leaves something behind in the client is what the tests pin.
    """
    # pylint: disable-next=protected-access
    return client._result_futures  # noqa: SLF001


@pytest.fixture
def server() -> Iterator[FakeServer]:
    """Return the made-up Matter server."""
    made_up = FakeServer()
    yield made_up
    made_up.stop()


@pytest.fixture
def clients() -> list[MatterClient]:
    """Return the clients the Matter integration made, in order."""
    return []


@pytest.fixture
def make_matter(
    hass: HomeAssistant, server: FakeServer, clients: list[MatterClient]
) -> Iterator[Callable[[], Awaitable[MockConfigEntry]]]:
    """Return a way to set Matter up, over the made-up server."""

    def _client(url: str, session: ClientSession) -> MatterClient:
        client = MatterClient(url, session)
        client.connection = FakeConnection(server, client)  # type: ignore[assignment]
        clients.append(client)
        return client

    async def _make() -> MockConfigEntry:
        entry = MockConfigEntry(
            domain=MATTER,
            title="Matter",
            data={"url": "ws://localhost:5580/ws"},
        )
        entry.add_to_hass(hass)
        assert await hass.config_entries.async_setup(entry.entry_id)
        await hass.async_block_till_done()
        assert entry.state is ConfigEntryState.LOADED
        return entry

    with patch("homeassistant.components.matter.MatterClient", side_effect=_client):
        yield _make


def device_id(hass: HomeAssistant, node_id: int, endpoint: int | None = None) -> str:
    """Return the device registry ID of a node, or of a device it bridges."""
    postfix = "MatterNodeDevice" if endpoint is None else str(endpoint)
    identifier = (
        MATTER,
        f"deviceid_{COMPRESSED_FABRIC_ID:016X}-{node_id:016X}-{postfix}",
    )
    return next(
        device.id
        for device in dr.async_get(hass).devices
        if identifier in device.identifiers
    )
