"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.helpers.llm import ToolResult

from ....llm_tools.base import (
    DEFAULT_LIMIT,
    MAX_LIMIT,
    READ_ONLY,
    AbstractSpookTool,
    ToolGroup,
)
from ..nodes import (
    NOT_CONNECTED_REASONS,
    ZWAVE_JS_DOMAIN,
    async_connected_client,
    async_connection,
    async_describe_node,
    async_networks,
    node_status,
)

if TYPE_CHECKING:
    from zwave_js_server.client import Client
    from zwave_js_server.model.node import Node

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

_PROBLEMS: Final = "problems"
_ALL: Final = "all"

# Every status Z-Wave JS knows, counted even when none has it: a zero is
# an answer too.
_STATUSES: Final = ("alive", "awake", "asleep", "dead", "unknown")


def _connection(entry: ConfigEntry[Any]) -> JsonObjectType:
    """Return the network, and how Home Assistant stands with its server."""
    return {
        "entry_id": entry.entry_id,
        "title": entry.title,
        "server_connection": async_connection(entry),
        "config_entry_state": entry.state.value,
    }


def _problems(node: Node) -> list[str]:
    """Return what is wrong with a node, as the network tells it.

    Dead, or not interviewed. Not the dropped commands and timeouts: those
    count since the Z-Wave JS server started, so one a week ago weighs as
    much as a hundred today. They are in every row, as the facts they are.
    """
    problems = []
    if node.status.name.lower() == "dead":
        problems.append("dead")
    if not node.ready:
        problems.append("interview_incomplete")
    return problems


def _wanted(node: Node, problems: list[str], wanted: str) -> bool:
    """Return whether the filter asked for takes this node."""
    if wanted == _ALL:
        return True
    if wanted == _PROBLEMS:
        return bool(problems)
    return node.status.name.lower() == wanted


def _node_row(hass: HomeAssistant, node: Node, problems: list[str]) -> JsonObjectType:
    """Return one node, compact: who, how it is doing, and what it dropped."""
    statistics = node.statistics
    row: JsonObjectType = {
        **async_describe_node(hass, node),
        **node_status(node),
        "commands_dropped_tx": statistics.commands_dropped_tx,
        "commands_dropped_rx": statistics.commands_dropped_rx,
        "timeout_response": statistics.timeout_response,
    }
    if problems:
        row["problems"] = problems
    return row


def _network(
    entry: ConfigEntry[Any], client: Client
) -> tuple[JsonObjectType, list[tuple[Node, list[str]]]]:
    """Return what a connected network tells about itself, and its nodes."""
    # There: async_connected_client only hands out a client with a driver.
    driver = client.driver
    if TYPE_CHECKING:
        assert driver is not None
    version = client.version

    controller = driver.controller
    statistics = controller.statistics
    # The stick counts as a node too, as on Home Assistant's Z-Wave page.
    nodes = sorted(controller.nodes.values(), key=lambda node: node.node_id)
    statuses = [node.status.name.lower() for node in nodes]

    summary: JsonObjectType = {
        **_connection(entry),
        "server_version": version.server_version if version else None,
        "driver_version": version.driver_version if version else None,
        "controller_status": controller.status.name.lower(),
        "controller_statistics": {
            "messages_tx": statistics.messages_tx,
            "messages_rx": statistics.messages_rx,
            "messages_dropped_tx": statistics.messages_dropped_tx,
            "messages_dropped_rx": statistics.messages_dropped_rx,
            "nak": statistics.nak,
            "can": statistics.can,
            "timeout_ack": statistics.timeout_ack,
            "timeout_response": statistics.timeout_response,
            "timeout_callback": statistics.timeout_callback,
        },
        "node_count": len(nodes),
        **{f"{status}_count": statuses.count(status) for status in _STATUSES},
        "incomplete_interview_count": sum(not node.ready for node in nodes),
    }
    return summary, [(node, _problems(node)) for node in nodes]


