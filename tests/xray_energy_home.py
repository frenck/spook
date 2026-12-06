"""A home with power and energy sensors, for the tests of X-ray's energy.

Its rooms, devices and sensors the way integrations make them, and energy
settings the way the energy dashboard saves them:

- The kitchen group in the meter cupboard measures the dishwasher in the
  kitchen and the fridge in the kitchen. The fridge measures energy only.
- The washing machine in the laundry measures in kW and Wh.
- The media cabinet in the living room has two power sensors: one in the
  energy settings, one not.
- The desk in the office has two power sensors, neither in the settings.
- The heater in the office is in the settings, and has no statistics.
- A plug in no room measures power and energy, and is not in the settings.
- A power sensor from YAML has no registry entry, so no device and no room.
- The grid meter in the meter cupboard and the inverter in the office are
  sources, never part of a room.
"""

from __future__ import annotations

import copy
from typing import TYPE_CHECKING, Any, Final

from pytest_homeassistant.common import MockConfigEntry

from homeassistant.components.energy.data import async_get_manager
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

# By device name: its area, and its sensors as object ID, device class,
# state and unit. A device of None is a sensor on no device.
SENSORS: Final[dict[str, tuple[str | None, list[tuple[str, str, str, str]]]]] = {
    "Kitchen group": (
        "Meter cupboard",
        [
            ("kitchen_group_power", "power", "500", "W"),
            ("kitchen_group_energy", "energy", "100.0", "kWh"),
        ],
    ),
    "Dishwasher": (
        "Kitchen",
        [
            ("dishwasher_power", "power", "300", "W"),
            ("dishwasher_energy", "energy", "40.0", "kWh"),
        ],
    ),
    "Fridge": ("Kitchen", [("fridge_energy", "energy", "20.0", "kWh")]),
    "Washing machine": (
        "Laundry",
        [
            ("washer_power", "power", "0.6", "kW"),
            ("washer_energy", "energy", "30000", "Wh"),
        ],
    ),
    "Media cabinet": (
        "Living room",
        [
            ("media_power", "power", "40", "W"),
            ("media_energy", "energy", "5.0", "kWh"),
            ("media_power_channel_2", "power", "12", "W"),
        ],
    ),
    "Desk": (
        "Office",
        [
            ("desk_power_left", "power", "70", "W"),
            ("desk_power_right", "power", "30", "W"),
        ],
    ),
    "Heater": ("Office", [("heater_energy", "energy", "9.0", "kWh")]),
    "Plug": (
        None,
        [
            ("plug_power", "power", "15", "W"),
            ("plug_energy", "energy", "3.0", "kWh"),
        ],
    ),
    "Grid meter": (
        "Meter cupboard",
        [
            ("grid_power", "power", "800", "W"),
            ("grid_import", "energy", "1000.0", "kWh"),
            ("grid_export", "energy", "200.0", "kWh"),
        ],
    ),
    "Inverter": (
        "Office",
        [
            ("solar_power", "power", "1000", "W"),
            ("solar_energy", "energy", "500.0", "kWh"),
        ],
    ),
}

# What the home uses right now, by its energy settings: the grid and the
# sun. What the meters place: the kitchen group, the washing machine and the
# media cabinet. And what they do not.
HOME_WATTS: Final = 1800.0
PLACED_WATTS: Final = 1140.0
NOT_PLACED_WATTS: Final = 660.0

# The power and energy sensors the energy settings do not name: the plug's
# two, the desk's two, the media cabinet's second channel and the one from
# YAML.
NOT_ON_THE_DASHBOARD: Final = 6

# Areas that measure nothing.
EMPTY_AREAS: Final = ("Bathroom",)

# The power sensor from YAML, with no registry entry.
YAML_POWER: Final = "sensor.yaml_power"

