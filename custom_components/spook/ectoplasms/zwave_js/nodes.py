"""Spook - Your homie. The Z-Wave nodes an action or tool is aimed at.

The one place Spook's Z-Wave JS actions and tools reach into the Z-Wave JS
integration itself: its helpers, and the client it keeps on its config
entry. Neither has a public way in. Kept here, so a change in Z-Wave JS
breaks one module, not each action and tool.

Spook's happiness reads the client too, for its check of dead nodes, in
`happiness/sources/mesh.py`. That check reads the internals of ZHA next to
it, and says where it found each, so it keeps its own.
"""

from __future__ import annotations

import asyncio
import inspect
from typing import TYPE_CHECKING, Any, Final

import voluptuous as vol

from homeassistant.config_entries import ConfigEntryState
from homeassistant.const import ATTR_AREA_ID, ATTR_DEVICE_ID, ATTR_ENTITY_ID
from homeassistant.core import callback
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.helpers import config_validation as cv, device_registry as dr

from ...const import DOMAIN, LOGGER

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable

    from zwave_js_server.client import Client
    from zwave_js_server.model.node import Node

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant, ServiceCall
    from homeassistant.util.json import JsonObjectType

# By value: importing the Z-Wave JS integration needs its library, which is
# only there once it is set up. Every action module is imported when Spook
# sets up, whether Z-Wave JS is there or not. Its own code is imported in
# the functions below, which only run once it is.
ZWAVE_JS_DOMAIN: Final = "zwave_js"

CONNECTION_DROPPED: Final = "The connection to Z-Wave JS dropped"

# How Home Assistant stands with the Z-Wave JS server of a network.
CONNECTED: Final = "connected"
DISCONNECTED: Final = "disconnected"
DRIVER_NOT_READY: Final = "driver_not_ready"
NOT_LOADED: Final = "not_loaded"

# Why there is nothing to read on a network, by how it stands.
NOT_CONNECTED_REASONS: Final = {
    DISCONNECTED: "Home Assistant is not connected to the Z-Wave JS server",
    DRIVER_NOT_READY: "The Z-Wave JS driver is not ready",
    NOT_LOADED: "The Z-Wave JS network is not loaded",
}

# What Z-Wave JS's own actions aimed at nodes take: no floors or labels.
TARGET_SCHEMA: Final = {
    vol.Optional(ATTR_AREA_ID): vol.All(cv.ensure_list, [cv.string]),
    vol.Optional(ATTR_DEVICE_ID): vol.All(cv.ensure_list, [cv.string]),
    vol.Optional(ATTR_ENTITY_ID): cv.entity_ids,
}


@callback
def async_target_nodes(hass: HomeAssistant, call: ServiceCall) -> list[Node]:
    """Return the Z-Wave nodes the call is aimed at, sorted by node ID.

    Worked out by Z-Wave JS itself, the way its own actions do it. An entity
    or a device of another integration is passed over, with a warning in
    the log, so an area of mixed devices works. A target without a single
    node is refused.
    """
    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components.zwave_js.helpers import (  # noqa: PLC0415
        DriverNotReadyError,
        async_get_nodes_from_targets,
    )

    # From Home Assistant 2027.1, Z-Wave JS takes each kind of target as a
    # keyword of its own, no longer the data of the call as a whole.
    takes_keywords = (
        "entity_ids" in inspect.signature(async_get_nodes_from_targets).parameters
    )

    try:
        if takes_keywords:
            # pylint: disable-next=no-value-for-parameter
            nodes = async_get_nodes_from_targets(
                hass,
                entity_ids=call.data.get(ATTR_ENTITY_ID, []),
                device_ids=call.data.get(ATTR_DEVICE_ID, []),
                area_ids=call.data.get(ATTR_AREA_ID, []),
                logger=LOGGER,
                raise_on_driver_not_ready=True,
            )
        else:
            nodes = async_get_nodes_from_targets(
                hass, call.data, logger=LOGGER, raise_on_driver_not_ready=True
            )
    except DriverNotReadyError as err:
        raise HomeAssistantError(
            translation_domain=DOMAIN,
            translation_key="zwave_js_driver_not_ready",
        ) from err
    # An area with a Z-Wave device in it the network no longer knows, which
    # Z-Wave JS does not pass over the way it does a device named outright.
    except ValueError as err:
        raise ServiceValidationError(
            translation_domain=DOMAIN,
            translation_key="zwave_js_node_not_found",
            translation_placeholders={"error": str(err)},
        ) from err

    if not nodes:
        raise ServiceValidationError(
            translation_domain=DOMAIN,
            translation_key="zwave_js_no_nodes",
        )

    return sorted(nodes, key=lambda node: node.node_id)


class NodeNotFoundError(Exception):
    """The node of a device cannot be had. The message says why."""


@callback
def async_networks(hass: HomeAssistant) -> list[ConfigEntry[Any]]:
    """Return the Z-Wave networks of the house, as their config entries.

    Loaded or not: one that failed to set up is a network nobody can look
    at, which is worth telling. Disabled and ignored ones are not networks.
    """
    return hass.config_entries.async_entries(
        ZWAVE_JS_DOMAIN, include_ignore=False, include_disabled=False
    )


@callback
def async_connection(entry: ConfigEntry[Any]) -> str:
    """Return how Home Assistant stands with the server of a network.

    Not loaded, like a network retrying its setup, has no client to ask.
    A client can be connected while its driver is not ready yet.
    """
    if entry.state is not ConfigEntryState.LOADED:
        return NOT_LOADED

    # Private: Z-Wave JS keeps its client on its config entry, and offers
    # no other way to it.
    client = entry.runtime_data.client
    if not client.connected:
        return DISCONNECTED
    if client.driver is None:
        return DRIVER_NOT_READY

    return CONNECTED


