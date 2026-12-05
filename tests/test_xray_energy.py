"""Tests for X-ray's energy: what measures, where, how it counts, and ticks.

The home is `tests.xray_energy_home`. What was used today asks the
recorder, and is tested in `test_xray_energy_today`.
"""

# pylint: disable=redefined-outer-name
from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry, async_fire_time_changed

from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
)
from homeassistant.helpers.dispatcher import async_dispatcher_connect
import pytest

from custom_components.spook.xray import DATA_XRAY, SIGNAL_XRAY_CHANGED, async_get_xray
from custom_components.spook.xray_energy import (
    DATA_XRAY_ENERGY,
    HomeFlows,
    Meter,
    async_get_xray_energy,
    async_power_now,
    energy_answer,
    home_use,
    place,
    power_answer,
)
from tests.xray_energy_home import (
    HOME_WATTS,
    NOT_PLACED_WATTS,
    PLACED_WATTS,
    PREFERENCES,
    YAML_POWER,
    async_set_energy_settings,
    async_set_up_home,
)

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory

    from homeassistant.core import HomeAssistant

# Past the wait before a tick.
_PAST_TICK = timedelta(seconds=2)

# What comes from the grid right now.
GRID_WATTS = 800.0

# The left power sensor of the desk, and the washing machine's 0.6 kW in W.
DESK_LEFT_WATTS = 70.0
WASHER_WATTS = 600.0
# 1000 W from the sun with 900 W of it going to the grid.
SUN_LEFT_AFTER_EXPORT = 100.0


@pytest.fixture(autouse=True)
async def stop_xray(hass: HomeAssistant) -> Any:
    """Stop X-ray after each test, the way Spook unloading does."""
    yield
    for key in (DATA_XRAY_ENERGY, DATA_XRAY):
        if (kept := hass.data.get(key)) is not None:
            kept.async_stop()


@pytest.fixture
def home(hass: HomeAssistant) -> dict[str, str]:
    """Set up the home, without energy settings yet."""
    return async_set_up_home(hass)


@pytest.fixture
async def energy_home(hass: HomeAssistant, home: dict[str, str]) -> dict[str, str]:
    """Set up the home, with its energy settings."""
    await async_set_energy_settings(hass)
    return home


def _meter(energy: str, area: str | None, included_in: str | None = None) -> Meter:
    """Return a meter for the sums, with its parent as its part of both ways."""
    return Meter(
        energy=energy,
        power=None,
        name=None,
        included_in=included_in,
        part_of_now=included_in,
        part_of_today=included_in,
        device_id=None,
        area_id=area,
    )


def _rooms_total(placed: Any) -> float:
    """Return what all rooms add up to, no room included."""
    return sum(added.value for added in placed.rooms.values())


# The sums.


def test_place_a_chain_of_three_over_three_rooms() -> None:
    """Test a meter, its part and the part of that, each in its own room.

    The rooms add up to what the top meter measured: what the energy
    dashboard counts, once.
    """
    meters = [
        _meter("sensor.house", "cupboard"),
        _meter("sensor.ground_floor", "hallway", "sensor.house"),
        _meter("sensor.oven", "kitchen", "sensor.ground_floor"),
    ]
    values = {"sensor.house": 10.0, "sensor.ground_floor": 6.0, "sensor.oven": 2.5}

    placed = place(
        meters, values, {meter.energy: meter.included_in for meter in meters}
    )

    assert placed.rests == {
        "sensor.house": 4.0,
        "sensor.ground_floor": 3.5,
        "sensor.oven": 2.5,
    }
    assert placed.total.value == values["sensor.house"]
    assert _rooms_total(placed) == placed.total.value


def test_place_a_part_of_a_meter_not_in_the_settings() -> None:
    """Test a meter that names a parent the settings do not have.

    The part of nothing counts on its own, at the top, like the energy
    dashboard counts it.
    """
    meters = [
        _meter("sensor.dryer", "laundry"),
        _meter("sensor.lamp", "hallway", "sensor.not_in_the_settings"),
    ]
    values = {"sensor.dryer": 3.0, "sensor.lamp": 0.5}

    placed = place(meters, values, {"sensor.dryer": None, "sensor.lamp": None})

    assert placed.total.value == sum(values.values())
    assert _rooms_total(placed) == placed.total.value


def test_place_a_meter_with_no_value() -> None:
    """Test a meter with nothing to give: its room and the total say at least."""
    meters = [_meter("sensor.dryer", "laundry"), _meter("sensor.lamp", "hallway")]

    dryer = 3.0
    placed = place(
        meters, {"sensor.dryer": dryer, "sensor.lamp": None}, {"sensor.dryer": None}
    )

    assert placed.total.value == dryer
    assert placed.total.at_least
    assert placed.rooms["hallway"].at_least
    assert not placed.rooms["laundry"].at_least


def test_place_parts_above_their_parent() -> None:
    """Test parts measured a moment apart from their parent: the rest is zero.

    Then the rooms add up to more than the meters at the top, and the
    parent says so.
    """
    meters = [
        _meter("sensor.group", "cupboard"),
        _meter("sensor.part", "kitchen", "sensor.group"),
    ]

    placed = place(
        meters,
        {"sensor.group": 1.0, "sensor.part": 1.2},
        {meter.energy: meter.included_in for meter in meters},
    )

    assert placed.rests["sensor.group"] == 0.0
    assert placed.parts_over == {"sensor.group"}
    assert placed.rooms["cupboard"].parts_over
    assert not placed.rooms["kitchen"].parts_over


