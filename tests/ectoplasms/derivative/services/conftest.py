"""Derivative sensors, made the way the helpers page makes them.

Home Assistant's own derivative integration, with integration entries of
the test's own, on a power the test sets.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry

from homeassistant.core import Context
from homeassistant.helpers.translation import async_get_translations

from custom_components.spook.const import DOMAIN
from custom_components.spook.ectoplasms.derivative.services import set_time_window
import pytest

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

DERIVATIVE = "derivative"
POWER = "sensor.house_power"
POWER_CHANGE = "sensor.house_power_change"
WATT = {"unit_of_measurement": "W"}

# What the options dialog stores: numbers as floats, the time window as the
# hours, minutes and seconds of its duration field.
POWER_CHANGE_OPTIONS = {
    "name": "House power change",
    "source": POWER,
    "round": 2.0,
    "time_window": {"hours": 0, "minutes": 10, "seconds": 0},
    "unit_time": "min",
}


async def async_add_derivative(
    hass: HomeAssistant, options: dict[str, Any]
) -> MockConfigEntry:
    """Set up a derivative sensor with these options."""
    entry = MockConfigEntry(
        domain=DERIVATIVE, title=options["name"], minor_version=4, options=options
    )
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    return entry


async def async_set_up(hass: HomeAssistant) -> MockConfigEntry:
    """Set up the change of the power of the house, at 100 W.

    Its entity is `sensor.house_power_change`. With the derivative set up,
    Spook's action is too.
    """
    hass.states.async_set(POWER, "100", WATT)
    entry = await async_add_derivative(hass, POWER_CHANGE_OPTIONS)

    # A message is read from the translations of what is loaded, so Spook
    # counts as loaded, as it is when its actions are there.
    hass.config.components.add(DOMAIN)
    await async_get_translations(hass, "en", "exceptions", {DOMAIN})

    assert set_time_window.SpookService(hass).async_register()
    return entry


@pytest.fixture
async def power_change(hass: HomeAssistant) -> MockConfigEntry:
    """Return the change of the power of the house, with Spook's action."""
    return await async_set_up(hass)


async def async_set_time_window(
    hass: HomeAssistant, user: MockUser, **data: Any
) -> None:
    """Call derivative.set_time_window as this user."""
    await hass.services.async_call(
        DERIVATIVE,
        "set_time_window",
        data,
        blocking=True,
        context=Context(user_id=user.id),
    )
    await hass.async_block_till_done()
