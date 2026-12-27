"""Shared helper for testing what Spook leaves a home battery out of."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components.energy.data import async_get_manager
from homeassistant.helpers import entity_registry as er

from custom_components.spook.energy_dashboard.home_batteries import (
    async_setup_home_batteries,
)
from tests.energy_settings_helpers import async_save_energy

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


async def async_make_home_battery(hass: HomeAssistant, device_id: str) -> str:
    """Put a device in the energy dashboard as a battery, and return its meter.

    The way somebody does it: by its energy meter, not its battery level.
    Spook reads the energy settings the way it does when it sets up. The
    device has to be in the device registry.
    """
    meter = (
        er.async_get(hass)
        .async_get_or_create(
            "sensor", "home_battery", f"{device_id}-energy", device_id=device_id
        )
        .entity_id
    )

    hass.config.components.add("energy")
    manager = await async_get_manager(hass)
    await async_save_energy(
        manager,
        {
            "energy_sources": [
                {"type": "battery", "stat_energy_from": meter, "stat_energy_to": meter}
            ]
        },
    )
    await async_setup_home_batteries(hass)
    return meter
