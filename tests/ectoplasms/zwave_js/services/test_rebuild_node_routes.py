"""Tests for the zwave_js.rebuild_node_routes action."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import asyncio
import logging
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from pytest_homeassistant.common import MockConfigEntry
from zwave_js_server.exceptions import FailedZWaveCommand

from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.helpers import area_registry as ar, device_registry as dr
import pytest

from ..conftest import NODES, device_id
from .conftest import async_call

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from ..conftest import FakeServer

REBUILD = "controller.rebuild_node_routes"


def _rebuilt(server: FakeServer) -> list[int]:
    """Return the nodes the controller was asked to rebuild, in order."""
    return [message["nodeId"] for message in server.commands(REBUILD)]


def _answer_per_node(answers: dict[int, Any]) -> Any:
    """Answer a rebuild by its node: a value, or an exception to raise."""

    async def _answer(message: dict[str, Any]) -> Any:
        return answers.get(message["nodeId"], {"success": True})

    return _answer


async def test_rebuilds_each_device_one_after_the_other(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
    server: FakeServer,
) -> None:
    """Sorted by node, each rebuild done before the next one starts.

    A rebuild is answered once it is done, so the next one only goes out
    after that answer. Named in any order, through a device and an entity.
    """
    _ = network
    journal: list[str] = []
    busy = 0

    async def _take_a_while(message: dict[str, Any]) -> dict[str, bool]:
        nonlocal busy
        busy += 1
        journal.append(f"start {message['nodeId']}")
        assert busy == 1, "two rebuilds at the same time"
        # Long enough for a second one to sneak in, when it could.
        for _ in range(5):
            await asyncio.sleep(0)
        journal.append(f"done {message['nodeId']}")
        busy -= 1
        return {"success": True}

    server.answers[REBUILD] = _take_a_while

    response = await async_call(
        hass,
        "rebuild_node_routes",
        hass_admin_user,
        return_response=True,
        device_id=[device_id(hass, 4), device_id(hass, 2)],
        entity_id="sensor.kitchen_light_node_status",
    )

    assert journal == [
        "start 2",
        "done 2",
        "start 3",
        "done 3",
        "start 4",
        "done 4",
    ]
    assert response == {
        "rebuilt": [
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
    """Z-Wave JS saying no, or failing, is told; the one after is still done."""
    _ = network
    server.answers[REBUILD] = _answer_per_node(
        {
            2: {"success": False},
            3: FailedZWaveCommand("1", 204, "Busy rebuilding the network"),
        }
    )

    response = await async_call(
        hass,
        "rebuild_node_routes",
        hass_admin_user,
        return_response=True,
        device_id=[device_id(hass, node_id) for node_id in NODES],
    )

    assert _rebuilt(server) == [2, 3, 4]
    assert response == {
        "rebuilt": [
            {"device_id": device_id(hass, 4), "node_id": 4, "name": "Garden sensor"}
        ],
        "failed": [
            {
                "device_id": device_id(hass, 2),
                "node_id": 2,
                "name": "Front door lock",
                "error": "Z-Wave JS could not rebuild its routes",
            },
            {
                "device_id": device_id(hass, 3),
                "node_id": 3,
                "name": "Kitchen light",
                "error": "zwave_error: Z-Wave error 204 - Busy rebuilding the network",
            },
        ],
    }


async def test_failures_raise_without_the_response(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
    server: FakeServer,
) -> None:
    """Nobody reads a response, so the failures are raised, after the rest.

    By the name the device has in Home Assistant, the one somebody gave it
    first.
    """
    _ = network
    dr.async_get(hass).async_update_device(device_id(hass, 2), name_by_user="Door")
    server.answers[REBUILD] = _answer_per_node({2: {"success": False}})

    with pytest.raises(HomeAssistantError) as raised:
        await async_call(
            hass,
            "rebuild_node_routes",
            hass_admin_user,
            device_id=[device_id(hass, node_id) for node_id in NODES],
        )

    assert raised.value.translation_key == "zwave_js_rebuild_node_routes_failed"
    assert raised.value.translation_placeholders == {
        "failures": "Door (Z-Wave JS could not rebuild its routes)"
    }
    assert "Door (Z-Wave JS could not rebuild its routes)" in str(raised.value)
    assert _rebuilt(server) == [2, 3, 4]


async def test_no_failures_without_the_response(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
    server: FakeServer,
) -> None:
    """Without a failure, nothing is raised and nothing is returned."""
    _ = network

    response = await async_call(
        hass, "rebuild_node_routes", hass_admin_user, device_id=device_id(hass, 3)
    )

    assert response is None
    assert _rebuilt(server) == [3]


async def test_a_bug_is_logged(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
    server: FakeServer,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """An error nobody expects goes to the log as a bug, and is still told."""
    _ = network
    server.answers[REBUILD] = _answer_per_node(
        {
            2: ValueError("Bad JSON"),
            3: FailedZWaveCommand("1", 204, "Busy"),
        }
    )

    with caplog.at_level(logging.ERROR):
        response = await async_call(
            hass,
            "rebuild_node_routes",
            hass_admin_user,
            return_response=True,
            device_id=[device_id(hass, 2), device_id(hass, 3)],
        )

    assert response is not None
    assert [row["error"] for row in response["failed"]] == [  # type: ignore[union-attr,index]
        "Bad JSON",
        "zwave_error: Z-Wave error 204 - Busy",
    ]
    assert "Z-Wave node 2 failed" in caplog.text
    assert "Z-Wave node 3 failed" not in caplog.text


async def test_an_area_brings_only_its_z_wave_devices(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
    server: FakeServer,
) -> None:
    """A device of another integration in the area is passed over."""
    _ = network
    kitchen = ar.async_get(hass).async_create("Kitchen")
    other = MockConfigEntry(domain="hue")
    other.add_to_hass(hass)
    device_registry = dr.async_get(hass)
    lamp = device_registry.async_get_or_create(
        config_entry_id=other.entry_id, identifiers={("hue", "lamp")}
    )
    for device in (lamp.id, device_id(hass, 3)):
        device_registry.async_update_device(device, area_id=kitchen.id)

    await async_call(hass, "rebuild_node_routes", hass_admin_user, area_id=kitchen.id)

    assert _rebuilt(server) == [3]


async def test_a_target_without_z_wave_devices_is_refused(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
    server: FakeServer,
) -> None:
    """A device of another integration has no node to rebuild."""
    _ = network
    other = MockConfigEntry(domain="hue")
    other.add_to_hass(hass)
    lamp = dr.async_get(hass).async_get_or_create(
        config_entry_id=other.entry_id, identifiers={("hue", "lamp")}
    )

    with pytest.raises(ServiceValidationError) as raised:
        await async_call(
            hass, "rebuild_node_routes", hass_admin_user, device_id=lamp.id
        )

    assert raised.value.translation_key == "zwave_js_no_nodes"
    assert "The target has no Z-Wave devices" in str(raised.value)
    assert _rebuilt(server) == []


async def test_an_area_with_a_device_its_network_forgot_is_refused(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
    server: FakeServer,
) -> None:
    """A node removed while Home Assistant was off leaves its device behind.

    Z-Wave JS passes over such a device named outright. Before Home Assistant
    2027.1 it refuses one in an area. From 2027.1 on, it passes over that one
    too (home-assistant/core#197883), and the area has no node left.
    """
    shed = ar.async_get(hass).async_create("Shed")
    dr.async_get(hass).async_get_or_create(
        config_entry_id=network.entry_id,
        identifiers={("zwave_js", "3245146787-99")},
        suggested_area="Shed",
    )

    with pytest.raises(ServiceValidationError) as raised:
        await async_call(hass, "rebuild_node_routes", hass_admin_user, area_id=shed.id)

    if raised.value.translation_key == "zwave_js_no_nodes":
        assert _rebuilt(server) == []
        return

    assert raised.value.translation_key == "zwave_js_node_not_found"
    assert "is not known to its network" in str(raised.value)
    assert _rebuilt(server) == []


@pytest.mark.usefixtures("network")
async def test_a_node_its_network_forgot_is_refused(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    server: FakeServer,
) -> None:
    """Test Z-Wave JS refusing a device it cannot find a node for.

    Whether a forgotten device in an area gets this far depends on the
    release, so Z-Wave JS is made to refuse one here.
    """
    with (
        patch(
            "homeassistant.components.zwave_js.helpers.async_get_nodes_from_targets",
            side_effect=ValueError("Device is not a Z-Wave node"),
        ),
        pytest.raises(ServiceValidationError) as raised,
    ):
        await async_call(
            hass, "rebuild_node_routes", hass_admin_user, device_id=device_id(hass, 2)
        )

    assert raised.value.translation_key == "zwave_js_node_not_found"
    assert "is not known to its network" in str(raised.value)
    assert _rebuilt(server) == []


async def test_without_a_connection_it_is_raised(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
    server: FakeServer,
) -> None:
    """Without its driver, Z-Wave JS cannot tell which node a device is.

    Not a mistake in the call: it works once Z-Wave JS is connected again.
    """
    device = device_id(hass, 2)
    network.runtime_data.client.driver = None

    with pytest.raises(HomeAssistantError) as raised:
        await async_call(hass, "rebuild_node_routes", hass_admin_user, device_id=device)

    assert not isinstance(raised.value, ServiceValidationError)
    assert raised.value.translation_key == "zwave_js_driver_not_ready"
    assert _rebuilt(server) == []


async def test_a_dropped_connection_is_a_failure_not_the_end(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
    server: FakeServer,
) -> None:
    """The client cancels what it waits for; the nodes after still get theirs.

    The connection takes the driver with it, and still every device is told
    by its own ID and name: those were looked up before the first turn.
    """
    client = network.runtime_data.client

    async def _drop(message: dict[str, Any]) -> Any:
        _ = message
        client.driver = None
        return asyncio.CancelledError()

    server.answers[REBUILD] = _drop

    response = await async_call(
        hass,
        "rebuild_node_routes",
        hass_admin_user,
        return_response=True,
        device_id=[device_id(hass, node_id) for node_id in NODES],
    )

    assert isinstance(response, dict)
    assert response["rebuilt"] == []
    assert [
        (failure["device_id"], failure["name"], failure["error"])
        for failure in response["failed"]
    ] == [
        (
            device_id(hass, 2),
            "Front door lock",
            "The connection to Z-Wave JS dropped",
        ),
        (
            device_id(hass, 3),
            "Kitchen light",
            "The Z-Wave JS driver is not ready",
        ),
        (
            device_id(hass, 4),
            "Garden sensor",
            "The Z-Wave JS driver is not ready",
        ),
    ]
    assert _rebuilt(server) == [2]


async def test_stopping_the_action_stops_it(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
    server: FakeServer,
) -> None:
    """The action itself cancelled is not a failed node: it stops there."""
    _ = network
    started = asyncio.Event()

    async def _never(message: dict[str, Any]) -> Any:
        _ = message
        started.set()
        await asyncio.Event().wait()

    server.answers[REBUILD] = _never

    call = hass.async_create_task(
        async_call(
            hass,
            "rebuild_node_routes",
            hass_admin_user,
            device_id=[device_id(hass, node_id) for node_id in NODES],
        )
    )
    await started.wait()
    call.cancel()

    # Bounded: a cancel taken for a failed node would wait on the next one.
    with pytest.raises(asyncio.CancelledError):
        async with asyncio.timeout(5):
            await call

    assert _rebuilt(server) == [2]
