"""Tests for the spook__zwave_network tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING

from pytest_homeassistant.common import MockConfigEntry

from homeassistant.config_entries import ConfigEntryState
from homeassistant.setup import async_setup_component

from custom_components.spook.llm_tools import base as llm_tools
from custom_components.spook.const import DOMAIN
import pytest

from ..conftest import NODES, device_id
from .conftest import ASLEEP, DEAD, QUIET_STATISTICS, set_node

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable

    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from .conftest import CallTool

_NAME = "spook__zwave_network"
STICK, FRONT_DOOR, KITCHEN, GARDEN = 1, 2, 3, 4
DROPPED_RX, TIMEOUTS = 4, 2


@pytest.fixture
def house(network: MockConfigEntry) -> MockConfigEntry:
    """Return a network with a node of each kind.

    The stick and the garden sensor are fine: one alive, one asleep. The
    front door lock is dead. The kitchen light has not finished its
    interview, and dropped commands on the way.
    """
    set_node(network, STICK, isControllerNode=True)
    set_node(network, FRONT_DOOR, status=DEAD)
    set_node(
        network,
        KITCHEN,
        ready=False,
        interviewStage="ProtocolInfo",
        statistics={**QUIET_STATISTICS, "commandsDroppedTX": 3},
    )
    set_node(network, GARDEN, status=ASLEEP)
    return network


async def test_only_the_nodes_with_a_problem(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    house: MockConfigEntry,
) -> None:
    """A dead node and an unfinished interview are problems, asleep is not."""
    _ = house
    result = await call(_NAME, hass_admin_user)

    assert not result.error
    data = result.data
    assert data["total"] == len(data["nodes"])
    assert data["nodes"] == [
        {
            "device_id": device_id(hass, FRONT_DOOR),
            "node_id": FRONT_DOOR,
            "name": "Front door lock",
            "status": "dead",
            "interview_complete": True,
            "commands_dropped_tx": 0,
            "commands_dropped_rx": 0,
            "timeout_response": 0,
            "problems": ["dead"],
        },
        {
            "device_id": device_id(hass, KITCHEN),
            "node_id": KITCHEN,
            "name": "Kitchen light",
            "status": "alive",
            "interview_complete": False,
            "interview_stage": "ProtocolInfo",
            "interview_in_progress": True,
            "commands_dropped_tx": 3,
            "commands_dropped_rx": 0,
            "timeout_response": 0,
            "problems": ["interview_incomplete"],
        },
    ]

    # Asleep and interviewed is how a battery device should be.
    assert GARDEN not in [node["node_id"] for node in data["nodes"]]

    assert "spook__zwave_ping" in data["next"]
    # Under way: nothing to start again.
    assert "zwave_js.reinterview_node" not in data["next"]


async def test_the_network_counts_every_node(
    call: CallTool,
    hass_admin_user: MockUser,
    house: MockConfigEntry,
) -> None:
    """The summary counts each status, the stick included, and the interviews."""
    controller = house.runtime_data.client.driver.controller
    controller.update(
        {
            **controller.data,
            "status": 0,
            "statistics": {
                "messagesTX": 10,
                "messagesRX": 20,
                "messagesDroppedTX": 1,
                "messagesDroppedRX": 2,
                "NAK": 3,
                "CAN": 4,
                "timeoutACK": 5,
                "timeoutResponse": 6,
                "timeoutCallback": 7,
            },
        }
    )

    result = await call(_NAME, hass_admin_user)

    (network,) = result.data["networks"]
    assert network == {
        "entry_id": house.entry_id,
        "title": "Z-Wave JS",
        "server_connection": "connected",
        "config_entry_state": "loaded",
        "server_version": "3.0.0",
        "driver_version": "15.0.0",
        "controller_status": "ready",
        "controller_statistics": {
            "messages_tx": 10,
            "messages_rx": 20,
            "messages_dropped_tx": 1,
            "messages_dropped_rx": 2,
            "nak": 3,
            "can": 4,
            "timeout_ack": 5,
            "timeout_response": 6,
            "timeout_callback": 7,
        },
        "node_count": 4,
        "alive_count": 2,
        "awake_count": 0,
        "asleep_count": 1,
        "dead_count": 1,
        "unknown_count": 0,
        "incomplete_interview_count": 1,
    }


async def test_all_nodes_page_by_page(
    call: CallTool,
    hass_admin_user: MockUser,
    house: MockConfigEntry,
) -> None:
    """Every node, sorted by node ID, with the next page named."""
    _ = house

    first = await call(_NAME, hass_admin_user, filter="all", limit=3)

    assert first.data["total"] == len(NODES) + 1
    assert [node["node_id"] for node in first.data["nodes"]] == [
        STICK,
        FRONT_DOOR,
        KITCHEN,
    ]
    assert "filter 'all' and an offset of 3" in first.data["next"]
    # A node without a problem says nothing about problems.
    assert "problems" not in first.data["nodes"][0]

    rest = await call(_NAME, hass_admin_user, filter="all", limit=3, offset=3)

    assert [node["node_id"] for node in rest.data["nodes"]] == [GARDEN]
    assert "offset" not in rest.data["next"]


async def test_an_interview_that_stopped_points_at_the_action(
    call: CallTool,
    hass_admin_user: MockUser,
    house: MockConfigEntry,
) -> None:
    """An interview that failed is not under way: it needs starting again."""
    set_node(house, KITCHEN, ready=False, interviewStage="Failed")

    result = await call(_NAME, hass_admin_user)

    kitchen = next(node for node in result.data["nodes"] if node["node_id"] == KITCHEN)
    assert kitchen["interview_in_progress"] is False
    assert "zwave_js.reinterview_node" in result.data["next"]


async def test_dropped_commands_and_timeouts_are_facts_not_problems(
    call: CallTool,
    hass_admin_user: MockUser,
    house: MockConfigEntry,
) -> None:
    """Counted since the server started, they do not pick a node, but are told."""
    set_node(
        house,
        GARDEN,
        status=ASLEEP,
        statistics={
            **QUIET_STATISTICS,
            "commandsDroppedRX": DROPPED_RX,
            "timeoutResponse": TIMEOUTS,
        },
    )

    problems = await call(_NAME, hass_admin_user)
    asleep = await call(_NAME, hass_admin_user, filter="asleep")

    assert GARDEN not in [node["node_id"] for node in problems.data["nodes"]]
    (garden,) = asleep.data["nodes"]
    assert garden["node_id"] == GARDEN
    assert garden["commands_dropped_rx"] == DROPPED_RX
    assert garden["timeout_response"] == TIMEOUTS
    assert "problems" not in garden


@pytest.mark.parametrize(
    ("wanted", "node_ids"),
    [
        ("dead", [FRONT_DOOR]),
        ("asleep", [GARDEN]),
        ("alive", [STICK, KITCHEN]),
        ("awake", []),
        ("unknown", []),
    ],
)
async def test_only_the_nodes_with_a_status(
    call: CallTool,
    hass_admin_user: MockUser,
    house: MockConfigEntry,
    wanted: str,
    node_ids: list[int],
) -> None:
    """A status as filter lists the nodes with that status, problem or not."""
    _ = house

    result = await call(_NAME, hass_admin_user, filter=wanted)

    assert not result.error
    assert [node["node_id"] for node in result.data["nodes"]] == node_ids
    assert result.data["total"] == len(node_ids)


async def test_a_disconnected_network_is_told(
    call: CallTool,
    hass_admin_user: MockUser,
    house: MockConfigEntry,
) -> None:
    """Spook could not look, and says so: no nodes is not no problems."""
    house.runtime_data.client.connected = False

    result = await call(_NAME, hass_admin_user)

    assert not result.error
    (network,) = result.data["networks"]
    assert network["server_connection"] == "disconnected"
    assert network["config_entry_state"] == "loaded"
    assert "could not look" in network["error"]
    assert "not connected" in network["error"]
    assert "node_count" not in network
    assert result.data["total"] == 0
    assert result.data["nodes"] == []
    # Not "nothing more to look at": Spook could not look at all.
    assert "could not read any Z-Wave network" in result.data["next"]


async def test_a_driver_that_is_not_ready_is_told_as_such(
    call: CallTool,
    hass_admin_user: MockUser,
    house: MockConfigEntry,
) -> None:
    """Connected, but without a driver, is not the same as disconnected."""
    house.runtime_data.client.driver = None

    result = await call(_NAME, hass_admin_user)

    (network,) = result.data["networks"]
    assert network["server_connection"] == "driver_not_ready"
    assert "driver is not ready" in network["error"]


async def test_a_network_retrying_its_setup_is_told(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    house: MockConfigEntry,
) -> None:
    """A network that is not loaded is listed, next to the one that is."""
    _ = house
    retrying = MockConfigEntry(
        domain="zwave_js",
        title="Shed",
        unique_id="999",
        state=ConfigEntryState.SETUP_RETRY,
    )
    retrying.add_to_hass(hass)

    result = await call(_NAME, hass_admin_user)

    house_network, shed = result.data["networks"]
    assert house_network["server_connection"] == "connected"
    assert shed == {
        "entry_id": retrying.entry_id,
        "title": "Shed",
        "server_connection": "not_loaded",
        "config_entry_state": "setup_retry",
        "error": (
            "Spook could not look at this network: The Z-Wave JS network is not loaded."
        ),
    }
    # The network that could be read still lists its nodes.
    assert result.data["total"] == len(result.data["nodes"])
    assert result.data["nodes"]
    assert "could not read any" not in result.data["next"]


async def test_no_networks_at_all(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Z-Wave JS loaded without a network has nothing to tell, and says so."""
    assert await async_setup_component(hass, "homeassistant", {})
    hass.config.components.update({DOMAIN, "zwave_js"})
    await llm_tools.async_setup_spook_tools(hass)

    result = await call(_NAME, hass_admin_user)

    assert not result.error
    assert result.data["networks"] == []
    assert "no Z-Wave network set up" in result.data["next"]