def test_place_parts_of_a_meter_with_no_value() -> None:
    """Test a meter without a number between its parent and its own part.

    What its part measured is in it, so it comes off the parent too: else
    the part counts twice, in its own room and in the parent's rest.
    """
    meters = [
        _meter("sensor.house", "cupboard"),
        _meter("sensor.ground_floor", "hallway", "sensor.house"),
        _meter("sensor.oven", "kitchen", "sensor.ground_floor"),
    ]
    house, oven = 100.0, 30.0

    placed = place(
        meters,
        {"sensor.house": house, "sensor.ground_floor": None, "sensor.oven": oven},
        {meter.energy: meter.included_in for meter in meters},
    )

    assert placed.rests == {
        "sensor.house": house - oven,
        "sensor.ground_floor": None,
        "sensor.oven": oven,
    }
    assert placed.total.value == house
    assert _rooms_total(placed) == placed.total.value
    assert placed.rooms["hallway"].at_least


# Each row: the flows, what the home used, and where the frontend says so.
# Frontend d5c9dc89df: `src/data/energy.ts`, `computeConsumptionSingle` at
# line 2323 and `inferConsumption` at line 2227 for the sum; the power view
# reads its flows in `hui-power-sankey-card.ts`, `_computePowerData` at line
# 720. Core 2026.12.0: the source types in `energy/data.py` lines 124 to 209.
#
# A source without a number is not a row here: it never reaches the sum.
# The power view counts its state as 0 (`hui-power-sankey-card.ts:831`), and
# the energy view a statistic without a row in the period as 0
# (`energy.ts:2168` to `:2172`). A home meter without one is left out, and
# the sources are added up instead (`hui-power-sankey-card.ts:788` to `:792`,
# `energy.ts:2155` and `:2186`). X-ray does the same, and names the source in
# `home_missing`: see `test_power_now_with_the_inverter_asleep` and
# `test_energy_today_with_the_sun_not_up_yet`. Except when not one grid, sun
# or home meter has a number: the dashboard says 0, X-ray says it does not
# know (`test_power_now_with_no_source_measuring`).
HOME_USE_CASES = [
    # A home meter is the answer, whatever else is measured:
    # `energy.ts:2186` (energy) and `hui-power-sankey-card.ts:788` (power).
    (HomeFlows(from_grid=500.0, solar=900.0, home=1234.0), 1234.0),
    # The grid only: what came in minus what went out, `energy.ts:2237`.
    (HomeFlows(from_grid=700.0, to_grid=0.0), 700.0),
    # The grid and the sun, `energy.ts:2237`.
    (HomeFlows(from_grid=800.0, to_grid=0.0, solar=1000.0), 1800.0),
    # The sun sending some to the grid, `energy.ts:2237`.
    (HomeFlows(from_grid=0.0, to_grid=300.0, solar=1000.0), 700.0),
    # A battery measured in total, discharging and charging:
    # `energy.ts:2237`, net per `hui-power-sankey-card.ts:779`.
    (HomeFlows(from_grid=100.0, to_grid=0.0, solar=0.0, from_battery=400.0), 500.0),
    (HomeFlows(from_grid=100.0, to_grid=0.0, solar=1000.0, to_battery=600.0), 500.0),
    # A battery measured per direction, `energy.ts:2336` to `:2348`.
    (
        HomeFlows(
            from_grid=200.0,
            to_grid=50.0,
            solar=1000.0,
            measured={
                "grid_to_battery": 100.0,
                "solar_to_battery": 300.0,
                "battery_to_home": 250.0,
                "battery_to_grid": 50.0,
            },
        ),
        200.0 + 1000.0 + 250.0 + 50.0 - 50.0 - 100.0 - 300.0,
    ),
    # A battery flow over a meter the settings do not have stays out,
    # `energy.ts:2340` (`metered`): no grid meter, so grid to battery and
    # battery to grid are not counted.
    (
        HomeFlows(
            solar=1000.0,
            measured={
                "grid_to_battery": 100.0,
                "solar_to_battery": 300.0,
                "battery_to_home": 250.0,
                "battery_to_grid": 50.0,
            },
        ),
        1000.0 + 250.0 - 300.0,
    ),
    # Never below zero, `hui-power-sankey-card.ts:823`.
    (HomeFlows(from_grid=0.0, to_grid=500.0, solar=100.0), 0.0),
]


@pytest.mark.parametrize(("flows", "used"), HOME_USE_CASES)
def test_home_use_like_the_energy_dashboard(flows: HomeFlows, used: float) -> None:
    """Test what the home used, case by case, against the frontend's sum."""
    assert home_use(flows) == pytest.approx(used)


# What measures, and how it counts.