def _next(
    rows: list[JsonObjectType], offset: int, total: int, wanted: str, *, read: int
) -> str:
    """Return what to call now, for the rest of the list or what it found.

    Nothing found is only nothing when Spook could look.
    """
    if not read:
        return (
            "Spook could not read any Z-Wave network: the error on each says "
            "why. Ask again once Home Assistant is connected to its Z-Wave JS "
            "server."
        )
    if offset and offset >= total:
        return (
            f"The offset {offset} is past the end: there are {total} nodes "
            f"with filter '{wanted}'. Ask again with a lower offset."
        )

    steps = []
    after = offset + len(rows)
    if total > after:
        steps.append(
            f"spook__zwave_network with filter '{wanted}' and an offset of "
            f"{after} for the rest of the {total} nodes"
        )
    if rows:
        steps.append(
            "spook__zwave_node with a device_id for the signal, routes and "
            "battery of one node"
        )
    problems = {problem for row in rows for problem in row.get("problems", ())}
    if "dead" in problems:
        steps.append("spook__zwave_ping to see whether a dead node answers now")
    if any(
        "interview_incomplete" in row.get("problems", ())
        and not row.get("interview_in_progress")
        for row in rows
    ):
        steps.append(
            "the action zwave_js.reinterview_node for a node whose interview "
            "is not complete and not under way, once the person agrees"
        )
    if not steps:
        return "Nothing more to look at."
    return "; ".join(steps) + "."


def _read_networks(
    hass: HomeAssistant, wanted: str
) -> tuple[list[JsonObjectType], list[tuple[ConfigEntry[Any], Node, list[str]]], int]:
    """Return each network, the nodes the filter takes, and how many were read."""
    networks: list[JsonObjectType] = []
    found: list[tuple[ConfigEntry[Any], Node, list[str]]] = []
    read = 0

    for entry in async_networks(hass):
        if (client := async_connected_client(entry)) is None:
            # Told, not left out: a network nobody could look at is not a
            # network without problems.
            reason = NOT_CONNECTED_REASONS[async_connection(entry)]
            networks.append(
                {
                    **_connection(entry),
                    "error": f"Spook could not look at this network: {reason}.",
                }
            )
            continue

        read += 1
        summary, nodes = _network(entry, client)
        networks.append(summary)
        found.extend(
            (entry, node, problems)
            for node, problems in nodes
            if _wanted(node, problems, wanted)
        )

    return networks, found, read


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Tell how the Z-Wave networks are doing, and which nodes are not."""

    domain = ZWAVE_JS_DOMAIN
    name = "spook__zwave_network"
    group = ToolGroup.TROUBLESHOOTING
    icon = "mdi:z-wave"
    title = "Z-Wave network"
    description = (
        "How each Z-Wave network is doing: whether Home Assistant reaches "
        "its Z-Wave JS server, the server and driver versions, the "
        "controller status and statistics, and how many nodes are alive, "
        "awake, asleep, dead or unknown, or have an incomplete interview. "
        "Use it when someone asks whether their Z-Wave network or mesh is "
        "ok, why Z-Wave devices are dead, unavailable, offline or slow, or "
        "about the controller. "
        "Then the nodes, with their device_id, status, interview and the "
        "commands they dropped or timed out on, counted since the Z-Wave JS "
        "server started. By default only the nodes with a problem: dead, or "
        "interview incomplete. Or only the nodes with one status, like asleep. "
        "Call it first when a Z-Wave device is unavailable or slow. Use "
        "spook__zwave_node for one node in depth."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "filter",
                description=(
                    "'problems' for the nodes that are dead or not fully "
                    "interviewed, 'all' for every node, or a status for the "
                    "nodes with it: 'dead', 'asleep', 'awake', 'alive' or "
                    "'unknown' (default: problems)."
                ),
                default=_PROBLEMS,
            ): probatio.In([_PROBLEMS, _ALL, *_STATUSES]),
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of nodes "
                    f"(default: {DEFAULT_LIMIT}, max: {MAX_LIMIT})."
                ),
                default=DEFAULT_LIMIT,
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=1, max=MAX_LIMIT)),
            probatio.Optional(
                "offset",
                description="How many nodes to skip, for the next page (default: 0).",
                default=0,
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=0)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Read each network, and list the nodes asked for."""
        wanted: str = args["filter"]
        networks, found, read = _read_networks(hass, wanted)

        if not networks:
            return ToolResult(
                data={
                    "networks": [],
                    "next": (
                        "Nothing to look at: there is no Z-Wave network set "
                        "up in this house, or every one is disabled."
                    ),
                }
            )

        offset: int = args["offset"]
        page = found[offset : offset + args["limit"]]
        rows = [_node_row(hass, node, problems) for _, node, problems in page]

        # Which network a node is on only matters when there are more.
        if len(networks) > 1:
            for row, (entry, _, _) in zip(rows, page, strict=True):
                row["entry_id"] = entry.entry_id

        return ToolResult(
            data={
                "networks": networks,
                "total": len(found),
                "nodes": rows,
                "next": _next(rows, offset, len(found), wanted, read=read),
            }
        )
