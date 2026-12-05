"""Tests for the zwave_js.rebuild_routes action."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry
from zwave_js_server.exceptions import FailedZWaveCommand

from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
import pytest

from ..conftest import ZWAVE_JS, FakeServer
from .conftest import async_call

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable

    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

BEGIN = "controller.begin_rebuilding_routes"


@pytest.fixture
async def second_network(
    network: MockConfigEntry,
    make_network: Callable[..., Awaitable[MockConfigEntry]],
) -> tuple[MockConfigEntry, FakeServer]:
    """Add a second Z-Wave network, with a server of its own."""
    _ = network
    server = FakeServer()
    entry = await make_network("Upstairs", home_id=1234, network_server=server)
    return entry, server


async def test_starts_the_network_asked_for(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
    server: FakeServer,
    second_network: tuple[MockConfigEntry, FakeServer],
) -> None:
    """Only that one, the other network is left alone."""
    _ = network
    upstairs, upstairs_server = second_network

    await async_call(
        hass, "rebuild_routes", hass_admin_user, config_entry_id=upstairs.entry_id
    )

    assert len(upstairs_server.commands(BEGIN)) == 1
    assert server.commands(BEGIN) == []


async def test_starts_every_loaded_network_without_one(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    server: FakeServer,
    second_network: tuple[MockConfigEntry, FakeServer],
) -> None:
    """Every Z-Wave network that is loaded gets its rebuild."""
    _upstairs, upstairs_server = second_network

    await async_call(hass, "rebuild_routes", hass_admin_user)

    assert len(server.commands(BEGIN)) == 1
    assert len(upstairs_server.commands(BEGIN)) == 1


async def test_a_rebuild_under_way_is_fine(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
    server: FakeServer,
) -> None:
    """Already rebuilding is what was asked for: not started again, no error."""
    network.runtime_data.client.driver.controller.data["isRebuildingRoutes"] = True

    await async_call(hass, "rebuild_routes", hass_admin_user)

    assert server.commands(BEGIN) == []


async def test_z_wave_js_saying_no_is_fine(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
    server: FakeServer,
) -> None:
    """Z-Wave JS only says no to a start when a rebuild is already under way."""
    _ = network
    server.answers[BEGIN] = {"success": False}

    await async_call(hass, "rebuild_routes", hass_admin_user)

    assert len(server.commands(BEGIN)) == 1


async def test_one_network_failing_does_not_stop_the_other(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    server: FakeServer,
    second_network: tuple[MockConfigEntry, FakeServer],
) -> None:
    """The other network still starts, and the failure is raised after."""
    _upstairs, upstairs_server = second_network
    server.answers[BEGIN] = FailedZWaveCommand("1", 100, "Controller not ready")

    with pytest.raises(HomeAssistantError) as raised:
        await async_call(hass, "rebuild_routes", hass_admin_user)

    assert raised.value.translation_key == "zwave_js_rebuild_routes_failed"
    assert raised.value.translation_placeholders == {
        "failures": "Z-Wave JS (zwave_error: Z-Wave error 100 - Controller not ready)"
    }
    assert len(upstairs_server.commands(BEGIN)) == 1


async def test_a_dropped_connection_is_a_failure(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    server: FakeServer,
    second_network: tuple[MockConfigEntry, FakeServer],
) -> None:
    """The client cancels what it waits for; the other network still starts."""
    _upstairs, upstairs_server = second_network
    server.answers[BEGIN] = asyncio.CancelledError()

    with pytest.raises(HomeAssistantError) as raised:
        await async_call(hass, "rebuild_routes", hass_admin_user)

    assert raised.value.translation_placeholders == {
        "failures": "Z-Wave JS (The connection to Z-Wave JS dropped)"
    }
    assert len(upstairs_server.commands(BEGIN)) == 1


async def test_a_network_unloaded_on_the_way_is_a_failure(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    server: FakeServer,
    second_network: tuple[MockConfigEntry, FakeServer],
) -> None:
    """Unloaded while the one before waits for its answer: told, not a crash."""
    upstairs, upstairs_server = second_network

    async def _unload_upstairs(message: dict[str, Any]) -> dict[str, bool]:
        _ = message
        assert await hass.config_entries.async_unload(upstairs.entry_id)
        return {"success": True}

    server.answers[BEGIN] = _unload_upstairs

    with pytest.raises(HomeAssistantError) as raised:
        await async_call(hass, "rebuild_routes", hass_admin_user)

    assert raised.value.translation_placeholders == {
        "failures": "Upstairs (The Z-Wave JS network is no longer loaded)"
    }
    assert len(server.commands(BEGIN)) == 1
    assert upstairs_server.commands(BEGIN) == []


@pytest.mark.parametrize("config_entry_id", ["not_there", "of_another_integration"])
async def test_an_entry_of_no_z_wave_network_is_refused(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
    server: FakeServer,
    config_entry_id: str,
) -> None:
    """Unknown, or of another integration."""
    _ = network
    MockConfigEntry(domain="hue", entry_id="of_another_integration").add_to_hass(hass)

    with pytest.raises(ServiceValidationError) as raised:
        await async_call(
            hass, "rebuild_routes", hass_admin_user, config_entry_id=config_entry_id
        )

    assert raised.value.translation_key == "zwave_js_not_a_network"
    assert server.commands(BEGIN) == []


async def test_a_network_that_is_not_loaded_is_refused(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
    server: FakeServer,
) -> None:
    """Its routes cannot be rebuilt without a connection."""
    _ = network
    offline = MockConfigEntry(domain=ZWAVE_JS, title="Shed", data={"url": "ws://shed"})
    offline.add_to_hass(hass)

    with pytest.raises(ServiceValidationError) as raised:
        await async_call(
            hass, "rebuild_routes", hass_admin_user, config_entry_id=offline.entry_id
        )

    assert raised.value.translation_key == "zwave_js_network_not_loaded"
    assert raised.value.translation_placeholders == {"title": "Shed"}
    assert server.commands(BEGIN) == []


async def test_no_network_loaded_is_raised(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
) -> None:
    """Without one asked for, and none loaded, there is nothing to do."""
    assert await hass.config_entries.async_unload(network.entry_id)

    with pytest.raises(HomeAssistantError) as raised:
        await async_call(hass, "rebuild_routes", hass_admin_user)

    assert raised.value.translation_key == "zwave_js_no_networks_loaded"