@pytest.mark.usefixtures("energy_home")
async def test_the_map_of_the_home(hass: HomeAssistant) -> None:
    """Test which sensors measure, where, and how the energy settings count them."""
    energy = await async_get_xray_energy(hass).async_map()
    answer = energy_answer(energy)

    assert answer["set_up"]
    # Gas is a source of something else.
    assert [source["type"] for source in answer["sources"]] == ["grid", "solar"]
    grid = answer["sources"][0]
    assert grid["power"] == "sensor.grid_power"
    assert grid["energy"] == {
        "from_grid": "sensor.grid_import",
        "to_grid": "sensor.grid_export",
    }

    meters = {meter["energy"]: meter for meter in answer["meters"]}
    assert list(meters) == [
        device["stat_consumption"] for device in PREFERENCES["device_consumption"]
    ]
    assert meters["sensor.kitchen_group_energy"]["minus_now"] == [
        "sensor.dishwasher_power"
    ]
    assert meters["sensor.fridge_energy"]["energy_only"]
    assert not meters["sensor.dishwasher_energy"]["energy_only"]

    sensors = {sensor["entity_id"]: sensor for sensor in answer["sensors"]}
    assert sensors["sensor.media_power"]["counted"]
    assert not sensors["sensor.media_power_channel_2"]["counted"]
    assert not sensors["sensor.plug_power"]["counted"]
    assert sensors["sensor.plug_power"]["area"] is None
    assert sensors["sensor.plug_power"]["device"] is not None
    assert sensors["sensor.grid_power"]["source"]
    assert not sensors["sensor.grid_power"]["counted"]
    assert sensors["sensor.solar_energy"]["source"]
    assert sensors[YAML_POWER] == {
        "entity_id": YAML_POWER,
        "kind": "power",
        "device": None,
        "area": None,
        "counted": False,
        "source": False,
        "statistics": True,
    }


@pytest.mark.usefixtures("energy_home")
async def test_where_a_part_counts_now_and_today(
    hass: HomeAssistant, energy_home: dict[str, str]
) -> None:
    """Test a part that measures energy only: in its parent now, its own room today.

    The fridge has no power sensor, so right now its power is inside the
    kitchen group's in the meter cupboard. Its energy counts in the kitchen.
    """
    energy = await async_get_xray_energy(hass).async_map()
    fridge = energy.meters["sensor.fridge_energy"]

    assert fridge.area_id == energy_home["Kitchen"]
    assert fridge.part_of_now is None
    assert fridge.part_of_today == "sensor.kitchen_group_energy"
    assert energy.meters["sensor.dishwasher_energy"].part_of_now == (
        "sensor.kitchen_group_energy"
    )


@pytest.mark.usefixtures("energy_home")
async def test_its_power(hass: HomeAssistant, energy_home: dict[str, str]) -> None:
    """Test which power sensor is a device's power.

    The one the energy settings count; with none counted, all of them.
    """
    energy = await async_get_xray_energy(hass).async_map()

    assert energy.its_power[energy_home["Media cabinet"]] == ("sensor.media_power",)
    assert energy.its_power[energy_home["Desk"]] == (
        "sensor.desk_power_left",
        "sensor.desk_power_right",
    )
    assert energy.its_power[energy_home["Plug"]] == ("sensor.plug_power",)
    assert energy.its_energy[energy_home["Fridge"]] == ("sensor.fridge_energy",)


@pytest.mark.usefixtures("home")
async def test_no_energy_settings(hass: HomeAssistant) -> None:
    """Test a home without energy settings: sensors in their rooms, no sums."""
    await async_set_energy_settings(
        hass, {"energy_sources": [], "device_consumption": []}
    )
    energy = await async_get_xray_energy(hass).async_map()
    answer = energy_answer(energy)

    assert not answer["set_up"]
    assert answer["sources"] == []
    assert answer["meters"] == []
    assert not any(sensor["counted"] for sensor in answer["sensors"])

    power = power_answer(async_power_now(hass, energy), set_up=energy.set_up)
    assert power["home"] is None
    assert power["placed"] is None
    assert power["areas"] == []


@pytest.mark.usefixtures("home")
async def test_energy_not_loaded(hass: HomeAssistant) -> None:
    """Test a home without the energy integration: nothing is added up."""
    energy = await async_get_xray_energy(hass).async_map()

    assert not energy.set_up
    assert energy.sensors["sensor.desk_power_left"].kind == "power"


async def test_a_disabled_sensor_measures_nothing(
    hass: HomeAssistant, energy_home: dict[str, str]
) -> None:
    """Test a disabled power sensor is left out."""
    _ = energy_home
    er.async_get(hass).async_update_entity(
        "sensor.desk_power_right", disabled_by=er.RegistryEntryDisabler.USER
    )

    energy = await async_get_xray_energy(hass).async_map()

    assert "sensor.desk_power_right" not in energy.sensors


# Power now.


async def test_power_now(hass: HomeAssistant, energy_home: dict[str, str]) -> None:
    """Test what the home and each room use now, kW and W together.

    The washing machine says 0.6 kW, the rest W. The dishwasher counts in
    the kitchen, the kitchen group's rest in the meter cupboard. The rooms
    add up to what the energy dashboard counts.
    """
    energy = await async_get_xray_energy(hass).async_map()
    power = async_power_now(hass, energy)
    answer = power_answer(power, set_up=True)

    assert answer["home"] == HOME_WATTS
    assert answer["placed"] == PLACED_WATTS
    assert answer["not_placed"] == NOT_PLACED_WATTS
    assert not answer["over"]
    rooms = {room["area"]: room["value"] for room in answer["areas"]}
    assert rooms == {
        energy_home["Meter cupboard"]: 200.0,
        energy_home["Kitchen"]: 300.0,
        energy_home["Laundry"]: 600.0,
        energy_home["Living room"]: 40.0,
    }
    assert sum(rooms.values()) == answer["placed"]
    # Shown, not added up.
    assert power.watts["sensor.desk_power_left"] == DESK_LEFT_WATTS
    assert power.watts["sensor.washer_power"] == WASHER_WATTS


