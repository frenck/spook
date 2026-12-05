"""Tests for X-ray's power tool, said the short way for a model.

The sums are tested in `tests/test_xray_energy.py`, and what was used
today, with a recorder, in `tests/test_xray_energy_today.py`.
"""

# pylint: disable=redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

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

    room = next(row for row in result.data["rooms"] if row["area"] == "Living room")
    assert room["at_least"]
    assert result.data["placed_at_least"]


async def test_energy_today_without_a_recorder(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test today with no recorder to ask: said in words, no numbers."""
    async_set_up_home(hass)
    await async_set_energy_settings(hass)

    result = await call(ENERGY_TODAY, hass_admin_user)

    assert "recorder" in result.data["not_known"]
    assert "home" not in result.data
