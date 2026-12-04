"""Tests for the spook__zha_reconfigure tool.

The reconfigure is ZHA's own, down to zigpy's re-interview of the device.
The tool starts it and returns, as the Reconfigure button does. Here the
device keeps zigpy waiting for its answer until the test lets it go, which
shows nothing waits for the end.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING
from unittest.mock import patch

import zigpy.device
from zigpy.zgp.types import ApplicationID

from homeassistant.helpers import device_registry as dr
import pytest

from ..conftest import CEILING, COORDINATOR, LAMP, SENSOR, ZHA, device_id, interview

if TYPE_CHECKING:
    from collections.abc import Iterator

    from pytest_homeassistant.common import MockConfigEntry, MockUser

    from homeassistant.core import HomeAssistant

    from ..conftest import FakeApplication, Radio
    from .conftest import CallTool

_NAME = "spook__zha_reconfigure"
_DISCOVER = "zigpy.device.ZigbeeDevice._discover"


@pytest.fixture
def held_answer() -> Iterator[asyncio.Event]:
    """Have a device answer its interview only once the test sets the event."""
    answer = asyncio.Event()

    async def _discover(device: zigpy.device.ZigbeeDevice) -> None:
        await answer.wait()
        interview(device)

    with patch(_DISCOVER, _discover):
        yield answer


@pytest.mark.usefixtures("network")
async def test_started_and_not_waited_for(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    application: FakeApplication,
    held_answer: asyncio.Event,
) -> None:
    """Started, returned while zigpy still waits, and done by itself after."""
    lamp = application.devices[LAMP]

    result = await call(_NAME, hass_admin_user, device_id=device_id(hass, LAMP))

    assert not result.error
    data = result.data
    assert data["device_id"] == device_id(hass, LAMP)
    assert data["name"] == "Lamps & Co Bulb"
    assert data["ieee"] == str(LAMP)
    assert data["started"] is True
    assert "can take minutes" in data["note"]
    assert "does not say whether it worked" in data["note"]
    assert "spook__zha_device" in data["next"]
    # It listens all the time: nothing to wake.
    assert "wake_it" not in data

    # The device has not answered yet, and the tool is back already.
    assert lamp.reinterviewing

    held_answer.set()
    await hass.async_block_till_done()
    assert not lamp.reinterviewing
    assert application.devices[LAMP] is not lamp


@pytest.mark.usefixtures("network")
async def test_a_sleeping_device_is_to_be_woken(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    held_answer: asyncio.Event,
) -> None:
    """Its node descriptor says it does not listen while idle: wake it now."""
    result = await call(_NAME, hass_admin_user, device_id=device_id(hass, SENSOR))

    assert result.data["started"] is True
    assert "pressing a button" in result.data["wake_it"]

    held_answer.set()
    await hass.async_block_till_done()


@pytest.mark.usefixtures("network")
async def test_twice_at_once_is_refused(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    held_answer: asyncio.Event,
) -> None:
    """Zigpy would skip the second without a word: refused, saying why."""
    lamp = device_id(hass, LAMP)
    first = await call(_NAME, hass_admin_user, device_id=lamp)
    second = await call(_NAME, hass_admin_user, device_id=lamp)

    assert first.data["started"] is True
    assert second.error
    assert second.data == {
        "error": (
            "Spook did not reconfigure it now: It is being re-interviewed "
            "already. Ask again later."
        )
    }

    held_answer.set()
    await hass.async_block_till_done()


@pytest.mark.usefixtures("network")
async def test_a_firmware_update_is_refused(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    application: FakeApplication,
    radio: Radio,
) -> None:
    """Busy with its firmware: refused, and nothing sent."""
    application.devices[LAMP].ota_in_progress = True
    radio.sent.clear()

    result = await call(_NAME, hass_admin_user, device_id=device_id(hass, LAMP))

    assert result.data == {
        "error": (
            "Spook did not reconfigure it now: Its firmware is being "
            "updated. Ask again later."
        )
    }
    assert not application.devices[LAMP].reinterviewing
    assert radio.sent == []


@pytest.mark.usefixtures("network")
async def test_the_coordinator_is_refused(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    radio: Radio,
) -> None:
    """Home Assistant's own radio has nothing to reconfigure."""
    radio.sent.clear()

    result = await call(_NAME, hass_admin_user, device_id=device_id(hass, COORDINATOR))

    assert result.error
    assert result.data["error"].startswith("This is the coordinator")
    assert radio.sent == []


GREEN_POWER_SOURCE = 0x01020304


@pytest.fixture
def application_with_green_power(application: FakeApplication) -> FakeApplication:
    """Return the network, with a Green Power switch on it."""
    switch = zigpy.device.GreenPowerDevice(
        application, application_id=ApplicationID.SrcID, src_id=GREEN_POWER_SOURCE
    )
    application.devices[switch.ieee] = switch
    return application


async def test_a_green_power_device_is_refused(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    application_with_green_power: FakeApplication,
    network: MockConfigEntry,
) -> None:
    """It only sends: nothing to interview, so refused, saying why."""
    _ = network
    gateway = hass.data[ZHA].gateway_proxy.gateway
    (switch,) = [
        ieee
        for ieee, device in application_with_green_power.devices.items()
        if isinstance(device, zigpy.device.GreenPowerDevice)
    ]
    assert gateway.get_device(switch) is not None

    result = await call(_NAME, hass_admin_user, device_id=device_id(hass, switch))

    assert result.error
    assert result.data["error"].startswith("This is a Green Power device")


async def test_an_unknown_device_is_refused(
    call: CallTool,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
) -> None:
    """A device that is not there is refused, saying so."""
    _ = network
    result = await call(_NAME, hass_admin_user, device_id="nope")

    assert result.data == {"error": "There is no device with ID nope."}


async def test_a_device_of_another_integration_is_refused(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
) -> None:
    """A device that is not of ZHA is refused, saying so."""
    entry = dr.async_get(hass).async_get_or_create(
        config_entry_id=network.entry_id, identifiers={("other", "1")}
    )

    result = await call(_NAME, hass_admin_user, device_id=entry.id)

    assert result.data == {"error": f"Device {entry.id} is not a Zigbee device of ZHA."}


async def test_not_for_someone_who_is_not_an_administrator(
    hass: HomeAssistant,
    call: CallTool,
    hass_read_only_user: MockUser,
    network: MockConfigEntry,
    application: FakeApplication,
) -> None:
    """Changing a device is for administrators only."""
    _ = network
    result = await call(_NAME, hass_read_only_user, device_id=device_id(hass, CEILING))

    assert result.error
    assert result.data == {"error": "Spook's tools are for administrators only."}
    assert not application.devices[CEILING].reinterviewing


async def test_not_without_a_user(
    hass: HomeAssistant,
    call: CallTool,
    network: MockConfigEntry,
) -> None:
    """No user, no change."""
    _ = network
    result = await call(_NAME, None, device_id=device_id(hass, CEILING))

    assert result.error
    assert "signed-in administrator" in result.data["error"]