PREFERENCES: Final[dict[str, Any]] = {
    "energy_sources": [
        {
            "type": "grid",
            "stat_energy_from": "sensor.grid_import",
            "stat_energy_to": "sensor.grid_export",
            "stat_cost": None,
            "entity_energy_price": None,
            "number_energy_price": None,
            "stat_compensation": None,
            "entity_energy_price_export": None,
            "number_energy_price_export": None,
            "stat_rate": "sensor.grid_power",
        },
        {
            "type": "solar",
            "stat_energy_from": "sensor.solar_energy",
            "stat_rate": "sensor.solar_power",
            "config_entry_solar_forecast": None,
        },
        # Gas is a source too, of something else.
        {
            "type": "gas",
            "stat_energy_from": "sensor.gas_meter",
            "stat_cost": None,
            "entity_energy_price": None,
            "number_energy_price": None,
        },
    ],
    "device_consumption": [
        {
            "stat_consumption": "sensor.kitchen_group_energy",
            "stat_rate": "sensor.kitchen_group_power",
            "name": "Kitchen group",
        },
        {
            "stat_consumption": "sensor.dishwasher_energy",
            "stat_rate": "sensor.dishwasher_power",
            "included_in_stat": "sensor.kitchen_group_energy",
        },
        {
            "stat_consumption": "sensor.fridge_energy",
            "included_in_stat": "sensor.kitchen_group_energy",
        },
        {
            "stat_consumption": "sensor.washer_energy",
            "stat_rate": "sensor.washer_power",
        },
        {
            "stat_consumption": "sensor.media_energy",
            "stat_rate": "sensor.media_power",
        },
        {"stat_consumption": "sensor.heater_energy"},
    ],
    "device_consumption_water": [],
    "device_consumption_gas": [],
}


def set_sensor(
    hass: HomeAssistant, entity_id: str, device_class: str, state: str, unit: str
) -> None:
    """Set the state of a sensor, the way its integration would."""
    state_class = "measurement" if device_class == "power" else "total_increasing"
    hass.states.async_set(
        entity_id,
        state,
        {
            "device_class": device_class,
            "unit_of_measurement": unit,
            "state_class": state_class,
        },
    )


def async_set_up_home(hass: HomeAssistant) -> dict[str, str]:  # pylint: disable=too-many-locals
    """Put the rooms, devices and sensors in place; return IDs by name."""
    entry = MockConfigEntry(domain="test")
    entry.add_to_hass(hass)
    areas = ar.async_get(hass)
    devices = dr.async_get(hass)
    entities = er.async_get(hass)
    ids: dict[str, str] = {}

    for name in EMPTY_AREAS:
        ids[name] = areas.async_get_or_create(name).id

    for device_name, (area_name, sensors) in SENSORS.items():
        area_id = None
        if area_name is not None:
            area_id = ids[area_name] = areas.async_get_or_create(area_name).id
        device = devices.async_get_or_create(
            config_entry_id=entry.entry_id,
            identifiers={("test", device_name)},
            name=device_name,
        )
        devices.async_update_device(device.id, area_id=area_id)
        ids[device_name] = device.id

        for object_id, device_class, state, unit in sensors:
            entities.async_get_or_create(
                "sensor",
                "test",
                object_id,
                suggested_object_id=object_id,
                config_entry=entry,
                device_id=device.id,
                original_device_class=device_class,
                capabilities={
                    "state_class": "measurement"
                    if device_class == "power"
                    else "total_increasing"
                },
            )
            set_sensor(hass, f"sensor.{object_id}", device_class, state, unit)

    set_sensor(hass, YAML_POWER, "power", "5", "W")
    return ids


def add_powercalc(
    hass: HomeAssistant, device_id: str, name: str, watts: str = "8"
) -> None:
    """Give a device PowerCalc's power and energy sensor, the way it makes them."""
    entities = er.async_get(hass)
    for kind, state, unit in (("power", watts, "W"), ("energy", "1.0", "kWh")):
        object_id = f"{name}_{kind}"
        entities.async_get_or_create(
            "sensor",
            "powercalc",
            object_id,
            suggested_object_id=object_id,
            device_id=device_id,
            original_device_class=kind,
            capabilities={
                "state_class": "measurement" if kind == "power" else "total_increasing"
            },
        )
        set_sensor(hass, f"sensor.{object_id}", kind, state, unit)


async def async_set_energy_settings(
    hass: HomeAssistant, preferences: dict[str, Any] | None = None
) -> None:
    """Save the energy settings, the way the energy dashboard does."""
    hass.config.components.add("energy")
    manager = await async_get_manager(hass)
    await manager.async_update(
        copy.deepcopy(PREFERENCES if preferences is None else preferences)  # type: ignore[arg-type]
    )
