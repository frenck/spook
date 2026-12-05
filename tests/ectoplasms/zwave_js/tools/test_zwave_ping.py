"""Tests for the spook__zwave_ping tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from zwave_js_server.exceptions import FailedZWaveCommand

from homeassistant.helpers import device_registry as dr
import pytest

from ..conftest import HOME_ID, NODES, ZWAVE_JS, device_id
from .conftest import ASLEEP, DEAD, set_node

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockConfigEntry, MockUser

    from homeassistant.core import HomeAssistant

    from ..conftest import FakeServer
    from .conftest import CallTool

_NAME = "spook__zwave_ping"
PING = "node.ping"
_TOOL = "custom_components.spook.ectoplasms.zwave_js.tools.zwave_ping"
FRONT_DOOR, KITCHEN, GARDEN = 2, 3, 4


def _pinged(server: FakeServer) -> list[int]:
    """Return the nodes pinged, in order."""
    return [message["nodeId"] for message in server.commands(PING)]


async def test_one_at_a_time_and_one_failing(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
    server: FakeServer,
) -> None:
    """Each node waits for the one before, and a failure stops nothing."""
    set_node(network, FRONT_DOOR, status=DEAD)
    in_flight: list[int] = []
    most_at_once = 0

    async def _answer(message: dict[str, Any]) -> Any:
        nonlocal most_at_once
        in_flight.append(message["nodeId"])
        most_at_once = max(most_at_once, len(in_flight))
        # Room for another ping to start, if the tool would let it.
        await asyncio.sleep(0)
        in_flight.remove(message["nodeId"])

        if message["nodeId"] == KITCHEN:
            return FailedZWaveCommand("1", 204, "Node did not respond")
        return {"responded": message["nodeId"] != FRONT_DOOR}

    server.answers[PING] = _answer

    result = await call(
        _NAME,
        hass_admin_user,
        device_ids=[device_id(hass, node_id) for node_id in NODES],
    )

    assert not result.error
    assert most_at_once == 1
    assert _pinged(server) == [FRONT_DOOR, KITCHEN, GARDEN]

    front_door, kitchen, garden = result.data["results"]
    assert front_door == {
        "device_id": device_id(hass, FRONT_DOOR),
        "node_id": FRONT_DOOR,
        "name": "Front door lock",
        "pinged": True,
        "responded": False,
        "status": "dead",
    }
    assert kitchen["node_id"] == KITCHEN
    assert "Node did not respond" in kitchen["error"]
    assert kitchen["pinged"] is True
    assert kitchen["responded"] is None
    assert garden["responded"] is True


async def test_a_dropped_connection_fails_that_ping(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
    server: FakeServer,
) -> None:
    """The client cancels what it waits for; that is a failure, not a stop."""
    _ = network

    async def _answer(message: dict[str, Any]) -> Any:
        if message["nodeId"] == FRONT_DOOR:
            return asyncio.CancelledError()
        return {"responded": True}

    server.answers[PING] = _answer

    result = await call(
        _NAME,
        hass_admin_user,
        device_ids=[device_id(hass, FRONT_DOOR), device_id(hass, KITCHEN)],
    )

    front_door, kitchen = result.data["results"]
    assert front_door["error"] == "The connection to Z-Wave JS dropped"
    assert kitchen["responded"] is True


async def test_an_unknown_device_does_not_stop_the_rest(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
    server: FakeServer,
) -> None:
    """A device that is not there gets its row, and the others their ping."""
    _ = network
    server.answers[PING] = {"responded": True}

    result = await call(
        _NAME, hass_admin_user, device_ids=["nope", device_id(hass, GARDEN)]
    )

    nope, garden = result.data["results"]
    assert nope == {
        "device_id": "nope",
        "node_id": None,
        "name": None,
        "pinged": False,
        "responded": None,
        "status": None,
        "error": "There is no device with ID nope.",
    }
    assert garden["responded"] is True
    assert _pinged(server) == [GARDEN]


async def test_an_asleep_node_is_not_pinged(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
    server: FakeServer,
) -> None:
    """Z-Wave JS would hold the ping until it wakes up, so it is not sent."""
    set_node(network, GARDEN, status=ASLEEP)
    server.answers[PING] = {"responded": True}

    result = await call(
        _NAME,
        hass_admin_user,
        device_ids=[device_id(hass, GARDEN), device_id(hass, KITCHEN)],
    )

    garden, kitchen = result.data["results"]
    assert garden["node_id"] == GARDEN
    assert garden["pinged"] is False
    assert garden["status"] == "asleep"
    assert "wakes up" in garden["reason"]
    assert garden["responded"] is None
    assert kitchen["responded"] is True
    assert _pinged(server) == [KITCHEN]


async def test_a_cancelled_tool_stops(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
    server: FakeServer,
) -> None:
    """Stopping the tool itself stops it, rather than counting as a failure."""
    _ = network
    waiting = asyncio.Event()

    async def _answer(message: dict[str, Any]) -> Any:
        _ = message
        waiting.set()
        await asyncio.Event().wait()

    server.answers[PING] = _answer

    task = asyncio.create_task(
        call(
            _NAME,
            hass_admin_user,
            device_ids=[device_id(hass, FRONT_DOOR), device_id(hass, KITCHEN)],
        )
    )
    await waiting.wait()
    task.cancel()

    with pytest.raises(asyncio.CancelledError):
        await task
    assert _pinged(server) == [FRONT_DOOR]


async def test_answers_within_its_budget(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
    server: FakeServer,
) -> None:
    """A ping that takes too long is let go, and the rest is told to try again."""
    _ = network

    async def _answer(message: dict[str, Any]) -> Any:
        _ = message
        await asyncio.Event().wait()

    server.answers[PING] = _answer

    with patch(f"{_TOOL}.TOOL_BUDGET", 0.05):
        result = await call(
            _NAME,
            hass_admin_user,
            device_ids=[device_id(hass, FRONT_DOOR), device_id(hass, KITCHEN)],
        )

    assert not result.error
    assert _pinged(server) == [FRONT_DOOR]

    front_door, kitchen = result.data["results"]
    assert front_door["pinged"] is True
    assert front_door["responded"] is None
    assert "stopped waiting" in front_door["error"]
    assert kitchen["pinged"] is False
    assert "ran out" in kitchen["reason"]
    assert kitchen["status"] is not None
    assert result.data["next"].startswith(
        f"spook__zwave_ping again with device_ids {device_id(hass, KITCHEN)}:"
    )


async def test_each_node_is_pinged_once(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
    server: FakeServer,
) -> None:
    """The same device twice, or a device and its endpoint, is one ping."""
    server.answers[PING] = {"responded": True}
    endpoint = dr.async_get(hass).async_get_or_create(
        config_entry_id=network.entry_id,
        identifiers={(ZWAVE_JS, f"{HOME_ID}-{KITCHEN}-1")},
    )
    kitchen_id = device_id(hass, KITCHEN)

    result = await call(
        _NAME, hass_admin_user, device_ids=[kitchen_id, kitchen_id, endpoint.id]
    )

    assert _pinged(server) == [KITCHEN]
    kitchen, again = result.data["results"]
    assert kitchen["pinged"] is True
    assert again["device_id"] == endpoint.id
    assert again["node_id"] == KITCHEN
    assert again["pinged"] is False
    assert again["responded"] is None
    assert kitchen_id in again["reason"]


async def test_only_for_administrators(
    hass: HomeAssistant,
    call: CallTool,
    hass_read_only_user: MockUser,
    network: MockConfigEntry,
    server: FakeServer,
) -> None:
    """A user who is not an administrator pings nothing."""
    _ = network

    result = await call(
        _NAME, hass_read_only_user, device_ids=[device_id(hass, GARDEN)]
    )

    assert result.error
    assert result.data == {"error": "Spook's tools are for administrators only."}
    assert _pinged(server) == []


async def test_not_without_a_user(
    hass: HomeAssistant,
    call: CallTool,
    network: MockConfigEntry,
    server: FakeServer,
) -> None:
    """A request without a user, like a voice satellite's, pings nothing."""
    _ = network

    result = await call(_NAME, None, device_ids=[device_id(hass, GARDEN)])

    assert result.error
    assert "signed-in administrator" in result.data["error"]
    assert _pinged(server) == []