async def test_an_offset_past_the_end_says_so(
    call: CallTool,
    hass_admin_user: MockUser,
    house: MockConfigEntry,
) -> None:
    """An empty page past the end is not a network without problems."""
    _ = house

    result = await call(_NAME, hass_admin_user, offset=10)

    assert result.data["nodes"] == []
    assert (
        "offset 10 is past the end: there are 2 nodes with filter 'problems'"
        in result.data["next"]
    )


async def test_two_networks_say_which_node_is_where(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    house: MockConfigEntry,
    make_network: Callable[..., Awaitable[MockConfigEntry]],
) -> None:
    """With more than one network, each node row names its network."""
    upstairs = await make_network("Upstairs", home_id=1234)
    set_node(upstairs, FRONT_DOOR, status=DEAD)

    result = await call(_NAME, hass_admin_user)

    assert [network["title"] for network in result.data["networks"]] == [
        "Z-Wave JS",
        "Upstairs",
    ]
    dead = [node for node in result.data["nodes"] if node["status"] == "dead"]
    assert [(node["entry_id"], node["node_id"]) for node in dead] == [
        (house.entry_id, FRONT_DOOR),
        (upstairs.entry_id, FRONT_DOOR),
    ]
    assert dead[1]["device_id"] == device_id(hass, FRONT_DOOR, home_id=1234)


async def test_not_offered_without_z_wave(hass: HomeAssistant) -> None:
    """Without Z-Wave JS loaded, there is nothing for the tools to read."""
    assert await async_setup_component(hass, "homeassistant", {})
    hass.config.components.add(DOMAIN)
    await llm_tools.async_setup_spook_tools(hass)

    offered = {tool.name for tool in llm_tools.async_get_spook_tools(hass)}

    assert "spook__find_usages" in offered
    assert not {name for name in offered if name.startswith("spook__zwave_")}