async def test_power_now_with_a_meter_without_a_number(
    hass: HomeAssistant, energy_home: dict[str, str]
) -> None:
    """Test a meter that says unknown: its room is at least, never 0 W."""
    hass.states.async_set(
        "sensor.dishwasher_power",
        "unknown",
        {"device_class": "power", "unit_of_measurement": "W"},
    )
    energy = await async_get_xray_energy(hass).async_map()
    answer = power_answer(async_power_now(hass, energy), set_up=True)

    # The dishwasher is the only meter in the kitchen with power: at least
    # nothing is not a number.
    rooms = {room["area"]: room for room in answer["areas"]}
    assert rooms[energy_home["Kitchen"]] == {
        "area": energy_home["Kitchen"],
        "value": None,
        "at_least": True,
        "parts_over": False,
    }
    assert not rooms[energy_home["Meter cupboard"]]["at_least"]
    assert sum(room["value"] or 0.0 for room in rooms.values()) == answer["placed"]


@pytest.mark.parametrize("not_a_number", ["nan", "inf", "-inf"])
async def test_power_now_with_a_meter_saying_nan(
    hass: HomeAssistant, energy_home: dict[str, str], not_a_number: str
) -> None:
    """Test a meter saying nan or inf has no number, and no sum turns into one."""
    hass.states.async_set(
        "sensor.washer_power",
        not_a_number,
        {"device_class": "power", "unit_of_measurement": "W"},
    )
    energy = await async_get_xray_energy(hass).async_map()
    answer = power_answer(async_power_now(hass, energy), set_up=True)

    rooms = {room["area"]: room for room in answer["areas"]}
    assert rooms[energy_home["Laundry"]]["value"] is None
    assert answer["placed"] == PLACED_WATTS - WASHER_WATTS
    assert answer["placed_at_least"]


@pytest.mark.usefixtures("energy_home")
async def test_power_now_placed_over_the_home(hass: HomeAssistant) -> None:
    """Test meters placing more than the home uses: said, not hidden."""
    hass.states.async_set(
        "sensor.grid_power",
        "-900",
        {"device_class": "power", "unit_of_measurement": "W"},
    )
    energy = await async_get_xray_energy(hass).async_map()
    answer = power_answer(async_power_now(hass, energy), set_up=True)

    assert answer["home"] == SUN_LEFT_AFTER_EXPORT
    assert answer["not_placed"] == 0.0
    assert answer["over"]


@pytest.mark.usefixtures("energy_home")
async def test_power_now_with_the_inverter_asleep(hass: HomeAssistant) -> None:
    """Test an inverter unavailable at night: 0 W, like the energy dashboard.

    The power view counts a source without a number as 0
    (`hui-power-sankey-card.ts:831`). The home still has its number, and
    says which source had none.
    """
    hass.states.async_set("sensor.solar_power", "unavailable")
    energy = await async_get_xray_energy(hass).async_map()
    answer = power_answer(async_power_now(hass, energy), set_up=True)

    assert answer["home"] == GRID_WATTS
    assert answer["home_missing"] == ["sensor.solar_power"]
    assert answer["placed"] == PLACED_WATTS


@pytest.mark.usefixtures("energy_home")
async def test_power_now_with_no_source_measuring(hass: HomeAssistant) -> None:
    """Test a home where the grid and the sun both have no number: not known.

    The one place X-ray says less than the energy dashboard, which would
    say 0 W: a home whose meters say nothing does not use nothing.
    """
    hass.states.async_set("sensor.grid_power", "unavailable")
    hass.states.async_set("sensor.solar_power", "unavailable")
    energy = await async_get_xray_energy(hass).async_map()
    answer = power_answer(async_power_now(hass, energy), set_up=True)

    assert answer["home"] is None
    assert answer["home_missing"] == ["sensor.grid_power", "sensor.solar_power"]
    assert answer["not_placed"] is None
    assert answer["placed"] == PLACED_WATTS


@pytest.mark.usefixtures("energy_home")
async def test_power_now_with_every_source_measuring(hass: HomeAssistant) -> None:
    """Test a home whose sources all have a number misses none."""
    energy = await async_get_xray_energy(hass).async_map()
    answer = power_answer(async_power_now(hass, energy), set_up=True)

    assert answer["home_missing"] == []


@pytest.mark.usefixtures("home")
async def test_power_now_with_a_home_meter_without_a_number(
    hass: HomeAssistant,
) -> None:
    """Test a home meter without a number: the sum of the sources, like the dashboard.

    The power view reads the home meter as undefined then, and adds the
    sources up instead (`hui-power-sankey-card.ts:788` to `:792`).
    """
    await async_set_energy_settings(
        hass,
        {
            **PREFERENCES,
            "energy_sources": [
                *PREFERENCES["energy_sources"],
                {
                    "type": "home",
                    "stat_energy_to": "sensor.kitchen_group_energy",
                    "stat_rate": "sensor.yaml_power",
                },
            ],
        },
    )
    hass.states.async_set(YAML_POWER, "unknown")
    energy = await async_get_xray_energy(hass).async_map()
    answer = power_answer(async_power_now(hass, energy), set_up=True)

    assert answer["home"] == HOME_WATTS
    assert answer["home_missing"] == [YAML_POWER]


# Ticks.


