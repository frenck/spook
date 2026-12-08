"""Tests for the spook__matter_node tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from matter_server.common.errors import NodeNotResolving
from matter_server.common.models import APICommand
from pytest_homeassistant.common import MockConfigEntry

from homeassistant.helpers import device_registry as dr
import pytest
from tests.tool_helpers import SPOOK_CREDIT

from ..conftest import (
    BRIDGE,
    BRIDGED_DEVICES,
    COMPRESSED_FABRIC_ID,
    DROPPED,
    LIGHT,
    MATTER,
    SENSOR,
    STRING_LIGHTS,
    device_id,
    server_info,
)
from .conftest import budget_of

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable

    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from ..conftest import FakeServer
    from .conftest import CallTool

_NAME = "spook__matter_node"
_NODE = "custom_components.spook.ectoplasms.matter.tools.matter_node"
_DIAGNOSTICS_TIMEOUT = f"{_NODE}._DIAGNOSTICS_TIMEOUT"
_ICD_TIMEOUT = f"{_NODE}._ICD_TIMEOUT"


@pytest.mark.usefixtures("network")
async def test_a_node_in_depth(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    server: FakeServer,
) -> None:
    """Everything of one node: itself, the server's diagnostics, its links."""
    result = await call(_NAME, hass_admin_user, device_id=device_id(hass, LIGHT))

    assert not result.error
    assert result.data == {
        "device_id": device_id(hass, LIGHT),
        "name": "Mock OnOff Light",
        "node_id": LIGHT,
        "available": True,
        "is_bridge": False,
        "vendor_name": "Nabu Casa",
        "vendor_id": 65521,
        "product_name": "Mock Light",
        "product_id": 32768,
        "software_version": "v1.0",
        "hardware_version": "v1.0",
        "date_commissioned": "2022-11-29T21:23:48.485051",
        "last_interview": "2022-11-29T21:23:48.485057",
        "diagnostics": {
            "network_type": "thread",
            "node_type": "unknown",
            "ip_addresses": ["fd00::30"],
            "mac_address": "9e:2c:3a:4b:5c:6d:7e:8f",
            "fabrics": [
                {
                    "fabric_index": 1,
                    "fabric_id": 1,
                    "vendor_id": 65521,
                    "vendor_name": "Nabu Casa",
                    "home_assistant": True,
                },
                {
                    "fabric_index": 2,
                    "fabric_id": 77,
                    "vendor_id": 24582,
                    "vendor_name": "Google",
                    "label": "Home",
                    "home_assistant": False,
                },
            ],
        },
        "icd": {"supported": False},
        "topology": {
            "network_type": "thread",
            "role": "router",
            "links": [
                {
                    "other_end": {
                        "kind": "border_router",
                        "host_name": "Kitchen speaker",
                        "vendor_name": "Google",
                    },
                    "network": "thread",
                    "strength": "strong",
                    "this_to_other": {"strength": "strong", "lqi": 3, "rssi": -58},
                    "other_to_this": {"strength": "strong", "lqi": 3, "rssi": -60},
                },
                # The sensor is the source of this link: its directions are
                # turned to read from the light.
                {
                    "other_end": {
                        "kind": "matter",
                        "device_id": device_id(hass, SENSOR),
                        "name": "Mock Temperature Sensor",
                        "node_id": SENSOR,
                    },
                    "network": "thread",
                    "strength": "medium",
                    "this_to_other": {"strength": "medium", "lqi": 2},
                    "other_to_this": {"strength": "weak", "lqi": 1, "rssi": -90},
                    "via_route_table": False,
                },
            ],
        },
        "next": (
            "spook__matter_ping when it responds slowly or drops out; "
            "spook__matter_interview when its entities or values look wrong, "
            "or after a firmware update."
        ),
        "credit": SPOOK_CREDIT,
    }
    assert server.commands(APICommand.GET_ICD_STATE) == [{"node_id": LIGHT}]


@pytest.mark.usefixtures("network")
async def test_a_bridged_device_resolves_to_the_bridge(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
) -> None:
    """One lamp behind a bridge is the bridge to Matter, and that is said."""
    lamp = device_id(hass, BRIDGE, STRING_LIGHTS)

    result = await call(_NAME, hass_admin_user, device_id=lamp)

    assert not result.error
    data = result.data
    assert data["device_id"] == device_id(hass, BRIDGE)
    assert data["node_id"] == BRIDGE
    assert data["requested_device_id"] == lamp
    assert data["resolved_to_node"] == (
        f"Device {lamp} is bridged by this Matter bridge. The Matter server "
        "talks to the bridge, so this is about the bridge."
    )
    assert data["is_bridge"] is True
    assert data["bridged_device_count"] == BRIDGED_DEVICES
    assert data["diagnostics"]["node_type"] == "bridge"
    # The topology gives it no links, and no role: left out, not None.
    assert data["topology"] == {"network_type": "ethernet", "links": []}


