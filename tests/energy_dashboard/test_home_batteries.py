"""Tests for which batteries are home batteries: the energy dashboard's.

A home battery is run down on purpose, so Spook never calls it low. Which
ones those are comes from the energy settings, read once, and again when
they are saved.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components.energy.data import (
    ENERGY_SOURCE_SCHEMA,
    async_get_manager,
)
from homeassistant.const import EVENT_COMPONENT_LOADED
from homeassistant.helpers import device_registry as dr, entity_registry as er
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from pytest_homeassistant.common import MockConfigEntry

from custom_components.spook.energy_dashboard.home_batteries import (
    SIGNAL_HOME_BATTERIES_CHANGED,
    async_home_batteries,
    async_home_battery_devices,
    async_setup_home_batteries,
    home_battery_names,
)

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
    preferences = {"energy_sources": ENERGY_SOURCE_SCHEMA([battery, solar])}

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
    await (await async_get_manager(hass)).async_update(
        {
            "energy_sources": [
                {
                    "type": "battery",
                    "stat_energy_from": meter,
                    "stat_energy_to": "inverter:imported",
                }
            ]
        }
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
    async_dispatcher_connect(
        hass,
        SIGNAL_HOME_BATTERIES_CHANGED,
        lambda: heard.append(async_home_battery_devices(hass)),
    )

    async def _batteries(*meters: str) -> None:
        await manager.async_update(
            {
                "energy_sources": [
                    {"type": "battery", "stat_energy_from": meter} for meter in meters
                ]
            }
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
    await manager.async_update(
        {"energy_sources": [{"type": "battery", "stat_energy_from": meter}]}
    )
    stop = await async_setup_home_batteries(hass)
    assert async_home_battery_devices(hass) == {device_id}

    stop()
    assert async_home_battery_devices(hass) == frozenset()

    await manager.async_update(
        {"energy_sources": [{"type": "battery", "stat_energy_from": meter}]}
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
    await (await async_get_manager(hass)).async_update(
        {"energy_sources": [{"type": "battery", "stat_energy_from": meter}]}
    )
    stop = await async_setup_home_batteries(hass)
    assert async_home_battery_devices(hass) == frozenset()

    heard: list[frozenset[str]] = []
    async_dispatcher_connect(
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
    await manager.async_update(
        {"energy_sources": [{"type": "battery", "stat_energy_from": meter}]}
    )
    hass.config.components.add("energy")
    hass.bus.async_fire(EVENT_COMPONENT_LOADED, {"component": "energy"})
    await hass.async_block_till_done()

    assert async_home_battery_devices(hass) == {device_id}

    # And followed from then on.
    await manager.async_update({"energy_sources": []})
    await hass.async_block_till_done()
    assert async_home_battery_devices(hass) == frozenset()
    stop()