def _ticks(hass: HomeAssistant) -> list[tuple[list[str], set[str | None]]]:
    """Return where the ticks of X-ray go, as they come."""
    heard: list[tuple[list[str], set[str | None]]] = []
    async_dispatcher_connect(
        hass, SIGNAL_XRAY_CHANGED, lambda changed, areas: heard.append((changed, areas))
    )
    return heard


async def _settle(hass: HomeAssistant, freezer: FrozenDateTimeFactory) -> None:
    """Let the wait before a tick pass."""
    freezer.tick(_PAST_TICK)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()


async def test_tick_when_the_settings_are_saved(
    hass: HomeAssistant, energy_home: dict[str, str], freezer: FrozenDateTimeFactory
) -> None:
    """Test saving the energy settings ticks, once somebody asked."""
    _ = energy_home
    async_get_xray(hass)
    heard = _ticks(hass)
    await async_set_energy_settings(hass)
    await _settle(hass, freezer)
    assert not heard

    await async_get_xray_energy(hass).async_map()
    await async_set_energy_settings(hass)
    await _settle(hass, freezer)

    assert heard == [(["energy"], set())]


async def test_tick_when_a_power_sensor_moves(
    hass: HomeAssistant, energy_home: dict[str, str], freezer: FrozenDateTimeFactory
) -> None:
    """Test a power sensor moved to another room ticks for both rooms."""
    await async_get_xray_energy(hass).async_map()
    heard = _ticks(hass)

    # Home Assistant takes an area of its own only from an entity with a
    # name of its own.
    er.async_get(hass).async_update_entity(
        "sensor.desk_power_left", name="Desk left", area_id=energy_home["Bathroom"]
    )
    await _settle(hass, freezer)

    assert len(heard) == 1
    changed, areas = heard[0]
    assert "energy" in changed
    assert {energy_home["Office"], energy_home["Bathroom"]} <= areas


async def test_tick_when_a_device_with_a_meter_moves(
    hass: HomeAssistant, energy_home: dict[str, str], freezer: FrozenDateTimeFactory
) -> None:
    """Test a device with a power sensor moved to another room ticks."""
    await async_get_xray_energy(hass).async_map()
    heard = _ticks(hass)

    dr.async_get(hass).async_update_device(
        energy_home["Desk"], area_id=energy_home["Bathroom"]
    )
    await _settle(hass, freezer)

    assert "energy" in heard[0][0]
    assert {energy_home["Office"], energy_home["Bathroom"]} <= heard[0][1]


async def test_tick_when_a_sensor_becomes_a_power_sensor(
    hass: HomeAssistant, energy_home: dict[str, str], freezer: FrozenDateTimeFactory
) -> None:
    """Test a sensor the user makes a power sensor ticks, and back again."""
    _ = energy_home
    registry = er.async_get(hass)
    other = registry.async_get_or_create("sensor", "test", "humidity")
    await async_get_xray_energy(hass).async_map()
    heard = _ticks(hass)

    registry.async_update_entity(other.entity_id, device_class="power")
    await _settle(hass, freezer)
    assert "energy" in heard[-1][0]

    await async_get_xray_energy(hass).async_map()
    registry.async_update_entity(other.entity_id, device_class=None)
    await _settle(hass, freezer)
    assert len(heard) == len(["became one", "stopped being one"])
    assert "energy" in heard[-1][0]


async def test_no_tick_for_what_measures_nothing(
    hass: HomeAssistant, energy_home: dict[str, str], freezer: FrozenDateTimeFactory
) -> None:
    """Test a new lamp or a device without sensors moving ticks no energy."""
    await async_get_xray_energy(hass).async_map()
    heard = _ticks(hass)

    er.async_get(hass).async_get_or_create("light", "test", "lamp")
    area = ar.async_get(hass).async_create("Attic")
    lonely = dr.async_get(hass).async_get_or_create(
        config_entry_id=hass.config_entries.async_entries("test")[0].entry_id,
        identifiers={("test", "lonely")},
        name="Lonely",
    )
    dr.async_get(hass).async_update_device(lonely.id, area_id=area.id)
    await _settle(hass, freezer)

    assert heard
    assert all("energy" not in changed for changed, _areas in heard)
    _ = energy_home


async def test_no_tick_for_a_value(
    hass: HomeAssistant, energy_home: dict[str, str], freezer: FrozenDateTimeFactory
) -> None:
    """Test a power sensor saying another number ticks nothing at all."""
    _ = energy_home
    await async_get_xray_energy(hass).async_map()
    await async_get_xray(hass).async_index()
    heard = _ticks(hass)

    for watts in ("510", "520", "530"):
        hass.states.async_set(
            "sensor.kitchen_group_power",
            watts,
            {"device_class": "power", "unit_of_measurement": "W"},
        )
    await _settle(hass, freezer)

    assert not heard


async def test_tick_when_an_energy_sensor_gets_statistics(
    hass: HomeAssistant, energy_home: dict[str, str], freezer: FrozenDateTimeFactory
) -> None:
    """Test a state class that comes or goes ticks: today asks for it or not."""
    _ = energy_home
    registry = er.async_get(hass)
    meter = registry.async_get_or_create(
        "sensor", "test", "boiler_energy", original_device_class="energy"
    )
    energy = await async_get_xray_energy(hass).async_map()
    assert not energy.sensors[meter.entity_id].statistics
    heard = _ticks(hass)

    registry.async_update_entity(
        meter.entity_id, capabilities={"state_class": "total_increasing"}
    )
    await _settle(hass, freezer)

    assert heard
    assert "energy" in heard[-1][0]


