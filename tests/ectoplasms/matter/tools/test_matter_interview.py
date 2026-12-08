"""Tests for the spook__matter_interview tool.

The interview is the Matter server's. The tool waits for it a while, and
past that tells the server is still at it. The made-up server here keeps
its answer until the test lets it go, which shows what the client keeps
of a command Spook stopped waiting for: nothing.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, Any

from matter_server.common.errors import NodeInterviewFailed
from matter_server.common.models import APICommand

import pytest
from tests.tool_helpers import SPOOK_CREDIT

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

_NAME = "spook__matter_interview"


def _interviewed(server: FakeServer) -> list[int]:
    """Return the nodes the server was asked to interview, in order."""
    return [args["node_id"] for args in server.commands(APICommand.INTERVIEW_NODE)]


@pytest.mark.usefixtures("network")
async def test_an_interview(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    server: FakeServer,
) -> None:
    """The server interviews the node, and the tool says it finished."""
    result = await call(_NAME, hass_admin_user, device_id=device_id(hass, LIGHT))

    assert not result.error
    assert result.data == {
        "device_id": device_id(hass, LIGHT),
        "name": "Mock OnOff Light",
        "node_id": LIGHT,
        "finished": True,
        "next": "spook__matter_node to see the node as the interview found it.",
        "credit": SPOOK_CREDIT,
    }
    assert _interviewed(server) == [LIGHT]


@pytest.mark.usefixtures("network")
async def test_a_bridged_device_interviews_the_bridge(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    server: FakeServer,
) -> None:
    """One lamp behind a bridge interviews the bridge, and that is said."""
    lamp = device_id(hass, BRIDGE, STRING_LIGHTS)

    result = await call(_NAME, hass_admin_user, device_id=lamp)

    assert result.data["device_id"] == device_id(hass, BRIDGE)
    assert result.data["requested_device_id"] == lamp
    assert "bridged by this Matter bridge" in result.data["resolved_to_node"]
    assert _interviewed(server) == [BRIDGE]


@pytest.mark.usefixtures("network")
async def test_a_failed_interview(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    server: FakeServer,
) -> None:
    """The server failing is told in its own words."""
    server.answers[APICommand.INTERVIEW_NODE] = NodeInterviewFailed(
        "Failed to interview node 30"
    )

    result = await call(_NAME, hass_admin_user, device_id=device_id(hass, LIGHT))

    assert result.error
    assert result.data["error"] == (
        "The Matter server could not interview it: Failed to interview node 30."
    )


@pytest.mark.usefixtures("network")
async def test_a_failed_interview_of_an_unavailable_node(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    server: FakeServer,
) -> None:
    """That the node was unavailable is a fact worth adding, not a guess."""
    server.answers[APICommand.INTERVIEW_NODE] = NodeInterviewFailed(
        "Failed to interview node 38"
    )

    result = await call(_NAME, hass_admin_user, device_id=device_id(hass, SENSOR))

    assert result.data["error"] == (
        "The Matter server could not interview it: Failed to interview node "
        "38. It was unavailable when Spook asked: the interview has to reach "
        "the node."
    )


@pytest.mark.usefixtures("network")
async def test_past_the_wait(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    server: FakeServer,
    clients: list[MatterClient],
) -> None:
    """Past the wait, the server goes on, and the client keeps nothing of it."""
    done = asyncio.Event()
    answered = asyncio.Event()

    async def _answer(args: dict[str, Any]) -> Any:
        _ = args
        await done.wait()
        answered.set()

    server.answers[APICommand.INTERVIEW_NODE] = _answer

    with budget_of(0.01):
        result = await call(_NAME, hass_admin_user, device_id=device_id(hass, LIGHT))

    assert not result.error
    data = result.data
    assert data["finished"] is False
    assert data["last_interview_before"] == "2022-11-29T21:23:48.485057"
    assert data["note"] == (
        "The Matter server is still interviewing it. Spook stopped waiting "
        "after 0.01 seconds; the server goes on by itself."
    )
    assert "spook__matter_node in a few minutes" in data["next"]
    assert "later than 2022-11-29T21:23:48.485057" in data["next"]

    # Nothing left waiting in the client, and the server was not told.
    client = clients[-1]
    assert waiting(client) == {}
    assert _interviewed(server) == [LIGHT]

    # The answer that comes in after is one nobody waits for: the client
    # passes it over, keeps nothing, and stays connected.
    done.set()
    await answered.wait()
    await hass.async_block_till_done()
    assert waiting(client) == {}
    assert client.connection.connected


@pytest.mark.usefixtures("network")
async def test_a_dropped_connection(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    server: FakeServer,
) -> None:
    """The client giving up is not knowing how it went, and that is said."""
    server.answers[APICommand.INTERVIEW_NODE] = DROPPED

    result = await call(_NAME, hass_admin_user, device_id=device_id(hass, LIGHT))

    assert result.error
    assert result.data["error"].startswith(
        "The connection to the Matter server dropped while it interviewed the node."
    )
    assert "spook__matter_node" in result.data["error"]
    # The Matter integration reloads after a drop, as it does for real.
    await hass.async_block_till_done()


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

    server.answers[APICommand.INTERVIEW_NODE] = _answer

    task = asyncio.create_task(
        call(_NAME, hass_admin_user, device_id=device_id(hass, LIGHT))
    )
    await asked.wait()
    task.cancel()

    with pytest.raises(asyncio.CancelledError):
        await task
    assert waiting(clients[-1]) == {}


@pytest.mark.usefixtures("network")
async def test_an_unknown_device(
    call: CallTool,
    hass_admin_user: MockUser,
    server: FakeServer,
) -> None:
    """A device ID that is not there is refused, and nothing is asked."""
    result = await call(_NAME, hass_admin_user, device_id="nope")

    assert result.error
    assert result.data["error"] == "There is no device with ID nope."
    assert _interviewed(server) == []


@pytest.mark.usefixtures("network")
async def test_a_non_admin_is_refused(
    hass: HomeAssistant,
    call: CallTool,
    hass_read_only_user: MockUser,
    server: FakeServer,
) -> None:
    """Interviewing is for an administrator."""
    result = await call(_NAME, hass_read_only_user, device_id=device_id(hass, LIGHT))

    assert result.error
    assert result.data["error"] == "Spook's tools are for administrators only."
    assert _interviewed(server) == []