@callback
def async_connected_client(entry: ConfigEntry[Any]) -> Client | None:
    """Return the client of a network, while it talks to its server.

    None for a network that is not loaded, lost its server, or whose driver
    is not ready: there is nothing on it to read then.
    """
    if async_connection(entry) != CONNECTED:
        return None
    return entry.runtime_data.client


@callback
def async_node_of_device(
    hass: HomeAssistant, device_id: str
) -> tuple[ConfigEntry[Any], Node]:
    """Return the network and the node of a Z-Wave device.

    Raises NodeNotFoundError, saying why, for a device that is not there,
    not of Z-Wave, on a network that cannot be looked at, or whose node the
    network does not know anymore.
    """
    # Private: the helper Z-Wave JS's own actions and websocket commands
    # find a node with. Reading the node ID from the device identifiers
    # here would copy how Z-Wave JS writes them.
    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components.zwave_js.helpers import (  # noqa: PLC0415
        async_get_node_from_device_id,
    )

    device, entry = dr.async_get_device_and_config_entry_for_domain(
        hass, device_id, domain=ZWAVE_JS_DOMAIN
    )
    if device is None:
        msg = f"There is no device with ID {device_id}."
        raise NodeNotFoundError(msg)
    if entry is None:
        msg = f"Device {device_id} is not a Z-Wave device."
        raise NodeNotFoundError(msg)

    if (connection := async_connection(entry)) != CONNECTED:
        msg = (
            f"Spook could not look at the Z-Wave network {entry.title}: "
            f"{NOT_CONNECTED_REASONS[connection]}."
        )
        raise NodeNotFoundError(msg)

    try:
        node = async_get_node_from_device_id(hass, device_id)
    except ValueError as err:
        msg = (
            f"The Z-Wave network {entry.title} does not know the node of "
            f"device {device_id}: {err}"
        )
        raise NodeNotFoundError(msg) from err

    return entry, node


@callback
def async_describe_node(hass: HomeAssistant, node: Node) -> JsonObjectType:
    """Return the device of a node: its ID, node ID and name, as a response tells it."""
    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components.zwave_js.helpers import (  # noqa: PLC0415
        async_get_config_entry_from_node,
        get_device_id,
    )

    device = None
    if (driver := node.client.driver) is not None:
        try:
            entry = async_get_config_entry_from_node(hass, node)
        except StopIteration:
            pass
        else:
            device = dr.async_get(hass).async_get_device_by_identifier(
                get_device_id(driver, node), entry.entry_id
            )

    name = (device.name_by_user or device.name) if device else None

    return {
        "device_id": device.id if device else None,
        "node_id": node.node_id,
        "name": name or f"Node {node.node_id}",
    }


async def async_one_node_at_a_time(
    hass: HomeAssistant,
    call: ServiceCall,
    action: Callable[[Node], Awaitable[None]],
) -> tuple[list[JsonObjectType], list[JsonObjectType]]:
    """Do the action on each node of the target, one after the other.

    Never side by side: a Z-Wave network is one radio, and every node on it
    waits for the one before. One that fails does not stop the rest.

    Returns the devices it worked for, and the ones it failed for, with why.
    """
    # pylint: disable-next=import-outside-toplevel
    from zwave_js_server.exceptions import BaseZwaveJSServerError  # noqa: PLC0415

    nodes = async_target_nodes(hass, call)

    # All told before the first turn: a connection that drops on the way
    # takes the driver with it, and with that the way back to the device.
    descriptions = [async_describe_node(hass, node) for node in nodes]

    succeeded: list[JsonObjectType] = []
    failed: list[JsonObjectType] = []

    for node, described in zip(nodes, descriptions, strict=True):
        try:
            await action(node)
        # The client cancels what it waits for when its connection drops.
        # That is this node failing, unless the action itself is stopped.
        except asyncio.CancelledError:
            if caller_cancelled():
                raise
            failed.append({**described, "error": CONNECTION_DROPPED})
            continue
        # The network can fail in any way, and one node failing is no reason
        # to leave the rest alone.
        # pylint: disable-next=broad-exception-caught
        except Exception as err:  # noqa: BLE001
            # Z-Wave JS refusing or losing its connection is told. Anything
            # else is a bug, for the log.
            if not isinstance(err, (BaseZwaveJSServerError, HomeAssistantError)):
                LOGGER.exception("Z-Wave node %s failed", node.node_id)
            failed.append({**described, "error": str(err) or type(err).__name__})
            continue

        succeeded.append(described)

    return succeeded, failed


def caller_cancelled() -> bool:
    """Return whether the action itself is being stopped.

    Not just a command of it, cancelled by the Z-Wave JS client because its
    connection dropped.
    """
    task = asyncio.current_task()
    return task is not None and task.cancelling() > 0


def failures(failed: list[JsonObjectType]) -> str:
    """Return the failed devices with why, for an error message."""
    return ", ".join(f"{failure['name']} ({failure['error']})" for failure in failed)


def node_status(node: Node) -> JsonObjectType:
    """Return how a node is doing: its status, its interview, when last heard.

    The interview stage only for an interview that is not complete: on a
    complete one it says just that, again.
    """
    status: JsonObjectType = {
        "status": node.status.name.lower(),
        "interview_complete": bool(node.ready),
    }
    if not node.ready:
        status["interview_stage"] = node.interview_stage
        status["interview_in_progress"] = node.in_interview

    if (last_seen := node.last_seen) is not None:
        status["last_seen"] = last_seen.isoformat()

    return status
