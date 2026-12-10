"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.helpers.llm import ToolResult
from homeassistant.util import dt as dt_util

from ....llm_tools.base import READ_ONLY, AbstractSpookTool, ToolGroup, error
from ..nodes import (
    MATTER_DOMAIN,
    Budget,
    NodeNotFoundError,
    async_ask,
    async_describe_node,
    async_links,
    async_node_of_device,
    async_topology,
    bridged_device_count,
    resolved_from,
    topology_nodes,
)

if TYPE_CHECKING:
    from matter_server.client import MatterClient
    from matter_server.client.models.node import MatterNode

    from homeassistant.components.matter.adapter import MatterAdapter
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

# The diagnostics read the fabrics from the node itself, over the air. A
# node that does not answer would hold the tool for as long as the Matter
# stack keeps trying. The three reads share the tool's budget on top.
_DIAGNOSTICS_TIMEOUT: Final = 30

# What the server keeps about a node that sleeps, from its own state: no
# radio traffic, so it answers right away, or something is wrong.
_ICD_TIMEOUT: Final = 10

# What the node tells about itself in its Basic Information cluster, as
# Spook names it.
_BASIC_INFORMATION: Final = {
    "vendorName": "vendor_name",
    "vendorID": "vendor_id",
    "productName": "product_name",
    "productID": "product_id",
    "softwareVersionString": "software_version",
    "hardwareVersionString": "hardware_version",
}


def _details(node: MatterNode) -> JsonObjectType:
    """Return what a node is, as it tells it, and when Matter last talked it through."""
    found: JsonObjectType = {}
    if (info := node.device_info) is not None:
        for attribute, key in _BASIC_INFORMATION.items():
            if (value := getattr(info, attribute, None)) not in (None, ""):
                found[key] = value

    if node.is_bridge_device:
        found["bridged_device_count"] = bridged_device_count(node)

    node_data = node.node_data
    found["date_commissioned"] = node_data.date_commissioned.isoformat()
    found["last_interview"] = node_data.last_interview.isoformat()
    return found


async def _async_diagnostics(
    client: MatterClient, node_id: int, budget: Budget
) -> JsonObjectType:
    """Return the network and fabrics of a node, as the Matter server gathers them."""
    asked = await async_ask(
        client, budget, _DIAGNOSTICS_TIMEOUT, lambda: client.node_diagnostics(node_id)
    )
    if (found := asked.value) is None:
        return {"diagnostics_error": asked.problem}

    diagnostics: JsonObjectType = {
        "network_type": found.network_type.value,
        "node_type": found.node_type.value,
    }
    if found.network_name:
        diagnostics["network_name"] = found.network_name
    diagnostics["ip_addresses"] = list(found.ip_addresses)
    if found.mac_address:
        diagnostics["mac_address"] = found.mac_address

    fabrics: list[JsonObjectType] = []
    for fabric in found.active_fabrics:
        row: JsonObjectType = {
            "fabric_index": fabric.fabric_index,
            "fabric_id": fabric.fabric_id,
            "vendor_id": fabric.vendor_id,
        }
        if fabric.vendor_name:
            row["vendor_name"] = fabric.vendor_name
        if fabric.fabric_label:
            row["label"] = fabric.fabric_label
        # The node tells the index of the fabric it is asked on, which is
        # Home Assistant's own: the server reads it on its own connection.
        row["home_assistant"] = fabric.fabric_index == found.active_fabric_index
        fabrics.append(row)
    diagnostics["fabrics"] = fabrics

    return {"diagnostics": diagnostics}


