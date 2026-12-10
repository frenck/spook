"""Tests for X-ray's power tool, said the short way for a model.

The sums are tested in `tests/xray/test_energy.py`, and what was used
today, with a recorder, in `tests/xray/test_energy_today.py`.
"""

# pylint: disable=redefined-outer-name
from __future__ import annotations

import copy
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry

from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
    floor_registry as fr,
)
import pytest

from custom_components.spook.xray import energy as xray_energy
from custom_components.spook.ectoplasms.homeassistant.tools import (
    xray_always_on as always_on_tool,
    xray_energy_today as energy_today_tool,
    xray_power_now as power_now_tool,
)
from custom_components.spook.xray.model import DATA_XRAY
from custom_components.spook.xray.energy import DATA_XRAY_ENERGY
from tests.xray.xray_energy_home import (
    HOME_WATTS,
    NOT_ON_THE_DASHBOARD,
    NOT_PLACED_WATTS,
    PLACED_WATTS,
    PREFERENCES,
    async_set_energy_settings,
    async_set_up_home,
)

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from custom_components.spook.llm_tools.base import AbstractSpookTool

    from .conftest import CallTool

POWER_NOW = "spook__xray_power_now"
ENERGY_TODAY = "spook__xray_energy_today"

# What always on came to since midnight, before an hour is compiled.
ALWAYS_ON_KWH = 0.025

# What the kitchen group measures, its dishwasher in it.
KITCHEN_GROUP_WATTS = 500.0

# The kitchen group and the dishwasher, with a meter on its own as well.
KITCHEN_GROUP_AND_DISHWASHER_WATTS = 800.0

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
    # Two power sensors, neither in the energy settings: a sensor they do
    # not count is never a user, like the panel says.
    assert "Desk" not in {row["name"] for row in data["using_most"]}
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
    # Without energy settings, nothing says what is used: no device is.
    assert data["using_most"] == []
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


@pytest.mark.parametrize("tariff_first", [True, False])
async def test_power_now_a_power_sensor_of_two_meters(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    tariff_first: bool,  # noqa: FBT001
) -> None:
    """Test a power sensor of a meter inside its own and of one on its own.

    The dishwasher's power hangs on the kitchen group's device, and is the
    power of a second meter too, like one per tariff, that is in no other.
    That one is not covered, so the dishwasher counts: in either order.
    """
    ids = async_set_up_home(hass)
    er.async_get(hass).async_update_entity(
        "sensor.dishwasher_power", device_id=ids["Kitchen group"]
    )
    preferences = copy.deepcopy(PREFERENCES)
    tariff = {
        "stat_consumption": "sensor.dishwasher_energy_low",
        "stat_rate": "sensor.dishwasher_power",
    }
    devices = preferences["device_consumption"]
    if tariff_first:
        devices.insert(0, tariff)
    else:
        devices.append(tariff)
    await async_set_energy_settings(hass, preferences)

    result = await call(POWER_NOW, hass_admin_user)

    group = next(
        row for row in result.data["using_most"] if row["name"] == "Kitchen group"
    )
    assert group["watts"] == KITCHEN_GROUP_AND_DISHWASHER_WATTS


async def test_power_now_a_meter_inside_its_own_on_a_twin(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a meter inside one on a twin of its device counts once.

    The dishwasher's power hangs on a device of another integration that
    shares the kitchen group's MAC: one thing, using what the kitchen group
    measures.
    """
    ids = async_set_up_home(hass)
    devices = dr.async_get(hass)
    mac = (dr.CONNECTION_NETWORK_MAC, "aa:bb:cc:dd:ee:ff")
    devices.async_update_device(ids["Kitchen group"], new_connections={mac})
    other = MockConfigEntry(domain="other")
    other.add_to_hass(hass)
    twin = devices.async_get_or_create(
        config_entry_id=other.entry_id, connections={mac}, name="Twin"
    )
    er.async_get(hass).async_update_entity("sensor.dishwasher_power", device_id=twin.id)
    await async_set_energy_settings(hass)

    result = await call(POWER_NOW, hass_admin_user)

    using_most = {row["name"]: row["watts"] for row in result.data["using_most"]}
    assert using_most["Kitchen group"] == KITCHEN_GROUP_WATTS
    assert "Twin" not in using_most


async def test_energy_today_always_on_before_the_first_hour(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test always on is there before today's first hour is compiled.

    Nothing measured yet, but the week is: the part that never goes off
    is known, from the same midnight Today says it counts from.
    """
    async_set_up_home(hass)
    await async_set_energy_settings(hass)
    since: list[Any] = []

    async def _nothing_yet(*_args: Any) -> tuple[dict[str, Any], None]:
        return {}, None

    def _always_on(_hass: Any, _energy: Any, midnight: Any) -> float:
        since.append(midnight)
        return ALWAYS_ON_KWH

    monkeypatch.setattr(xray_energy, "recorder_can_answer", lambda _hass: True)
    monkeypatch.setattr(xray_energy, "async_ask_in_time", _nothing_yet)
    monkeypatch.setattr(energy_today_tool, "async_always_on_kwh_today", _always_on)

    result = await call(ENERGY_TODAY, hass_admin_user)

    assert "not_known" in result.data
    assert result.data["always_on_kwh"] == ALWAYS_ON_KWH
    assert [midnight.isoformat() for midnight in since] == [result.data["since"]]


async def test_power_now_by_floor(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test the floors: the sums of their rooms, adding up to what is placed."""
    ids = async_set_up_home(hass)
    await async_set_energy_settings(hass)
    floors = fr.async_get(hass)
    areas = ar.async_get(hass)
    ground = floors.async_create("Ground floor", level=0)
    upstairs = floors.async_create("Upstairs", level=1)
    # The living room is on no floor.
    for name in ("Meter cupboard", "Kitchen"):
        areas.async_update(ids[name], floor_id=ground.floor_id)
    # Nothing measures in the bathroom: upstairs is not "at least" for it.
    for name in ("Laundry", "Office", "Bathroom"):
        areas.async_update(ids[name], floor_id=upstairs.floor_id)

    result = await call(POWER_NOW, hass_admin_user)

    data = result.data
    rooms = {row["area"]: row["watts"] for row in data["rooms"]}
    by_name = {row["name"]: row for row in data["floors"]}
    assert by_name["Ground floor"]["id"] == ground.floor_id
    assert by_name["Ground floor"]["watts"] == pytest.approx(
        rooms["Meter cupboard"] + rooms["Kitchen"]
    )
    assert by_name["Upstairs"]["rooms"] == ["Laundry"]
    assert by_name["Upstairs"]["at_least"] is False
    assert by_name["Upstairs"]["share"] == round(rooms["Laundry"] / HOME_WATTS, 3)
    # What is on no floor is its own row, last, so the rows add up.
    assert data["floors"][-1] == {
        "id": None,
        "name": None,
        "watts": rooms["Living room"],
        "at_least": False,
        "share": round(rooms["Living room"] / HOME_WATTS, 3),
        "rooms": ["Living room"],
    }
    assert sum(row["watts"] for row in data["floors"]) == pytest.approx(PLACED_WATTS)


@pytest.mark.parametrize(
    "tool",
    [power_now_tool.SpookTool, energy_today_tool.SpookTool, always_on_tool.SpookTool],
)
def test_the_floors_are_findable(tool: type[AbstractSpookTool]) -> None:
    """Test a model asked about upstairs finds the floors in the description."""
    for word in ("floor", "upstairs", "level"):
        assert word in tool.description
