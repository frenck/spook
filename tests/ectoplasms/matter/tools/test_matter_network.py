"""Tests for the spook__matter_network tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from matter_server.common.errors import UnknownError
from matter_server.common.models import APICommand

from homeassistant.setup import async_setup_component
import pytest
from tests.tool_helpers import SPOOK_CREDIT

from ..conftest import (
    BRIDGE,
    DROPPED,
    LIGHT,
    MATTER,
    NODE_FIXTURES,
    SENSOR,
    TOPOLOGY,
    device_id,
    server_info,
)

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable

    from pytest_homeassistant.common import MockConfigEntry, MockUser

    from homeassistant.core import HomeAssistant

    from ..conftest import FakeServer
    from .conftest import CallTool

_NAME = "spook__matter_network"
_TOPOLOGY_TIMEOUT = "custom_components.spook.ectoplasms.matter.nodes.TOPOLOGY_TIMEOUT"


async def test_the_unavailable_nodes_by_default(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
    server: FakeServer,
) -> None:
    """Only the node the server lost, with the server it is on."""
    result = await call(_NAME, hass_admin_user)

    assert not result.error
    data = result.data
    assert data["server"] == {
        "entry_id": network.entry_id,
        "title": "Matter",
        "state": "connected",
        "sdk_version": "2026.11.0",
        "schema_version": 13,
        "fabric_id": 12341234,
        "compressed_fabric_id": "000000001234ABCD",
        "wifi_credentials_set": False,
        "thread_credentials_set": True,
        "bluetooth_enabled": True,
        "ble_proxy_enabled": False,
        "node_count": 3,
        "available_count": 2,
        "unavailable_count": 1,
        "bridge_count": 1,
        "network_type_counts": {"ethernet": 1, "thread": 2},
        "not_in_topology_count": 0,
    }
    assert data["total"] == 1
    assert data["devices"] == [
        {
            "device_id": device_id(hass, SENSOR),
            "name": "Mock Temperature Sensor",
            "node_id": SENSOR,
            "available": False,
            "is_bridge": False,
            "network_type": "thread",
            "role": "sleepy_end_device",
        }
    ]
    assert "spook__matter_node" in data["next"]
    assert "spook__matter_ping" in data["next"]

    # From the server's cache: reading every node again is for a person to
    # ask for.
    assert server.commands(APICommand.GET_NETWORK_TOPOLOGY) == [{"refresh": False}]


@pytest.mark.usefixtures("network")
@pytest.mark.parametrize(
    ("wanted", "expected"),
    [
        ("all", [LIGHT, SENSOR, BRIDGE]),
        ("bridges", [BRIDGE]),
        ("thread", [LIGHT, SENSOR]),
        ("ethernet", [BRIDGE]),
        ("wifi", []),
    ],
)
async def test_the_filters(
    call: CallTool,
    hass_admin_user: MockUser,
    wanted: str,
    expected: list[int],
) -> None:
    """Each filter takes the nodes of its kind, sorted by node ID."""
    result = await call(_NAME, hass_admin_user, filter=wanted)

    assert not result.error
    assert [row["node_id"] for row in result.data["devices"]] == expected
    assert result.data["total"] == len(expected)


@pytest.mark.usefixtures("network")
async def test_a_row_without_a_role_leaves_it_out(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
) -> None:
    """The topology gives the bridge no role: left out, not None."""
    result = await call(_NAME, hass_admin_user, filter="bridges")

    assert result.data["devices"] == [
        {
            "device_id": device_id(hass, BRIDGE),
            "name": "Hue Bridge",
            "node_id": BRIDGE,
            "available": True,
            "is_bridge": True,
            "network_type": "ethernet",
        }
    ]
    assert result.data["next"] == (
        "spook__matter_node with a device_id for the network, fabrics and "
        "links of one node."
    )


@pytest.mark.usefixtures("network")
async def test_paging(call: CallTool, hass_admin_user: MockUser) -> None:
    """A page says where the next one starts; the last one says nothing more."""
    first = await call(_NAME, hass_admin_user, filter="all", limit=2)

    assert [row["node_id"] for row in first.data["devices"]] == [LIGHT, SENSOR]
    assert first.data["total"] == len(NODE_FIXTURES)
    assert "an offset of 2" in first.data["next"]

    last = await call(_NAME, hass_admin_user, filter="all", limit=2, offset=2)

    assert [row["node_id"] for row in last.data["devices"]] == [BRIDGE]
    assert "offset" not in last.data["next"]


@pytest.mark.usefixtures("network")
async def test_an_offset_past_the_end(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Past the end is told, not an empty list that looks like a healthy network."""
    result = await call(_NAME, hass_admin_user, filter="all", offset=10)

    assert result.data["devices"] == []
    assert result.data["next"] == (
        "The offset 10 is past the end: there are 3 nodes with filter "
        "'all'. Ask again with a lower offset."
    )


