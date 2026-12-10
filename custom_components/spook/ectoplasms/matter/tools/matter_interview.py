"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....llm_tools.base import AbstractSpookTool, ToolGroup, error
from ..nodes import (
    CONNECTION_DROPPED,
    MATTER_DOMAIN,
    TOOL_BUDGET,
    Budget,
    NodeNotFoundError,
    async_ask,
    async_describe_node,
    async_node_of_device,
    resolved_from,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext

# An interview reads every attribute of the node again, over the air. A
# plug is done in seconds; a big bridge, or a node behind a weak Thread
# link, takes longer, and the client waits without a limit of its own.
# Spook waits for the tool's budget, TOOL_BUDGET, and past it tells the
# server is still at it. The server is not told, and finishes by itself.


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Interview a Matter node again, like the Interview button on its device page."""

    domain = MATTER_DOMAIN
    name = "spook__matter_interview"
    group = ToolGroup.TROUBLESHOOTING
    icon = "spook:mesh-interview"
    title = "Interview Matter device"
    description = (
        "Have the Matter server interview the node of one Matter device "
        "again, the same as Interview device in its Matter settings: it reads "
        "everything the node has, so Home Assistant sees what changed, like "
        "after a firmware update. "
        "Use it when a Matter device misses features, shows the wrong "
        "entities, or behaves oddly after a firmware update or reset. For a "
        "device that does not answer, use spook__matter_ping instead. "
        "A device bridged by a Matter bridge "
        f"interviews the whole bridge. Spook waits up to {TOOL_BUDGET} seconds; a longer "
        "interview goes on without it. Use spook__matter_node to see the "
        "node first, and again afterwards."
    )
    # Reads the node again. Leaves the node, its fabrics and its entities
    # in place.
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=True, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "device_id",
                description="The device ID of the Matter device.",
            ): str,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Find the node, and interview it right away.

        Nothing is awaited between finding the node and asking: the server
        can drop it, or the connection, in the meantime.
        """
        try:
            adapter, node = async_node_of_device(hass, args["device_id"])
        except NodeNotFoundError as err:
            return error(str(err))

        described = async_describe_node(hass, adapter, node)
        result = {**described, **resolved_from(described, args["device_id"], node)}
        last_interview = node.node_data.last_interview.isoformat()
        available = node.available

        asked = await async_ask(
            adapter.matter_client,
            Budget(),
            TOOL_BUDGET,
            lambda: adapter.matter_client.interview_node(node.node_id),
        )

        if asked.timed_out:
            return ToolResult(
                data={
                    **result,
                    "finished": False,
                    "last_interview_before": last_interview,
                    "note": (
                        "The Matter server is still interviewing it. Spook "
                        f"stopped waiting after {TOOL_BUDGET} seconds; the "
                        "server goes on by itself."
                    ),
                    "next": (
                        "spook__matter_node in a few minutes: once its "
                        f"last_interview is later than {last_interview}, the "
                        "interview finished. If it stays the same, the "
                        "interview failed, or is still going: the Matter "
                        "server's log tells which."
                    ),
                }
            )
        if asked.dropped:
            return error(
                f"{CONNECTION_DROPPED} while it interviewed the node. Whether "
                "it finished, spook__matter_node tells once Home Assistant is "
                f"connected again: its last_interview is later than {last_interview}."
            )
        if asked.problem is not None:
            reason = asked.problem.rstrip(".")
            message = f"The Matter server could not interview it: {reason}."
            if not available:
                message += (
                    " It was unavailable when Spook asked: the interview has "
                    "to reach the node."
                )
            return error(message)

        return ToolResult(
            data={
                **result,
                "finished": True,
                "next": (
                    "spook__matter_node to see the node as the interview found it."
                ),
            }
        )
