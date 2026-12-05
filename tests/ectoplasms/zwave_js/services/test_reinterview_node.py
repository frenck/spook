"""Tests for the zwave_js.reinterview_node action."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from zwave_js_server.exceptions import NotConnected

from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
import pytest

from ..conftest import NODES, device_id
from .conftest import async_call

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockConfigEntry, MockUser

    from homeassistant.core import HomeAssistant

    from ..conftest import FakeServer

REFRESH_INFO = "node.refresh_info"
KITCHEN_LIGHT = 3


def _asked(server: FakeServer) -> list[int]:
    """Return the nodes asked for a re-interview, in order."""
    return [message["nodeId"] for message in server.commands(REFRESH_INFO)]


async def test_asks_each_device(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
    server: FakeServer,
) -> None:
    """Each device is asked, sorted by node, and the response tells which."""
    _ = network

    response = await async_call(
        hass,
        "reinterview_node",
        hass_admin_user,
        return_response=True,
        device_id=[device_id(hass, node_id) for node_id in reversed(NODES)],
    )

    assert _asked(server) == [2, 3, 4]
    assert response == {
        "started": [
            {"device_id": device_id(hass, node_id), "node_id": node_id, "name": name}
            for node_id, name in NODES.items()
        ],
        "failed": [],
    }


async def test_one_failing_does_not_stop_the_rest(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
    server: FakeServer,
) -> None:
    """A request that does not get out is raised, after the others went."""
    _ = network

    async def _answer(message: dict[str, Any]) -> Any:
        if message["nodeId"] == KITCHEN_LIGHT:
            return NotConnected("Connection lost")
        return {}

    server.answers[REFRESH_INFO] = _answer

    with pytest.raises(HomeAssistantError) as raised:
        await async_call(
            hass,
            "reinterview_node",
            hass_admin_user,
            device_id=[device_id(hass, node_id) for node_id in NODES],
        )

    assert raised.value.translation_key == "zwave_js_reinterview_node_failed"
    assert raised.value.translation_placeholders == {
        "failures": "Kitchen light (Connection lost)"
    }
    assert _asked(server) == [2, 3, 4]


async def test_a_target_without_z_wave_devices_is_refused(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
    server: FakeServer,
) -> None:
    """An entity of another integration has no node to interview."""
    _ = network
    hass.states.async_set("light.not_z_wave", "on")

    with pytest.raises(ServiceValidationError) as raised:
        await async_call(
            hass, "reinterview_node", hass_admin_user, entity_id="light.not_z_wave"
        )

    assert raised.value.translation_key == "zwave_js_no_nodes"
    assert _asked(server) == []