@pytest.mark.usefixtures("network")
async def test_an_unavailable_node(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
) -> None:
    """A lost node gets a ping first; an interview would not reach it."""
    result = await call(_NAME, hass_admin_user, device_id=device_id(hass, SENSOR))

    assert result.data["available"] is False
    assert result.data["topology"]["role"] == "sleepy_end_device"
    assert result.data["next"].startswith("spook__matter_ping to see whether")
    assert "spook__matter_interview once it is available again" in result.data["next"]


@pytest.mark.usefixtures("network")
async def test_a_node_that_sleeps(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    server: FakeServer,
) -> None:
    """What the server keeps of an ICD is told, without the values it has not."""
    server.answers[APICommand.GET_ICD_STATE] = {
        "supported": True,
        "lit_supported": True,
        "registered": True,
        "operating_mode": "lit",
        "awake": False,
        "available": None,
        "next_expected_checkin": 1764871000000,
    }

    result = await call(_NAME, hass_admin_user, device_id=device_id(hass, SENSOR))

    assert result.data["icd"] == {
        "supported": True,
        "lit_supported": True,
        "registered": True,
        "operating_mode": "lit",
        "awake": False,
        # Epoch milliseconds from the server, a time in UTC here.
        "next_expected_checkin": "2025-12-04T17:56:40+00:00",
    }


@pytest.mark.usefixtures("spook_tools")
async def test_a_server_without_topology_or_icd(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    make_matter: Callable[[], Awaitable[MockConfigEntry]],
    server: FakeServer,
) -> None:
    """An older server is not asked what it cannot tell, and that is said."""
    server.info = server_info(schema_version=11)
    await make_matter()

    result = await call(_NAME, hass_admin_user, device_id=device_id(hass, LIGHT))

    assert not result.error
    data = result.data
    # The client itself refuses, before it sends anything.
    assert data["topology_unavailable"] == (
        "The Matter server does not support this, at schema version 11: "
        "Command not available due to incompatible server version. Update "
        "the Matter Server to a version that supports at least api schema 13."
    )
    assert data["icd_unavailable"] == (
        "The Matter server does not support this, at schema version 11: "
        "Command not available due to incompatible server version. Update "
        "the Matter Server to a version that supports at least api schema 12."
    )
    assert "topology" not in data
    assert "icd" not in data
    assert data["diagnostics"]["network_type"] == "thread"
    assert server.commands(APICommand.GET_NETWORK_TOPOLOGY) == []
    assert server.commands(APICommand.GET_ICD_STATE) == []


@pytest.mark.usefixtures("network")
async def test_diagnostics_that_fail(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    server: FakeServer,
) -> None:
    """The server failing on the diagnostics is told; the rest still stands."""
    server.answers[APICommand.READ_ATTRIBUTE] = NodeNotResolving("No CASE session")

    result = await call(_NAME, hass_admin_user, device_id=device_id(hass, LIGHT))

    assert not result.error
    assert result.data["diagnostics_error"] == "No CASE session"
    assert "diagnostics" not in result.data
    assert result.data["vendor_name"] == "Nabu Casa"
    assert result.data["topology"]["network_type"] == "thread"


@pytest.mark.usefixtures("network")
async def test_diagnostics_that_take_too_long(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    server: FakeServer,
) -> None:
    """A node that does not answer does not hold the tool."""

    async def _never(args: dict[str, Any]) -> Any:
        _ = args
        await asyncio.Event().wait()

    server.answers[APICommand.READ_ATTRIBUTE] = _never

    with patch(_DIAGNOSTICS_TIMEOUT, 0.01):
        result = await call(_NAME, hass_admin_user, device_id=device_id(hass, LIGHT))

    assert result.data["diagnostics_error"] == (
        "The Matter server did not answer within 0.01 seconds."
    )
    assert result.data["topology"]["network_type"] == "thread"