async def test_tick_when_the_parent_of_a_meter_moves(
    hass: HomeAssistant, energy_home: dict[str, str], freezer: FrozenDateTimeFactory
) -> None:
    """Test a meter on a child device moves with its parent, and ticks.

    The parent measures nothing itself. The child has no area of its own, so
    it is where its parent is.
    """
    devices = dr.async_get(hass)
    entry_id = hass.config_entries.async_entries("test")[0].entry_id
    strip = devices.async_get_or_create(
        config_entry_id=entry_id, identifiers={("test", "strip")}, name="Strip"
    )
    devices.async_update_device(strip.id, area_id=energy_home["Laundry"])
    socket = devices.async_get_or_create_child(
        config_entry_id=entry_id,
        identifiers={("test", "socket")},
        parent_device_id=strip.id,
    )
    er.async_get(hass).async_get_or_create(
        "sensor",
        "test",
        "socket_power",
        suggested_object_id="socket_power",
        device_id=socket.id,
        original_device_class="power",
    )
    energy = await async_get_xray_energy(hass).async_map()
    assert energy.sensors["sensor.socket_power"].area_id == energy_home["Laundry"]
    heard = _ticks(hass)

    devices.async_update_device(strip.id, area_id=energy_home["Bathroom"])
    await _settle(hass, freezer)

    assert any("energy" in changed for changed, _areas in heard)
    areas = set().union(*(areas for changed, areas in heard if "energy" in changed))
    assert {energy_home["Laundry"], energy_home["Bathroom"]} <= areas


async def test_tick_when_a_twin_makes_a_meter_move(
    hass: HomeAssistant, energy_home: dict[str, str], freezer: FrozenDateTimeFactory
) -> None:
    """Test a device in no room that gets a twin in a room ticks: it moved.

    The plug is in no room. Sharing a MAC address with a device in the attic
    makes it the same thing, so it is in the attic now.
    """
    devices = dr.async_get(hass)
    attic = ar.async_get(hass).async_create("Attic")
    # The router's own integration: one integration never has two devices
    # with the same connection.
    router = MockConfigEntry(domain="router")
    router.add_to_hass(hass)
    router_client = devices.async_get_or_create(
        config_entry_id=router.entry_id,
        connections={(dr.CONNECTION_NETWORK_MAC, "aa:bb:cc:dd:ee:ff")},
        name="Router client",
    )
    devices.async_update_device(router_client.id, area_id=attic.id)
    await async_get_xray_energy(hass).async_map()
    heard = _ticks(hass)

    devices.async_update_device(
        energy_home["Plug"],
        new_connections={(dr.CONNECTION_NETWORK_MAC, "aa:bb:cc:dd:ee:ff")},
    )
    await _settle(hass, freezer)

    assert any("energy" in changed for changed, _areas in heard)


async def test_tick_when_a_new_device_is_a_twin_of_a_meter(
    hass: HomeAssistant, energy_home: dict[str, str], freezer: FrozenDateTimeFactory
) -> None:
    """Test a new device, the same thing as the plug, put in a room ticks.

    The plug is in no room, with a MAC address. A new device of another
    integration with that address, put in the attic, puts the plug there.
    It came after the last ask, so only its address ties it to the plug.
    """
    devices = dr.async_get(hass)
    attic = ar.async_get(hass).async_create("Attic")
    mac = (dr.CONNECTION_NETWORK_MAC, "aa:bb:cc:dd:ee:ff")
    devices.async_update_device(energy_home["Plug"], new_connections={mac})
    await async_get_xray_energy(hass).async_map()
    heard = _ticks(hass)

    router = MockConfigEntry(domain="router")
    router.add_to_hass(hass)
    client = devices.async_get_or_create(
        config_entry_id=router.entry_id,
        connections={mac},
        name="Router client",
    )
    await _settle(hass, freezer)
    # Coming already makes it the plug's twin.
    assert any("energy" in changed for changed, _areas in heard)
    heard.clear()
    devices.async_update_device(client.id, area_id=attic.id)
    await _settle(hass, freezer)

    assert any("energy" in changed for changed, _areas in heard)


async def test_tick_when_a_device_with_a_new_meter_moves(
    hass: HomeAssistant, energy_home: dict[str, str], freezer: FrozenDateTimeFactory
) -> None:
    """Test a device that got a power sensor after the last ask ticks moving.

    And so does the device it is a part of.
    """
    devices = dr.async_get(hass)
    entry_id = hass.config_entries.async_entries("test")[0].entry_id
    strip = devices.async_get_or_create(
        config_entry_id=entry_id, identifiers={("test", "strip")}, name="Strip"
    )
    socket = devices.async_get_or_create_child(
        config_entry_id=entry_id,
        identifiers={("test", "socket")},
        parent_device_id=strip.id,
    )
    await async_get_xray_energy(hass).async_map()
    er.async_get(hass).async_get_or_create(
        "sensor",
        "test",
        "socket_power",
        device_id=socket.id,
        original_device_class="power",
    )
    await _settle(hass, freezer)
    heard = _ticks(hass)

    devices.async_update_child_device(socket.id, area_id=energy_home["Bathroom"])
    await _settle(hass, freezer)
    devices.async_update_child_device(socket.id, area_id=None)
    await _settle(hass, freezer)
    devices.async_update_device(strip.id, area_id=energy_home["Laundry"])
    await _settle(hass, freezer)

    assert ["energy" in changed for changed, _areas in heard] == [True] * 3


