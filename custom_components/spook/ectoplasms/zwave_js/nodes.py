"""Spook - Your homie. The Z-Wave nodes an action is aimed at, one at a time."""

from __future__ import annotations

from typing import TYPE_CHECKING, Final

import voluptuous as vol

from homeassistant.const import ATTR_AREA_ID, ATTR_DEVICE_ID, ATTR_ENTITY_ID
from homeassistant.core import callback
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.helpers import config_validation as cv, device_registry as dr

from ...const import DOMAIN, LOGGER

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable

    from zwave_js_server.model.node import Node

    from homeassistant.core import HomeAssistant, ServiceCall
    from homeassistant.util.json import JsonObjectType

# By value: importing the Z-Wave JS integration needs its library, which is
# only there once it is set up. Every action module is imported when Spook
# sets up, whether Z-Wave JS is there or not. Its own code is imported in
# the functions below, which only run once it is.
ZWAVE_JS_DOMAIN: Final = "zwave_js"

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

    try:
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


@callback
def _async_describe(hass: HomeAssistant, node: Node) -> JsonObjectType:
    """Return the device of a node, as the response tells it."""
    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components.zwave_js.helpers import (  # noqa: PLC0415
        async_get_config_entry_from_node,
        get_device_id,
    )

    device = None
    # The connection can drop while the nodes before this one had their
    # turn, and take the driver and the loaded entry with it.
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

    succeeded: list[JsonObjectType] = []
    failed: list[JsonObjectType] = []

    for node in nodes:
        described = _async_describe(hass, node)

        try:
            await action(node)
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


def failures(failed: list[JsonObjectType]) -> str:
    """Return the failed devices with why, for an error message."""
    return ", ".join(f"{failure['name']} ({failure['error']})" for failure in failed)