@pytest.mark.usefixtures("network")
async def test_a_dropped_connection(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    server: FakeServer,
) -> None:
    """The client giving up on a command is told as the connection dropping."""
    server.answers[APICommand.GET_NODE_IP_ADDRESSES] = DROPPED
    asked = len(server.sent)

    result = await call(_NAME, hass_admin_user, device_id=device_id(hass, LIGHT))

    assert not result.error
    assert result.data["diagnostics_error"] == (
        "The connection to the Matter server dropped."
    )
    # What came after is not asked over a connection that is gone.
    assert result.data["icd_unavailable"] == (
        "Home Assistant is not connected to the Matter server."
    )
    assert result.data["topology_unavailable"] == (
        "Home Assistant is not connected to the Matter server."
    )
    # Asked for the addresses, and nothing after.
    assert len(server.sent) == asked + 1
    # The Matter integration reloads after a drop, as it does for real.
    await hass.async_block_till_done()


@pytest.mark.usefixtures("network")
async def test_an_unknown_device(call: CallTool, hass_admin_user: MockUser) -> None:
    """A device ID that is not there is refused, saying so."""
    result = await call(_NAME, hass_admin_user, device_id="nope")

    assert result.error
    assert result.data["error"] == "There is no device with ID nope."


@pytest.mark.usefixtures("network")
async def test_a_device_of_another_integration(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
) -> None:
    """A device that is not Matter's is refused."""
    other = MockConfigEntry(domain="hue")
    other.add_to_hass(hass)
    lamp = dr.async_get(hass).async_get_or_create(
        config_entry_id=other.entry_id, identifiers={("hue", "lamp")}
    )

    result = await call(_NAME, hass_admin_user, device_id=lamp.id)

    assert result.error
    assert result.data["error"] == f"Device {lamp.id} is not a Matter device."


async def test_a_node_the_server_does_not_know(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
) -> None:
    """A Matter device left in the registry for a node the server lost is refused."""
    gone = dr.async_get(hass).async_get_or_create(
        config_entry_id=network.entry_id,
        identifiers={
            (
                MATTER,
                f"deviceid_{COMPRESSED_FABRIC_ID:016X}-{99:016X}-MatterNodeDevice",
            )
        },
    )

    result = await call(_NAME, hass_admin_user, device_id=gone.id)

    assert result.error
    assert result.data["error"] == (
        f"The Matter server does not know the node of device {gone.id} anymore."
    )


@pytest.mark.usefixtures("network")
async def test_a_disconnected_client(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    server: FakeServer,
) -> None:
    """Without the server, nothing is asked, and that is said."""
    server.up = False
    asked = len(server.sent)

    result = await call(_NAME, hass_admin_user, device_id=device_id(hass, LIGHT))

    assert result.error
    assert result.data["error"] == (
        "Spook could not look at the Matter network: Home Assistant is not "
        "connected to the Matter server."
    )
    assert len(server.sent) == asked


async def test_matter_not_loaded(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
) -> None:
    """A device of a server that is not loaded is refused, saying why."""
    light = device_id(hass, LIGHT)
    assert await hass.config_entries.async_unload(network.entry_id)

    result = await call(_NAME, hass_admin_user, device_id=light)

    assert result.error
    assert result.data["error"] == (
        "Spook could not look at the Matter network: The Matter integration "
        "is not loaded."
    )


async def _never(args: dict[str, Any]) -> Any:
    """Answer never, like a node that does not wake up."""
    _ = args
    await asyncio.Event().wait()


@pytest.mark.usefixtures("network")
async def test_an_icd_state_that_takes_too_long(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    server: FakeServer,
) -> None:
    """A server that does not tell whether a node sleeps does not hold the tool."""
    server.answers[APICommand.GET_ICD_STATE] = _never

    with patch(_ICD_TIMEOUT, 0.01):
        result = await call(_NAME, hass_admin_user, device_id=device_id(hass, LIGHT))

    assert result.data["icd_unavailable"] == (
        "The Matter server did not answer within 0.01 seconds."
    )
    assert result.data["topology"]["network_type"] == "thread"


@pytest.mark.usefixtures("network")
async def test_one_budget_for_the_three_reads(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    server: FakeServer,
) -> None:
    """Diagnostics that use up the time leave the rest unasked, and say so."""
    server.answers[APICommand.READ_ATTRIBUTE] = _never
    asked = len(server.sent)

    with budget_of(0.05):
        result = await call(_NAME, hass_admin_user, device_id=device_id(hass, LIGHT))

    assert result.data["diagnostics_error"] == (
        "Spook's time for the whole answer, 0.05 seconds, ran out before the "
        "Matter server answered."
    )
    not_asked = "Not asked: Spook's time for this answer ran out first."
    assert result.data["icd_unavailable"] == not_asked
    assert result.data["topology_unavailable"] == not_asked
    # What Home Assistant knows of the node itself still stands.
    assert result.data["vendor_name"] == "Nabu Casa"
    assert APICommand.GET_ICD_STATE not in [m.command for m in server.sent[asked:]]