async def test_a_child_device_that_measures_nothing_moves(
    hass: HomeAssistant,
    energy_home: dict[str, str],
    freezer: FrozenDateTimeFactory,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Test a child device moving: it has no connections, so no twins to find."""
    devices = dr.async_get(hass)
    entry_id = hass.config_entries.async_entries("test")[0].entry_id
    hub = devices.async_get_or_create(
        config_entry_id=entry_id, identifiers={("test", "hub")}, name="Hub"
    )
    button = devices.async_get_or_create_child(
        config_entry_id=entry_id,
        identifiers={("test", "button")},
        parent_device_id=hub.id,
    )
    await async_get_xray_energy(hass).async_map()
    heard = _ticks(hass)

    devices.async_update_child_device(button.id, area_id=energy_home["Bathroom"])
    await _settle(hass, freezer)

    assert "Error running job" not in caplog.text
    assert all("energy" not in changed for changed, _areas in heard)


async def test_tick_names_the_room_left_between_asks(
    hass: HomeAssistant, energy_home: dict[str, str], freezer: FrozenDateTimeFactory
) -> None:
    """Test a device moved twice before the next ask names the room in between."""
    devices = dr.async_get(hass)
    await async_get_xray_energy(hass).async_map()
    heard = _ticks(hass)

    devices.async_update_device(energy_home["Desk"], area_id=energy_home["Bathroom"])
    await _settle(hass, freezer)
    devices.async_update_device(energy_home["Desk"], area_id=energy_home["Laundry"])
    await _settle(hass, freezer)

    assert energy_home["Bathroom"] in heard[-1][1]


async def test_tick_when_a_new_twin_lets_go_again(
    hass: HomeAssistant, energy_home: dict[str, str], freezer: FrozenDateTimeFactory
) -> None:
    """Test a new twin that loses its address again, before the next ask, ticks."""
    devices = dr.async_get(hass)
    attic = ar.async_get(hass).async_create("Attic")
    mac = (dr.CONNECTION_NETWORK_MAC, "aa:bb:cc:dd:ee:ff")
    devices.async_update_device(energy_home["Plug"], new_connections={mac})
    await async_get_xray_energy(hass).async_map()
    router = MockConfigEntry(domain="router")
    router.add_to_hass(hass)
    client = devices.async_get_or_create(
        config_entry_id=router.entry_id,
        identifiers={("router", "client")},
        connections={mac},
        name="Router client",
    )
    devices.async_update_device(client.id, area_id=attic.id)
    await _settle(hass, freezer)
    heard = _ticks(hass)

    devices.async_update_device(client.id, new_connections=set())
    await _settle(hass, freezer)

    assert any("energy" in changed for changed, _areas in heard)


async def test_tick_when_the_device_of_a_disabled_meter_moves(
    hass: HomeAssistant, energy_home: dict[str, str], freezer: FrozenDateTimeFactory
) -> None:
    """Test a meter whose sensor is disabled still moves with its device.

    The heater's energy sensor is disabled: it measures nothing, but the
    energy settings still count its meter in the heater's room.
    """
    er.async_get(hass).async_update_entity(
        "sensor.heater_energy", disabled_by=er.RegistryEntryDisabler.USER
    )
    await async_get_xray_energy(hass).async_map()
    heard = _ticks(hass)

    dr.async_get(hass).async_update_device(
        energy_home["Heater"], area_id=energy_home["Bathroom"]
    )
    await _settle(hass, freezer)

    assert any("energy" in changed for changed, _areas in heard)


async def test_a_power_sensor_by_customize(
    hass: HomeAssistant, energy_home: dict[str, str]
) -> None:
    """Test a sensor made a power sensor in YAML, by customize, measures power.

    Its registry entry says nothing; its state does, like the energy
    dashboard reads it.
    """
    entry = er.async_get(hass).async_get_or_create(
        "sensor",
        "test",
        "customized",
        suggested_object_id="customized",
        device_id=energy_home["Desk"],
    )
    hass.states.async_set(
        entry.entity_id, "25", {"device_class": "power", "unit_of_measurement": "W"}
    )

    energy = await async_get_xray_energy(hass).async_map()

    assert energy.sensors[entry.entity_id].kind == "power"


async def test_tick_when_a_power_sensor_by_customize_moves(
    hass: HomeAssistant, energy_home: dict[str, str], freezer: FrozenDateTimeFactory
) -> None:
    """Test a sensor that is power only by its state ticks when it moves.

    It came after the last ask, with no device class in the registry.
    """
    registry = er.async_get(hass)
    await async_get_xray_energy(hass).async_map()
    entry = registry.async_get_or_create(
        "sensor", "test", "customized", suggested_object_id="customized"
    )
    hass.states.async_set(
        entry.entity_id, "25", {"device_class": "power", "unit_of_measurement": "W"}
    )
    await _settle(hass, freezer)
    heard = _ticks(hass)

    registry.async_update_entity(
        entry.entity_id, name="Customized", area_id=energy_home["Bathroom"]
    )
    await _settle(hass, freezer)

    assert any("energy" in changed for changed, _areas in heard)


async def test_a_source_placed_by_its_energy(
    hass: HomeAssistant, energy_home: dict[str, str]
) -> None:
    """Test a source whose power sensor is on no device: its energy says where."""
    grid = {**PREFERENCES["energy_sources"][0], "stat_rate": YAML_POWER}
    await async_set_energy_settings(hass, {**PREFERENCES, "energy_sources": [grid]})

    energy = await async_get_xray_energy(hass).async_map()

    assert energy.sources[0].device_id == energy_home["Grid meter"]
    assert energy.sources[0].area_id == energy_home["Meter cupboard"]


async def test_tick_when_a_new_power_sensor_goes_again(
    hass: HomeAssistant, energy_home: dict[str, str], freezer: FrozenDateTimeFactory
) -> None:
    """Test a power sensor that came and went between two asks ticks twice."""
    _ = energy_home
    registry = er.async_get(hass)
    await async_get_xray_energy(hass).async_map()
    heard = _ticks(hass)

    lamp = registry.async_get_or_create(
        "sensor", "test", "lamp_power", original_device_class="power"
    )
    await _settle(hass, freezer)
    registry.async_remove(lamp.entity_id)
    await _settle(hass, freezer)

    assert ["energy" in changed for changed, _areas in heard] == [True, True]


@pytest.mark.usefixtures("home")
async def test_a_meter_twice_in_the_settings(hass: HomeAssistant) -> None:
    """Test a meter named twice counts as the first, for its parts too.

    The first time without power, the second with: the kitchen group has no
    power now, so the dishwasher is not part of it now.
    """
    group = {"stat_consumption": "sensor.kitchen_group_energy"}
    await async_set_energy_settings(
        hass,
        {
            **PREFERENCES,
            "device_consumption": [group, *PREFERENCES["device_consumption"]],
        },
    )

    energy = await async_get_xray_energy(hass).async_map()

    assert energy.meters["sensor.kitchen_group_energy"].power is None
    assert energy.meters["sensor.dishwasher_energy"].part_of_now is None
    assert (
        energy.meters["sensor.dishwasher_energy"].part_of_today
        == "sensor.kitchen_group_energy"
    )


async def test_power_measured_for_a_source_by_two_sensors(
    hass: HomeAssistant, energy_home: dict[str, str]
) -> None:
    """Test the sensors behind a source's power are the source's, not a device's.

    With a sensor per direction, or one the other way round, the energy
    settings name a power sensor the energy integration makes. The user's
    own sensors are in `power_config`.
    """
    entities = er.async_get(hass)
    for object_id in ("grid_power_in", "grid_power_out"):
        entities.async_get_or_create(
            "sensor",
            "test",
            object_id,
            suggested_object_id=object_id,
            device_id=energy_home["Grid meter"],
            original_device_class="power",
        )
    grid = {
        **PREFERENCES["energy_sources"][0],
        "stat_rate": "sensor.energy_grid_power",
        "power_config": {
            "stat_rate_from": "sensor.grid_power_in",
            "stat_rate_to": "sensor.grid_power_out",
        },
    }
    await async_set_energy_settings(hass, {**PREFERENCES, "energy_sources": [grid]})

    energy = await async_get_xray_energy(hass).async_map()

    assert energy.sensors["sensor.grid_power_in"].source
    assert energy.sensors["sensor.grid_power_out"].source
    assert energy.sources[0].device_id == energy_home["Grid meter"]


@pytest.mark.usefixtures("home")
async def test_a_part_steps_over_a_meter_without_power(hass: HomeAssistant) -> None:
    """Test a part counts inside the nearest meter up that has power, right now.

    The way the energy dashboard walks up. Today every meter has energy, so
    it counts inside the meter right above it.
    """
    await async_set_energy_settings(
        hass,
        {
            "energy_sources": [],
            "device_consumption": [
                {
                    "stat_consumption": "sensor.kitchen_group_energy",
                    "stat_rate": "sensor.kitchen_group_power",
                },
                {
                    "stat_consumption": "sensor.fridge_energy",
                    "included_in_stat": "sensor.kitchen_group_energy",
                },
                {
                    "stat_consumption": "sensor.dishwasher_energy",
                    "stat_rate": "sensor.dishwasher_power",
                    "included_in_stat": "sensor.fridge_energy",
                },
            ],
        },
    )
    energy = await async_get_xray_energy(hass).async_map()
    dishwasher = energy.meters["sensor.dishwasher_energy"]

    assert dishwasher.part_of_now == "sensor.kitchen_group_energy"
    assert dishwasher.part_of_today == "sensor.fridge_energy"
    assert energy_answer(energy)["meters"][0]["minus_now"] == [
        "sensor.dishwasher_power"
    ]


@pytest.mark.usefixtures("home")
async def test_meters_that_name_each_other(hass: HomeAssistant) -> None:
    """Test two meters that are part of each other: each counts on its own.

    Only a hand-edited file makes that, and nothing goes round forever.
    """
    await async_set_energy_settings(
        hass,
        {
            "energy_sources": [],
            "device_consumption": [
                {
                    "stat_consumption": "sensor.kitchen_group_energy",
                    "stat_rate": "sensor.kitchen_group_power",
                    "included_in_stat": "sensor.dishwasher_energy",
                },
                {
                    "stat_consumption": "sensor.dishwasher_energy",
                    "stat_rate": "sensor.dishwasher_power",
                    "included_in_stat": "sensor.kitchen_group_energy",
                },
            ],
        },
    )
    energy = await async_get_xray_energy(hass).async_map()

    for meter in energy.meters.values():
        assert meter.part_of_now is None
        assert meter.part_of_today is None
    placed = async_power_now(hass, energy).placed
    assert placed.total.value == _rooms_total(placed)