@pytest.mark.usefixtures("spook_tools")
async def test_nothing_unavailable(
    call: CallTool,
    hass_admin_user: MockUser,
    make_matter: Callable[[], Awaitable[MockConfigEntry]],
    server: FakeServer,
) -> None:
    """Every node there: nothing to list, and nothing more to look at."""
    for node in server.nodes:
        node["available"] = True
    await make_matter()

    result = await call(_NAME, hass_admin_user)

    assert result.data["devices"] == []
    assert result.data["total"] == 0
    assert result.data["server"]["unavailable_count"] == 0
    assert result.data["next"] == "Nothing more to look at."


@pytest.mark.usefixtures("spook_tools")
async def test_a_server_without_topology(
    call: CallTool,
    hass_admin_user: MockUser,
    make_matter: Callable[[], Awaitable[MockConfigEntry]],
    server: FakeServer,
) -> None:
    """An older server has no topology: said so, never asked, never made up."""
    server.info = server_info(schema_version=11)
    await make_matter()

    result = await call(_NAME, hass_admin_user, filter="all")

    assert not result.error
    data = result.data
    # The client itself refuses, before it sends anything.
    assert data["server"]["topology_unavailable"] == (
        "The Matter server does not support this, at schema version 11: "
        "Command not available due to incompatible server version. Update "
        "the Matter Server to a version that supports at least api schema 13."
    )
    # Without a topology, the server does not say which network a node is on.
    assert "network_type_counts" not in data["server"]
    assert [row["node_id"] for row in data["devices"]] == [LIGHT, SENSOR, BRIDGE]
    for row in data["devices"]:
        assert "network_type" not in row
        assert "role" not in row
    assert server.commands(APICommand.GET_NETWORK_TOPOLOGY) == []


@pytest.mark.usefixtures("spook_tools")
async def test_a_network_filter_without_topology_is_refused(
    call: CallTool,
    hass_admin_user: MockUser,
    make_matter: Callable[[], Awaitable[MockConfigEntry]],
    server: FakeServer,
) -> None:
    """Spook cannot tell who is on Thread, rather than answer nobody is."""
    server.info = server_info(schema_version=11)
    await make_matter()

    result = await call(_NAME, hass_admin_user, filter="thread")

    assert result.error
    assert result.data["error"].startswith(
        "Spook cannot tell which nodes are on thread without the server's "
        "network topology: The Matter server does not support this, at "
        "schema version 11"
    )


@pytest.mark.usefixtures("network")
async def test_a_topology_the_server_does_not_hand_over(
    call: CallTool,
    hass_admin_user: MockUser,
    server: FakeServer,
) -> None:
    """The server failing on the topology is told, and the rest still stands."""
    server.answers[APICommand.GET_NETWORK_TOPOLOGY] = UnknownError("Diagnostics busy")

    result = await call(_NAME, hass_admin_user, filter="all")

    assert not result.error
    assert result.data["server"]["topology_unavailable"] == "Diagnostics busy"
    assert result.data["total"] == len(NODE_FIXTURES)


@pytest.mark.usefixtures("spook_tools")
async def test_matter_not_set_up(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
) -> None:
    """Matter there, but no server set up: nothing to look at, and said so."""
    assert await async_setup_component(hass, MATTER, {})

    result = await call(_NAME, hass_admin_user)

    assert not result.error
    assert result.data == {
        "devices": [],
        "next": (
            "Nothing to look at: Matter is not set up in this house, or it is disabled."
        ),
        "credit": SPOOK_CREDIT,
    }


