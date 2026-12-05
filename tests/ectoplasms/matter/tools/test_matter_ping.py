"""Tests for the spook__matter_ping tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, Any

from matter_server.common.errors import NodeNotExists
from matter_server.common.models import APICommand

import pytest

from ..conftest import (
    BRIDGE,
    DROPPED,
    LIGHT,
    SENSOR,
    STRING_LIGHTS,
    device_id,
    waiting,
)
from .conftest import budget_of

if TYPE_CHECKING:
    from matter_server.client import MatterClient
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from ..conftest import FakeServer
    from .conftest import CallTool

_NAME = "spook__matter_ping"


def _pinged(server: FakeServer) -> list[int]:
    """Return the nodes the server was asked to ping, in order."""
    return [args["node_id"] for args in server.commands(APICommand.PING_NODE)]


@pytest.mark.usefixtures("network")
async def test_one_at_a_time_and_one_failing(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    server: FakeServer,
) -> None:
    """Never side by side; one that fails does not stop the rest."""
    pinging = 0
    most = 0

    async def _answer(args: dict[str, Any]) -> Any:
        nonlocal pinging, most
        pinging += 1
        most = max(most, pinging)
        await asyncio.sleep(0.01)
        pinging -= 1
        if args["node_id"] == SENSOR:
            return NodeNotExists("Node 38 does not exist or is not yet interviewed")
        return {"fd00::30": True, "192.168.1.30": False}

    server.answers[APICommand.PING_NODE] = _answer

    result = await call(
        _NAME,
        hass_admin_user,
        device_ids=[device_id(hass, SENSOR), device_id(hass, LIGHT)],
    )

    assert not result.error
    assert most == 1
    assert _pinged(server) == [SENSOR, LIGHT]

    sensor, light = result.data["results"]
    assert sensor == {
        "device_id": device_id(hass, SENSOR),
        "name": "Mock Temperature Sensor",
        "node_id": SENSOR,
        "pinged": True,
        "responded": None,
        "addresses": None,
        "error": "Node 38 does not exist or is not yet interviewed",
    }
    assert light == {
        "device_id": device_id(hass, LIGHT),
        "name": "Mock OnOff Light",
        "node_id": LIGHT,
        "pinged": True,
        # One address answering is the node answering.
        "responded": True,
        "addresses": {"fd00::30": True, "192.168.1.30": False},
    }
    assert result.data["next"] == (
        "spook__matter_node with a device_id for why one did not respond: its "
        "network, IP addresses and links."
    )


@pytest.mark.usefixtures("network")
async def test_each_node_is_pinged_once(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    server: FakeServer,
) -> None:
    """The same device twice, or a bridge and a lamp behind it, is one ping."""
    server.answers[APICommand.PING_NODE] = {"fd00::70": True}
    bridge = device_id(hass, BRIDGE)
    lamp = device_id(hass, BRIDGE, STRING_LIGHTS)

    result = await call(_NAME, hass_admin_user, device_ids=[bridge, bridge, lamp])

    assert _pinged(server) == [BRIDGE]
    first, again = result.data["results"]
    assert first["device_id"] == bridge
    assert first["responded"] is True
    assert again == {
        "device_id": bridge,
        "name": "Hue Bridge",
        "node_id": BRIDGE,
        "pinged": False,
        "responded": None,
        "addresses": None,
        "requested_device_id": lamp,
        "resolved_to_node": (
            f"Device {lamp} is bridged by this Matter bridge. The Matter "
            "server talks to the bridge, so this is about the bridge."
        ),
        "reason": f"The same node as device {bridge}: pinged once, there.",
    }


@pytest.mark.usefixtures("network")
async def test_no_address_to_ping(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    server: FakeServer,
) -> None:
    """No address is no answer, and the row says why."""
    server.answers[APICommand.PING_NODE] = {}

    result = await call(_NAME, hass_admin_user, device_ids=[device_id(hass, SENSOR)])

    (sensor,) = result.data["results"]
    assert sensor["responded"] is False
    assert sensor["addresses"] == {}
    assert sensor["reason"] == "The Matter server found no IP address to ping it on."


@pytest.mark.usefixtures("network")
async def test_an_unknown_device_does_not_stop_the_rest(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    server: FakeServer,
) -> None:
    """A device that is not there gets its row, and the others their ping."""
    server.answers[APICommand.PING_NODE] = {"fd00::30": True}

    result = await call(
        _NAME, hass_admin_user, device_ids=["nope", device_id(hass, LIGHT)]
    )

    nope, light = result.data["results"]
    assert nope == {
        "device_id": "nope",
        "name": None,
        "node_id": None,
        "pinged": False,
        "responded": None,
        "addresses": None,
        "error": "There is no device with ID nope.",
    }
    assert light["responded"] is True
    assert _pinged(server) == [LIGHT]


@pytest.mark.usefixtures("network")
async def test_each_node_is_found_right_before_its_ping(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    server: FakeServer,
) -> None:
    """A node the server removes during an earlier ping is not pinged after."""
    light = device_id(hass, LIGHT)

    async def _answer(args: dict[str, Any]) -> Any:
        if args["node_id"] == SENSOR:
            server.remove_node(LIGHT)
        return {"fd00::38": True}

    server.answers[APICommand.PING_NODE] = _answer

    result = await call(
        _NAME, hass_admin_user, device_ids=[device_id(hass, SENSOR), light]
    )

    sensor, gone = result.data["results"]
    assert sensor["responded"] is True
    # The Matter integration removed its device along with the node.
    assert gone["pinged"] is False
    assert gone["error"] == f"There is no device with ID {light}."
    assert _pinged(server) == [SENSOR]


@pytest.mark.usefixtures("network")
async def test_a_dropped_connection_is_a_failure(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    server: FakeServer,
) -> None:
    """A drop fails that ping, and the next is not sent over a connection that is gone."""
    server.answers[APICommand.PING_NODE] = DROPPED

    result = await call(
        _NAME,
        hass_admin_user,
        device_ids=[device_id(hass, SENSOR), device_id(hass, LIGHT)],
    )

    sensor, light = result.data["results"]
    assert sensor["pinged"] is True
    assert sensor["error"] == "The connection to the Matter server dropped."
    assert light["pinged"] is False
    # Disconnected, or already unloaded for the reload the drop starts:
    # either way, not asked.
    assert light["error"].startswith("Spook could not look at the Matter network: ")
    assert _pinged(server) == [SENSOR]
    # The Matter integration reloads after a drop, as it does for real.
    await hass.async_block_till_done()


@pytest.mark.usefixtures("network")
async def test_a_sleepy_node_uses_up_the_time(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    server: FakeServer,
    clients: list[MatterClient],
) -> None:
    """Out of time: what was done is kept, the rest told, to ask again for."""
    bridge = device_id(hass, BRIDGE)
    light = device_id(hass, LIGHT)

    async def _answer(args: dict[str, Any]) -> Any:
        # The sensor sleeps, and does not wake up in time.
        if args["node_id"] == SENSOR:
            await asyncio.Event().wait()
        return {"fd00::1": True}

    server.answers[APICommand.PING_NODE] = _answer

    with budget_of(0.05):
        result = await call(
            _NAME,
            hass_admin_user,
            device_ids=[bridge, device_id(hass, SENSOR), light],
        )

    done, sensor, late = result.data["results"]
    assert done["responded"] is True
    assert sensor["pinged"] is True
    assert sensor["error"] == (
        "Spook's time for the whole answer, 0.05 seconds, ran out before the "
        "Matter server answered."
    )
    assert late == {
        "device_id": light,
        "name": "Mock OnOff Light",
        "node_id": LIGHT,
        "pinged": False,
        "responded": None,
        "addresses": None,
        "reason": "Not pinged: Spook's time for this call ran out first.",
    }
    assert result.data["next"].startswith(
        f"spook__matter_ping again with device_ids {light}: Spook ran out of "
        "time before it reached them;"
    )
    assert _pinged(server) == [BRIDGE, SENSOR]
    # Nothing waits for the answer that never came.
    assert waiting(clients[-1]) == {}


@pytest.mark.usefixtures("network")
async def test_a_cancelled_tool_stops(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    server: FakeServer,
    clients: list[MatterClient],
) -> None:
    """Stopping the tool itself stops it, rather than counting as a failure."""
    asked = asyncio.Event()

    async def _answer(args: dict[str, Any]) -> Any:
        _ = args
        asked.set()
        await asyncio.Event().wait()

    server.answers[APICommand.PING_NODE] = _answer

    task = asyncio.create_task(
        call(
            _NAME,
            hass_admin_user,
            device_ids=[device_id(hass, SENSOR), device_id(hass, LIGHT)],
        )
    )
    await asked.wait()
    task.cancel()

    with pytest.raises(asyncio.CancelledError):
        await task
    assert _pinged(server) == [SENSOR]
    assert waiting(clients[-1]) == {}


@pytest.mark.usefixtures("network")
async def test_a_non_admin_is_refused(
    hass: HomeAssistant,
    call: CallTool,
    hass_read_only_user: MockUser,
    server: FakeServer,
) -> None:
    """Sending over the network is for an administrator."""
    result = await call(_NAME, hass_read_only_user, device_ids=[device_id(hass, LIGHT)])

    assert result.error
    assert result.data["error"] == "Spook's tools are for administrators only."
    assert _pinged(server) == []


@pytest.mark.usefixtures("network")
async def test_a_request_without_a_user_is_refused(
    hass: HomeAssistant,
    call: CallTool,
    server: FakeServer,
) -> None:
    """Sending over the network wants to know who asked."""
    result = await call(_NAME, None, device_ids=[device_id(hass, LIGHT)])

    assert result.error
    assert result.data["error"] == (
        "Spook only makes changes for a signed-in administrator, and this "
        "request has no user."
    )
    assert _pinged(server) == []