async def _async_icd(
    client: MatterClient, node_id: int, budget: Budget
) -> JsonObjectType:
    """Return what the Matter server keeps of a node that sleeps, an ICD.

    An Intermittently Connected Device: one that is only reachable for a
    moment after it checks in. Only newer servers keep this; the client
    refuses to ask an older one.
    """
    asked = await async_ask(
        client, budget, _ICD_TIMEOUT, lambda: client.get_icd_state(node_id)
    )
    if (state := asked.value) is None:
        return {"icd_unavailable": asked.problem}

    if not state.supported:
        return {"icd": {"supported": False}}

    icd: JsonObjectType = {
        "supported": True,
        "lit_supported": state.lit_supported,
        "registered": state.registered,
    }
    for key in ("operating_mode", "awake", "available"):
        if (value := getattr(state, key)) is not None:
            icd[key] = value
    # Epoch milliseconds, as the OHF Matter Server (matterjs-server) sends
    # it: its own client model says so. The Python client only types it as
    # an int.
    if (checkin := state.next_expected_checkin) is not None:
        icd["next_expected_checkin"] = dt_util.utc_from_timestamp(
            checkin / 1000
        ).isoformat()
    return {"icd": icd}


async def _async_topology(
    hass: HomeAssistant, adapter: MatterAdapter, node_id: int, budget: Budget
) -> JsonObjectType:
    """Return where the node sits in the network, as the server's topology has it."""
    topology, problem = await async_topology(adapter.matter_client, budget)
    if topology is None:
        return {"topology_unavailable": problem}

    place = topology_nodes(topology).get(node_id)
    if place is None:
        return {
            "topology_unavailable": (
                "The Matter server's topology does not have this node in it."
            )
        }

    found: JsonObjectType = {"network_type": place.network_type}
    if place.role is not None:
        found["role"] = place.role
    found["links"] = async_links(hass, adapter, topology, node_id)
    return {"topology": found}


def _next(row: JsonObjectType) -> str:
    """Return what to call now, for what this node needs."""
    # An interview has to reach the node: on one the server lost, it fails.
    if not row["available"]:
        return (
            "spook__matter_ping to see whether the Matter server reaches it "
            "on its IP addresses. Have the person check its power, and for a "
            "Thread device whether a Thread border router is on. "
            "spook__matter_interview once it is available again, not before: "
            "the interview has to reach it."
        )
    return (
        "spook__matter_ping when it responds slowly or drops out; "
        "spook__matter_interview when its entities or values look wrong, or "
        "after a firmware update."
    )


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Tell how one Matter node is doing, and where it sits in the network."""

    domain = MATTER_DOMAIN
    name = "spook__matter_node"
    group = ToolGroup.TROUBLESHOOTING
    icon = "spook:mesh-device"
    title = "Matter node"
    description = (
        "One Matter node in depth: whether it is available, its vendor, "
        "product and software version, when it was commissioned and last "
        "interviewed, and from the Matter server: its network type, node "
        "type, network name, IP and MAC address, the fabrics it is on with "
        "their vendor and which one is Home Assistant's, whether it sleeps "
        "(ICD), and its links in the network topology with their strength, "
        "LQI and RSSI each way. "
        "Use it when one Matter device is offline, slow or unreliable, to "
        "see its signal, firmware, fabrics, or the nodes it links to. "
        "The links are the topology, not the one router it uses now. "
        "A device bridged by a Matter bridge resolves "
        "to the bridge. Use spook__matter_network to find the nodes that are "
        "unavailable."
    )
    annotations = READ_ONLY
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
        """Read the node, from Home Assistant and from the Matter server."""
        try:
            adapter, node = async_node_of_device(hass, args["device_id"])
        except NodeNotFoundError as err:
            return error(str(err))

        # Told before the first wait: the server can drop the node, or the
        # connection, while it gathers the rest.
        described = async_describe_node(hass, adapter, node)
        row: JsonObjectType = {
            **described,
            **resolved_from(described, args["device_id"], node),
            "available": node.available,
            "is_bridge": node.is_bridge_device,
            **_details(node),
        }

        # One budget for the three: the answer has to be back in time.
        budget = Budget()
        client = adapter.matter_client
        row.update(await _async_diagnostics(client, node.node_id, budget))
        row.update(await _async_icd(client, node.node_id, budget))
        row.update(await _async_topology(hass, adapter, node.node_id, budget))
        row["next"] = _next(row)

        return ToolResult(data=row)