async def test_matter_not_loaded(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
) -> None:
    """A server that is not loaded is told, not a network without trouble."""
    assert await hass.config_entries.async_unload(network.entry_id)

    result = await call(_NAME, hass_admin_user)

    assert result.data["server"] == {
        "entry_id": network.entry_id,
        "title": "Matter",
        "state": "not_loaded",
        "config_entry_state": "not_loaded",
        "error": (
            "Spook could not look at the Matter network: The Matter "
            "integration is not loaded."
        ),
    }
    assert result.data["devices"] == []
    assert result.data["next"].startswith("Spook could not read the Matter network")


@pytest.mark.usefixtures("network")
async def test_a_disconnected_client(
    call: CallTool,
    hass_admin_user: MockUser,
    server: FakeServer,
) -> None:
    """Loaded, but without its server: told, and nothing is asked."""
    server.up = False
    asked = len(server.sent)

    result = await call(_NAME, hass_admin_user, filter="all")

    assert result.data["server"]["state"] == "disconnected"
    assert result.data["server"]["error"] == (
        "Spook could not look at the Matter network: Home Assistant is not "
        "connected to the Matter server."
    )
    assert result.data["devices"] == []
    assert len(server.sent) == asked


@pytest.mark.usefixtures("network")
async def test_a_non_admin_is_refused(
    call: CallTool, hass_read_only_user: MockUser
) -> None:
    """The tools are for administrators."""
    result = await call(_NAME, hass_read_only_user)

    assert result.error
    assert result.data["error"] == "Spook's tools are for administrators only."


@pytest.mark.usefixtures("network")
async def test_a_node_missing_from_the_topology(
    call: CallTool,
    hass_admin_user: MockUser,
    server: FakeServer,
) -> None:
    """A node the topology has nothing on is counted, and the gap told."""
    server.answers[APICommand.GET_NETWORK_TOPOLOGY] = {
        **TOPOLOGY,
        "nodes": [node for node in TOPOLOGY["nodes"] if node.get("node_id") != BRIDGE],
    }

    result = await call(_NAME, hass_admin_user, filter="ethernet")

    assert not result.error
    counts = result.data["server"]
    assert counts["network_type_counts"] == {"thread": 2}
    assert counts["not_in_topology_count"] == 1
    assert result.data["devices"] == []
    assert result.data["not_in_topology"] == (
        "1 nodes are not in the server's topology, so no network filter "
        "takes them: their network is not known. Filter 'all' lists them; "
        "spook__matter_node tells the network of one."
    )


@pytest.mark.usefixtures("network")
async def test_a_topology_that_takes_too_long(
    call: CallTool,
    hass_admin_user: MockUser,
    server: FakeServer,
) -> None:
    """A server that does not hand over its topology does not hold the tool."""

    async def _never(args: dict[str, Any]) -> Any:
        _ = args
        await asyncio.Event().wait()

    server.answers[APICommand.GET_NETWORK_TOPOLOGY] = _never

    with patch(_TOPOLOGY_TIMEOUT, 0.01):
        result = await call(_NAME, hass_admin_user, filter="all")

    assert result.data["server"]["topology_unavailable"] == (
        "The Matter server did not answer within 0.01 seconds."
    )
    assert result.data["total"] == len(NODE_FIXTURES)


async def test_a_connection_that_drops_while_reading(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
    server: FakeServer,
) -> None:
    """The server tells how the connection stands after, not as it was before."""
    _ = network
    server.answers[APICommand.GET_NETWORK_TOPOLOGY] = DROPPED

    result = await call(_NAME, hass_admin_user, filter="all")

    assert result.data["server"]["state"] == "disconnected"
    assert result.data["server"]["topology_unavailable"] == (
        "The connection to the Matter server dropped."
    )
    # The Matter integration reloads after a drop, as it does for real.
    await hass.async_block_till_done()
