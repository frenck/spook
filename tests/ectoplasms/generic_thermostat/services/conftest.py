"""Generic thermostats, made the way the helpers page makes them.

Home Assistant's own generic thermostat integration, with integration
entries of the test's own, on a temperature sensor and a heater the test
sets.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry

from homeassistant.core import Context
from homeassistant.helpers.translation import async_get_translations

from custom_components.spook.const import DOMAIN
from custom_components.spook.ectoplasms.generic_thermostat.services import (
    set_preset_temperature,
)
import pytest

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

GENERIC_THERMOSTAT = "generic_thermostat"
TEMPERATURE = "sensor.living_room_temperature"
HEATER = "switch.living_room_heater"

# Everything both pages of the options dialog show, filled in, so a walk
# through them that drops one is seen.
LIVING_ROOM_OPTIONS = {
    "name": "Living room",
    "ac_mode": False,
    "target_sensor": TEMPERATURE,
    "heater": HEATER,
    "cold_tolerance": 0.5,
    "hot_tolerance": 0.2,
    "min_cycle_duration": {"hours": 0, "minutes": 5, "seconds": 0},
    "min_temp": 7.0,
    "max_temp": 25.0,
    "precision": "0.5",
    "target_temp_step": "0.5",
    "away_temp": 16.0,
    "comfort_temp": 21.0,
    "sleep_temp": 18.0,
}


async def async_add_thermostat(
    hass: HomeAssistant, options: dict[str, Any]
) -> MockConfigEntry:
    """Set up a generic thermostat with these options."""
    entry = MockConfigEntry(
        domain=GENERIC_THERMOSTAT,
        title=options["name"],
        minor_version=3,
        options=options,
    )
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    return entry


async def async_set_up(hass: HomeAssistant) -> MockConfigEntry:
    """Set up the living room thermostat, at 20 degrees with the heater off.

    Its entity is `climate.living_room`, with an away, comfort and sleep
    preset. With the thermostat set up, Spook's action is too.
    """
    hass.states.async_set(TEMPERATURE, "20")
    hass.states.async_set(HEATER, "off")
    entry = await async_add_thermostat(hass, LIVING_ROOM_OPTIONS)

    # A message is read from the translations of what is loaded, so Spook
    # counts as loaded, as it is when its actions are there.
    hass.config.components.add(DOMAIN)
    await async_get_translations(hass, "en", "exceptions", {DOMAIN})

    assert set_preset_temperature.SpookService(hass).async_register()
    return entry


@pytest.fixture
async def living_room(hass: HomeAssistant) -> MockConfigEntry:
    """Return the living room thermostat, with Spook's action set up."""
    return await async_set_up(hass)


async def async_set_preset_temperature(
    hass: HomeAssistant, user: MockUser, **data: Any
) -> None:
    """Call generic_thermostat.set_preset_temperature as this user."""
    await hass.services.async_call(
        GENERIC_THERMOSTAT,
        "set_preset_temperature",
        data,
        blocking=True,
        context=Context(user_id=user.id),
    )
    await hass.async_block_till_done()
