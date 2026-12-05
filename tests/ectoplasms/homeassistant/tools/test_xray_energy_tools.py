"""Tests for X-ray's power tool, said the short way for a model.

The sums are tested in `tests/test_xray_energy.py`, and what was used
today, with a recorder, in `tests/test_xray_energy_today.py`.
"""

# pylint: disable=redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.helpers import entity_registry as er
import pytest

from custom_components.spook.xray import DATA_XRAY
from custom_components.spook.xray_energy import DATA_XRAY_ENERGY
from tests.xray_energy_home import (
    HOME_WATTS,
    NOT_ON_THE_DASHBOARD,
    NOT_PLACED_WATTS,
    PLACED_WATTS,
    async_set_energy_settings,
    async_set_up_home,
)

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from .conftest import CallTool

POWER_NOW = "spook__xray_power_now"
ENERGY_TODAY = "spook__xray_energy_today"

# What the desk's two power sensors measure together.
DESK_WATTS = 100.0

# What the kitchen group measures, its dishwasher in it.
KITCHEN_GROUP_WATTS = 500.0

# What measures in the office with the media cabinet's power moved there.
OFFICE_DEVICES = 4


@pytest.fixture(autouse=True)
async def stop_xray(hass: HomeAssistant) -> Any:
    """Stop X-ray after each test, the way Spook unloading does."""
    yield
    for key in (DATA_XRAY_ENERGY, DATA_XRAY):
        if (kept := hass.data.get(key)) is not None:
            kept.async_stop()


async def test_power_now(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test the home, the rooms by name, and the devices using the most."""
    async_set_up_home(hass)
    await async_set_energy_settings(hass)

    result = await call(POWER_NOW, hass_admin_user)

    assert not result.error, result.data
    data = result.data
    assert data["home"] == HOME_WATTS
    assert data["placed"] == PLACED_WATTS
    assert data["not_placed"] == NOT_PLACED_WATTS
    assert data["rooms"][0] == {
        "area": "Laundry",
        "watts": 600.0,
        "at_least": False,
        "parts_over": False,
        "devices_measuring": 1,
    }
    assert data["rooms_measuring_nothing"] == ["Bathroom"]
    # The desk and the heater measure in the office, and nothing there is
    # counted now: the heater measures energy only.
    assert data["rooms_not_counted"] == ["Office"]
    # The washing machine says kW, and is the biggest all the same.
    assert [row["name"] for row in data["using_most"][:2]] == [
        "Washing machine",
        "Kitchen group",
    ]
    desk = next(row for row in data["using_most"] if row["name"] == "Desk")
    # Two power sensors, neither in the energy settings: both are its power.
    assert desk["watts"] == DESK_WATTS
    assert not desk["counted"]
    assert data["not_on_energy_dashboard"] == NOT_ON_THE_DASHBOARD


async def test_power_now_without_energy_settings(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test no energy settings: what each device uses, no sums, and why."""
    async_set_up_home(hass)

    result = await call(POWER_NOW, hass_admin_user)

    data = result.data
    assert not data["set_up"]
    assert "home" not in data
    assert "nothing is added up" in data["no_energy_settings"]
    # Without energy settings, nothing says the inverter is where power
    # comes from: it is one more device that measures power.
    assert data["using_most"][0]["name"] == "Inverter"
    # Nothing is counted anywhere, so every room that measures says so.
    assert "Office" in data["rooms_not_counted"]


async def test_power_now_with_a_meter_that_says_unknown(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a meter without a number makes its room at least, not 0 W."""
    async_set_up_home(hass)
    await async_set_energy_settings(hass)
    hass.states.async_set(
        "sensor.media_power",
        "unknown",
        {"device_class": "power", "unit_of_measurement": "W"},
    )

    result = await call(POWER_NOW, hass_admin_user)

    # Its only meter with power says nothing: not 0 W, not known.
    room = next(row for row in result.data["rooms"] if row["area"] == "Living room")
    assert room["watts"] is None
    assert room["at_least"]
    assert result.data["placed_at_least"]


async def test_devices_measuring_by_the_room_of_the_sensor(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a meter in a room of its own counts its device in that room.

    The media cabinet is in the living room; its energy meter is
    set to the office. The living room keeps its device: its power sensors
    are still there.
    """
    ids = async_set_up_home(hass)
    await async_set_energy_settings(hass)
    er.async_get(hass).async_update_entity(
        "sensor.media_energy", name="Media", area_id=ids["Office"]
    )

    result = await call(POWER_NOW, hass_admin_user)

    rooms = {row["area"]: row for row in result.data["rooms"]}
    # The desk, the heater, the inverter and now the media cabinet.
    assert rooms["Office"]["devices_measuring"] == OFFICE_DEVICES


async def test_energy_today_without_a_recorder(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test today with no recorder to ask: said in words, no numbers."""
    async_set_up_home(hass)
    await async_set_energy_settings(hass)

    result = await call(ENERGY_TODAY, hass_admin_user)

    assert "recorder" in result.data["not_known"]
    assert "home" not in result.data


async def test_power_now_a_device_with_a_meter_inside_its_own(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a device whose total and one channel are both meters: once.

    The dishwasher's power hangs on the kitchen group's device now, still
    inside the kitchen group's meter.
    """
    ids = async_set_up_home(hass)
    for entity_id in ("sensor.dishwasher_power", "sensor.dishwasher_energy"):
        er.async_get(hass).async_update_entity(
            entity_id, device_id=ids["Kitchen group"]
        )
    await async_set_energy_settings(hass)

    result = await call(POWER_NOW, hass_admin_user)

    group = next(
        row for row in result.data["using_most"] if row["name"] == "Kitchen group"
    )
    assert group["watts"] == KITCHEN_GROUP_WATTS


async def test_power_now_a_meter_inside_its_own_by_its_power(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test the same device by power, while its energy meters are apart.

    The dishwasher's power hangs on the kitchen group's device; its energy
    stays on the dishwasher. Right now the kitchen group is 500 W, once.
    """
    ids = async_set_up_home(hass)
    er.async_get(hass).async_update_entity(
        "sensor.dishwasher_power", device_id=ids["Kitchen group"]
    )
    await async_set_energy_settings(hass)

    result = await call(POWER_NOW, hass_admin_user)

    group = next(
        row for row in result.data["using_most"] if row["name"] == "Kitchen group"
    )
    assert group["watts"] == KITCHEN_GROUP_WATTS
