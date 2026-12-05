"""A Z-Wave network on Home Assistant's own Z-Wave JS integration, for the tests.

For Spook's Z-Wave JS actions and tools, and for X-ray's Z-Wave links. A
real config entry, set up the way Home Assistant does it, with a made-up
client underneath: no Z-Wave JS server, no stick. The library's own models
run on top of it, so a call to the controller or a node goes through the
library, down to the command it would send. What each command answers is
up to the test.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any
from unittest.mock import AsyncMock, MagicMock, patch

from pytest_homeassistant.common import MockConfigEntry
from zwave_js_server.model.driver import Driver
from zwave_js_server.model.version import VersionInfo

from homeassistant.helpers import device_registry as dr
import pytest

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable, Iterator

    from zwave_js_server.model.node import Node

    from homeassistant.core import HomeAssistant

ZWAVE_JS = "zwave_js"
HOME_ID = 3245146787

# The devices on the network, by node ID. Node 1 is the stick itself.
NODES = {2: "Front door lock", 3: "Kitchen light", 4: "Garden sensor"}

# Node statuses, as Z-Wave JS numbers them.
ASLEEP = 1
DEAD = 3
ALIVE = 4

# What a node with nothing to tell counts.
QUIET_STATISTICS = {
    "commandsTX": 0,
    "commandsRX": 0,
    "commandsDroppedTX": 0,
    "commandsDroppedRX": 0,
    "timeoutResponse": 0,
}

# What a command answers: a value, or an exception to raise. A coroutine
# function gets the command first, to take its time or keep a journal.
Answer = Any


def node_state(node_id: int) -> dict[str, Any]:
    """Return the state of a node, as little as the library and Home Assistant read.

    Not interviewed yet: Home Assistant adds its device and its status
    sensor and ping button, and waits with the rest.
    """
    return {
        "nodeId": node_id,
        "name": NODES.get(node_id, ""),
        "status": 4,
        "ready": False,
        "isControllerNode": node_id == 1,
        "values": [],
        "endpoints": [{"nodeId": node_id, "index": 0}],
    }


@dataclass
class FakeServer:
    """The Z-Wave JS server the made-up client talks to.

    Keeps every command it got, in order, and answers each from `answers`
    by its command name. A command without an answer succeeds.
    """

    sent: list[dict[str, Any]] = field(default_factory=list)
    answers: dict[str, Answer] = field(default_factory=dict)

    async def async_send_command(
        self, message: dict[str, Any], require_schema: int | None = None
    ) -> dict[str, Any]:
        """Answer a command that waits for its result."""
        _ = require_schema
        self.sent.append(message)

        answer = self.answers.get(message["command"], {"success": True})
        if callable(answer):
            answer = await answer(message)
        if isinstance(answer, BaseException):
            raise answer
        return answer

    async def async_send_command_no_wait(
        self, message: dict[str, Any], require_schema: int | None = None
    ) -> None:
        """Take a command that does not wait for its result."""
        await self.async_send_command(message, require_schema)

    def commands(self, command: str) -> list[dict[str, Any]]:
        """Return the commands of one kind that were sent, in order."""
        return [message for message in self.sent if message["command"] == command]


def _make_client(server: FakeServer, home_id: int) -> MagicMock:
    """Return a client that is connected to a network, and stays connected."""
    client = MagicMock()
    client.connected = True
    client.server_logging_enabled = False
    client.ws_server_url = "ws://localhost:3000"
    client.schema_version = 99
    client.version = VersionInfo(
        driver_version="15.0.0",
        server_version="3.0.0",
        home_id=home_id,
        min_schema_version=0,
        max_schema_version=99,
    )

    async def _listen(driver_ready: asyncio.Event) -> None:
        driver_ready.set()
        await asyncio.Event().wait()

    client.connect = AsyncMock()
    client.listen = AsyncMock(side_effect=_listen)
    client.disconnect = AsyncMock()
    client.async_send_command = AsyncMock(side_effect=server.async_send_command)
    client.async_send_command_no_wait = AsyncMock(
        side_effect=server.async_send_command_no_wait
    )
    client.driver = Driver(
        client,
        {
            "driver": {"ready": True},
            "controller": {
                "homeId": home_id,
                "ownNodeId": 1,
                "isRebuildingRoutes": False,
                "status": 0,
            },
            "nodes": [node_state(node_id) for node_id in (1, *NODES)],
        },
        {},
    )
    return client


@pytest.fixture
def server() -> FakeServer:
    """Return the made-up Z-Wave JS server."""
    return FakeServer()


@pytest.fixture
def make_network(
    hass: HomeAssistant, server: FakeServer
) -> Iterator[Callable[..., Awaitable[MockConfigEntry]]]:
    """Return a way to add a Z-Wave network, with a made-up client underneath.

    Each network talks to the server of the test, or to its own.
    """
    clients: dict[str, MagicMock] = {}

    def _client_for(url: str, *_args: Any, **_kwargs: Any) -> MagicMock:
        return clients[url]

    async def _make(
        title: str = "Z-Wave JS",
        home_id: int = HOME_ID,
        network_server: FakeServer | None = None,
    ) -> MockConfigEntry:
        url = f"ws://{home_id}"
        clients[url] = _make_client(network_server or server, home_id)
        entry = MockConfigEntry(
            domain=ZWAVE_JS,
            title=title,
            unique_id=str(home_id),
            data={"url": url},
        )
        entry.add_to_hass(hass)
        assert await hass.config_entries.async_setup(entry.entry_id)
        await hass.async_block_till_done()
        return entry

    with patch(
        "homeassistant.components.zwave_js.ZwaveClient", side_effect=_client_for
    ):
        yield _make


def device_id(hass: HomeAssistant, node_id: int, home_id: int = HOME_ID) -> str:
    """Return the device registry ID of a node."""
    identifier = (ZWAVE_JS, f"{home_id}-{node_id}")
    return next(
        device.id
        for device in dr.async_get(hass).devices
        if identifier in device.identifiers
    )


def set_node(entry: MockConfigEntry, node_id: int, **state: Any) -> Node:
    """Give a node what Z-Wave JS would tell about it, and return it.

    Interviewed, alive and quiet, unless the test says otherwise.
    """
    node = entry.runtime_data.client.driver.controller.nodes[node_id]
    node.update(
        {
            **node_state(node_id),
            "ready": True,
            "status": ALIVE,
            "statistics": QUIET_STATISTICS,
            "endpoints": [{"nodeId": node_id, "index": 0, "commandClasses": []}],
            **state,
        }
    )
    return node
