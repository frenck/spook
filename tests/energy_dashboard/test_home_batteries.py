"""Tests for which batteries are home batteries.

A home battery is run down on purpose, so Spook never calls it low. Which
ones those are comes from the energy settings, read once, and again when
they are saved. And from what the devices themselves measure.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

import pytest

from homeassistant.components.energy.data import async_get_manager
from homeassistant.const import EVENT_COMPONENT_LOADED, EntityCategory
from homeassistant.helpers import device_registry as dr, entity_registry as er
from pytest_homeassistant.common import MockConfigEntry

from custom_components.spook.energy_dashboard.home_batteries import (
    SIGNAL_HOME_BATTERIES_CHANGED,
    async_home_batteries,
    async_home_battery_devices,
    async_setup_home_batteries,
    home_battery_names,
)
from tests.battery_device_helpers import (
    HELIOS,
    SOLIS,
    BatteryDeviceParts,
    add_battery_device,
)
from tests.dispatcher_helpers import listen
from tests.energy_settings_helpers import async_save_energy, checked_sources

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


def _device(hass: HomeAssistant, name: str) -> str:
    """Add a device, and return its ID."""
    entry = MockConfigEntry(domain="inverter")
    entry.add_to_hass(hass)
    return (
        dr.async_get(hass)
        .async_get_or_create(
            config_entry_id=entry.entry_id, identifiers={("inverter", name)}
        )
        .id
    )


def _meter(hass: HomeAssistant, device_id: str) -> str:
    """Add an energy meter to a device, and return its entity ID."""
    return (
        er.async_get(hass)
        .async_get_or_create(
            "sensor", "inverter", f"{device_id}-meter", device_id=device_id
        )
        .entity_id
    )


def test_every_name_of_a_battery_counts() -> None:
    """Test the meters, the power, the charge and the capacity all count.

    Checked against Home Assistant's own schema, so a battery here is one it
    takes. Only batteries: a solar source is no home battery.
    """
    battery = {
        "type": "battery",
        "stat_energy_from": "sensor.out",
        "stat_energy_to": "sensor.in",
        "power_config": {"stat_rate": "sensor.power"},
        "stat_soc": "sensor.charge",
        "entity_capacity": "sensor.capacity",
    }
    solar = {"type": "solar", "stat_energy_from": "sensor.solar"}
    preferences = {"energy_sources": checked_sources([battery, solar])}

    assert home_battery_names(preferences) == {
        "sensor.out",
        "sensor.in",
        "sensor.power",
        "sensor.charge",
        "sensor.capacity",
    }


def test_no_energy_settings_no_home_batteries() -> None:
    """Test energy settings without sources name no home battery."""
    assert home_battery_names({}) == frozenset()


async def test_without_the_energy_dashboard_there_are_none(
    hass: HomeAssistant,
) -> None:
    """Test nothing is a home battery while the energy integration is not loaded."""
    stop = await async_setup_home_batteries(hass)

    assert async_home_battery_devices(hass) == frozenset()
    assert async_home_batteries(hass) == {"devices": [], "entities": []}
    stop()


async def test_the_device_of_a_meter_is_the_home_battery(
    hass: HomeAssistant,
) -> None:
    """Test the device of what the energy settings name is a home battery.

    A statistic an integration imports has no device, and names none.
    """
    device_id = _device(hass, "inverter")
    meter = _meter(hass, device_id)
    hass.config.components.add("energy")
    await async_save_energy(
        await async_get_manager(hass),
        {
            "energy_sources": [
                {
                    "type": "battery",
                    "stat_energy_from": meter,
                    "stat_energy_to": "inverter:imported",
                }
            ]
        },
    )

    stop = await async_setup_home_batteries(hass)

    assert async_home_battery_devices(hass) == {device_id}
    assert async_home_batteries(hass) == {
        "devices": [device_id],
        "entities": sorted([meter, "inverter:imported"]),
    }
    stop()


async def test_saving_the_energy_settings_reads_them_again(
    hass: HomeAssistant,
) -> None:
    """Test a battery added to or taken out of the energy dashboard is heard.

    Said once per change, and not when the batteries stay the same.
    """
    first_device = _device(hass, "first")
    second_device = _device(hass, "second")
    first = _meter(hass, first_device)
    second = _meter(hass, second_device)
    hass.config.components.add("energy")
    manager = await async_get_manager(hass)
    stop = await async_setup_home_batteries(hass)

    # What was heard, at each change.
    heard: list[frozenset[str]] = []
    listen(
        hass,
        SIGNAL_HOME_BATTERIES_CHANGED,
        lambda: heard.append(async_home_battery_devices(hass)),
    )

    async def _batteries(*meters: str) -> None:
        await async_save_energy(
            manager,
            {
                "energy_sources": [
                    {"type": "battery", "stat_energy_from": meter} for meter in meters
                ]
            },
        )
        await hass.async_block_till_done()

    await _batteries(first)
    await _batteries(first, second)
    await _batteries(first, second)
    await _batteries()

    assert heard == [
        {first_device},
        {first_device, second_device},
        frozenset(),
    ]

    stop()


async def test_stopping_forgets_them(hass: HomeAssistant) -> None:
    """Test a Spook that unloads no longer reads, or knows, home batteries."""
    device_id = _device(hass, "inverter")
    meter = _meter(hass, device_id)
    hass.config.components.add("energy")
    manager = await async_get_manager(hass)
    await async_save_energy(
        manager, {"energy_sources": [{"type": "battery", "stat_energy_from": meter}]}
    )
    stop = await async_setup_home_batteries(hass)
    assert async_home_battery_devices(hass) == {device_id}

    stop()
    assert async_home_battery_devices(hass) == frozenset()

    await async_save_energy(
        manager, {"energy_sources": [{"type": "battery", "stat_energy_from": meter}]}
    )
    await hass.async_block_till_done()
    assert async_home_battery_devices(hass) == frozenset()


async def test_a_meter_that_moves_or_comes_later_is_followed(
    hass: HomeAssistant,
) -> None:
    """Test the devices follow the entity registry, not only the energy settings.

    A meter named before it is registered counts once it is, and one moved to
    another device takes the home battery along.
    """
    first = _device(hass, "first")
    second = _device(hass, "second")
    meter = "sensor.inverter_first_meter"
    hass.config.components.add("energy")
    await async_save_energy(
        await async_get_manager(hass),
        {"energy_sources": [{"type": "battery", "stat_energy_from": meter}]},
    )
    stop = await async_setup_home_batteries(hass)
    assert async_home_battery_devices(hass) == frozenset()

    heard: list[frozenset[str]] = []
    listen(
        hass,
        SIGNAL_HOME_BATTERIES_CHANGED,
        lambda: heard.append(async_home_battery_devices(hass)),
    )

    registry = er.async_get(hass)
    registry.async_get_or_create(
        "sensor",
        "inverter",
        "first-meter",
        device_id=first,
        suggested_object_id="inverter_first_meter",
    )
    await hass.async_block_till_done()

    registry.async_update_entity(meter, device_id=second)
    await hass.async_block_till_done()

    # Somebody else's entity changing is not heard.
    _meter(hass, first)
    await hass.async_block_till_done()

    assert heard == [{first}, {second}]
    stop()


async def test_energy_loading_after_spook_is_read(hass: HomeAssistant) -> None:
    """Test home batteries are read once the energy integration loads later."""
    device_id = _device(hass, "inverter")
    meter = _meter(hass, device_id)
    stop = await async_setup_home_batteries(hass)
    assert async_home_battery_devices(hass) == frozenset()

    manager = await async_get_manager(hass)
    await async_save_energy(
        manager, {"energy_sources": [{"type": "battery", "stat_energy_from": meter}]}
    )
    hass.config.components.add("energy")
    hass.bus.async_fire(EVENT_COMPONENT_LOADED, {"component": "energy"})
    await hass.async_block_till_done()

    assert async_home_battery_devices(hass) == {device_id}

    # And followed from then on.
    await async_save_energy(manager, {"energy_sources": []})
    await hass.async_block_till_done()
    assert async_home_battery_devices(hass) == frozenset()
    stop()


# What the integrations in Home Assistant, and popular custom ones, register
# for one device with a battery. By what makes it a home battery.
_HOME_BATTERIES = {
    # Stored energy.
    "powerwall": BatteryDeviceParts(
        "powerwall",
        {"PW1_charge": "5"},
        {"PW1_battery_remaining": "energy_storage"},
    ),
    "bms_ble": BatteryDeviceParts(
        "bms_ble",
        {"bms_ble-aa:bb-battery_level": "5"},
        {"bms_ble-aa:bb-cycle_energy": "energy_storage"},
    ),
    # The power or the energy of a battery, by what the integration calls it.
    "solis_modbus": SOLIS,
    "marstek_modbus": BatteryDeviceParts(
        "marstek_modbus",
        {"01JMARSTEK_battery_soc": "5"},
        {"01JMARSTEK_battery_power": "power"},
    ),
    "sunsynk": BatteryDeviceParts(
        "sunsynk",
        {"123_battery_state_of_charge": "5"},
        {"123_battery_power": "power"},
    ),
    "kostal_plenticore": BatteryDeviceParts(
        "kostal_plenticore",
        {"abc_devices:local:battery_SoC": "5"},
        {"abc_devices:local_HomeBat_P": "power"},
    ),
    "growatt_server": BatteryDeviceParts(
        "growatt_server",
        {"ABC-storage_battery_percentage": "5"},
        {"ABC-storage_discharge_today": "energy"},
    ),
    "goodwe by translation key": BatteryDeviceParts(
        "goodwe",
        {"1": "5"},
        {"2": "power"},
        translation_keys={"2": "battery_power"},
    ),
    # Packs of an inverter, in a category of their own.
    "indevolt": BatteryDeviceParts(
        "indevolt",
        {"SN_1_soc": "5", "SN_2_soc": "0"},
        {"SN_battery_power": "power"},
        category=EntityCategory.DIAGNOSTIC,
    ),
    # A state of charge, next to power the integration just calls power.
    "homewizard": BatteryDeviceParts(
        "homewizard",
        {"HWE-BAT_5c2f_state_of_charge_pct": "5"},
        {"HWE-BAT_5c2f_active_power_w": "power"},
    ),
    "goalzero": BatteryDeviceParts(
        "goalzero", {"1234/socPercent": "5"}, {"1234/wattsOut": "power"}
    ),
    "written as SoC": BatteryDeviceParts(
        "test", {"1234_battery_SoC": "5"}, {"1234_active_power": "power"}
    ),
    "tibber": BatteryDeviceParts(
        "tibber", {"1234_storage.stateOfCharge": "5"}, {"1234_x": "current"}
    ),
    # No battery at all, and its level is not one of its own either.
    "helios_forecast": HELIOS,
}

# And what runs on a battery that wants replacing, or a charge, while it
# measures power or energy too.
_NO_HOME_BATTERIES = {
    "iometer": BatteryDeviceParts(
        "iometer",
        {"1234_battery_level": "5"},
        {
            "1234_power": "power",
            "1234_total_consumption": "energy",
            "1234_total_production": "energy",
        },
    ),
    "powersensor_au": BatteryDeviceParts(
        "powersensor_au",
        {"mac_battery_level": "5"},
        {"mac_power": "power", "mac_total_energy": "energy"},
    ),
    "tibber_local": BatteryDeviceParts(
        "tibber_local",
        {"tibber_local_estimated_battery": "5"},
        {"tibber_local_0100100700ff": "power"},
        category=EntityCategory.DIAGNOSTIC,
    ),
    "accumulated": BatteryDeviceParts(
        "mqtt",
        {"0x01_battery_zigbee2mqtt": "5"},
        {"0x01_accumulated_consumption_zigbee2mqtt": "energy"},
        category=EntityCategory.DIAGNOSTIC,
    ),
    "battery voltage": BatteryDeviceParts(
        "zha",
        {"00:11-1-1": "5"},
        {"00:11-1-battery_voltage": "voltage"},
        category=EntityCategory.DIAGNOSTIC,
    ),
    "sockets": BatteryDeviceParts(
        "test", {"1_sockets_battery": "5"}, {"1_sockets_power": "power"}
    ),
    "a plain remote": BatteryDeviceParts("hue", {"1_battery": "5"}),
}


@pytest.mark.parametrize("parts", _HOME_BATTERIES.values(), ids=_HOME_BATTERIES)
async def test_a_home_battery_by_what_it_measures(
    hass: HomeAssistant, parts: BatteryDeviceParts
) -> None:
    """Test a device is a home battery by what it measures, not in any dashboard."""
    device_id = add_battery_device(hass, parts)

    stop = await async_setup_home_batteries(hass)

    assert async_home_battery_devices(hass) == {device_id}
    assert async_home_batteries(hass) == {"devices": [device_id], "entities": []}
    stop()


@pytest.mark.parametrize("parts", _NO_HOME_BATTERIES.values(), ids=_NO_HOME_BATTERIES)
async def test_a_meter_on_a_battery_is_no_home_battery(
    hass: HomeAssistant, parts: BatteryDeviceParts
) -> None:
    """Test a device that only runs on a battery can still run low."""
    add_battery_device(hass, parts)

    stop = await async_setup_home_batteries(hass)

    assert async_home_battery_devices(hass) == frozenset()
    stop()


async def test_a_binary_power_sensor_measures_nothing(hass: HomeAssistant) -> None:
    """Test a sensor that says there is power, like a plug for charging, is no power."""
    device_id = add_battery_device(hass, _NO_HOME_BATTERIES["a plain remote"])
    er.async_get(hass).async_get_or_create(
        "binary_sensor",
        "shelly",
        "battery_external_power",
        device_id=device_id,
        original_device_class="power",
    )

    stop = await async_setup_home_batteries(hass)

    assert async_home_battery_devices(hass) == frozenset()
    stop()


async def test_what_a_device_measures_is_followed(hass: HomeAssistant) -> None:
    """Test a home battery that comes, changes, moves or goes is heard at once."""
    stop = await async_setup_home_batteries(hass)
    heard: list[frozenset[str]] = []
    listen(
        hass,
        SIGNAL_HOME_BATTERIES_CHANGED,
        lambda: heard.append(async_home_battery_devices(hass)),
    )
    registry = er.async_get(hass)

    inverter = add_battery_device(hass, _HOME_BATTERIES["sunsynk"])
    remote = add_battery_device(hass, _NO_HOME_BATTERIES["a plain remote"])
    await hass.async_block_till_done()
    assert heard == [{inverter}]

    power = registry.async_get_entity_id(
        "sensor", "sunsynk", "device-123_battery_power"
    )
    assert power is not None

    # Somebody makes another device class of it, and back.
    registry.async_update_entity(power, device_class="frequency")
    await hass.async_block_till_done()
    registry.async_update_entity(power, device_class=None)
    await hass.async_block_till_done()
    assert heard[1:] == [frozenset(), {inverter}]

    registry.async_update_entity(power, device_id=remote)
    await hass.async_block_till_done()
    assert heard[3:] == [{remote}]

    registry.async_remove(power)
    await hass.async_block_till_done()
    assert heard[4:] == [frozenset()]

    stop()
    add_battery_device(hass, SOLIS)
    await hass.async_block_till_done()
    assert async_home_battery_devices(hass) == frozenset()


async def test_a_disabled_power_sensor_still_says_what_it_is(
    hass: HomeAssistant,
) -> None:
    """Test a home battery is one too with its power sensor switched off."""
    device_id = add_battery_device(hass, _HOME_BATTERIES["sunsynk"])
    registry = er.async_get(hass)
    power = registry.async_get_entity_id(
        "sensor", "sunsynk", "device-123_battery_power"
    )
    assert power is not None
    registry.async_update_entity(power, disabled_by=er.RegistryEntryDisabler.USER)

    stop = await async_setup_home_batteries(hass)

    assert async_home_battery_devices(hass) == {device_id}
    stop()
