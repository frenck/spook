"""Shared devices for testing which batteries Spook calls low.

The way real integrations register them: the unique IDs, the device classes
and the categories are theirs. Registered from what somebody reported, or
from the code of the integration.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import TYPE_CHECKING

from homeassistant.const import PERCENTAGE, EntityCategory
from homeassistant.helpers import device_registry as dr, entity_registry as er
from pytest_homeassistant.common import MockConfigEntry

from custom_components.spook.issues.exclusions import async_setup_exclusions
from custom_components.spook.repairs import SpookRepairManager

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

#: What the Solis inverter of #3179 says, by the integration `solis_modbus`:
#: two batteries, the two together, and limits that are no level at all.
SOLIS_LEVELS = {
    "battery_soc": "81",
    "battery2_soc": "81",
    "battery_combined_soc": "81",
    "overdischarge_soc": "11",
    "force_charge_soc_mirror": "10",
    "dispatch_soc_lower_limit": "0",
    "dispatch_soc_upper_limit": "100",
    "dispatch_battery_reserve_soc": "0",
}


@dataclass(slots=True)
class BatteryDeviceParts:
    """What an integration registers for one device."""

    platform: str
    #: The battery levels, by unique ID, with their state.
    levels: dict[str, str]
    #: The other sensors, by unique ID, with their device class.
    sensors: dict[str, str] = field(default_factory=dict)
    category: EntityCategory | None = None
    #: The translation key of a sensor, for the ones that have one.
    translation_keys: dict[str, str] = field(default_factory=dict)


SOLIS = BatteryDeviceParts(
    "solis_modbus",
    {f"solis_modbus_inverter_{key}": level for key, level in SOLIS_LEVELS.items()},
    {
        "solis_modbus_inverter_battery_power": "power",
        "solis_modbus_active_power": "power",
        "solis_modbus_energy_today": "energy",
    },
)

#: The forecast of #3181. It has no battery at all, and no battery power
#: either: it forecasts the power and the energy of the sun.
HELIOS = BatteryDeviceParts(
    "helios_forecast",
    {"01JHELIOS_battery_max_soc": "15"},
    {"01JHELIOS_power_now": "power", "01JHELIOS_energy_today": "energy"},
)


def add_battery_device(
    hass: HomeAssistant, parts: BatteryDeviceParts, name: str = "device"
) -> str:
    """Register a device with its sensors, and return its ID.

    The names are Dutch on purpose: nothing may be read from an English name.
    """
    entry = MockConfigEntry(domain=parts.platform)
    entry.add_to_hass(hass)
    device_id = (
        dr.async_get(hass)
        .async_get_or_create(
            config_entry_id=entry.entry_id,
            identifiers={(parts.platform, name)},
            name=name,
        )
        .id
    )

    registry = er.async_get(hass)
    for unique_id, device_class in parts.sensors.items():
        registry.async_get_or_create(
            "sensor",
            parts.platform,
            f"{name}-{unique_id}",
            config_entry=entry,
            device_id=device_id,
            original_device_class=device_class,
            original_name="Meting",
            translation_key=parts.translation_keys.get(unique_id),
        )

    for unique_id, level in parts.levels.items():
        entity = registry.async_get_or_create(
            "sensor",
            parts.platform,
            f"{name}-{unique_id}",
            config_entry=entry,
            device_id=device_id,
            original_device_class="battery",
            original_name="Niveau",
            unit_of_measurement=PERCENTAGE,
            entity_category=parts.category,
            translation_key=parts.translation_keys.get(unique_id),
        )
        hass.states.async_set(
            entity.entity_id,
            level,
            {"device_class": "battery", "unit_of_measurement": PERCENTAGE},
        )

    return device_id


async def async_follow_exclusions(hass: HomeAssistant) -> None:
    """Follow Spook's skip list and label, the way Spook does."""
    await async_setup_exclusions(hass, SpookRepairManager(hass))
