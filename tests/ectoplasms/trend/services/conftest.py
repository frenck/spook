"""Trend helpers, made the way the helpers page makes them.

Home Assistant's own trend integration, with integration entries of the
test's own, on a temperature the test sets.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry

from homeassistant.core import Context
from homeassistant.helpers.translation import async_get_translations

from custom_components.spook.const import DOMAIN
from custom_components.spook.ectoplasms.trend.services import set_sampling
import pytest

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

TREND = "trend"
TEMPERATURE = "sensor.living_room_temperature"
WARMING_UP = "binary_sensor.warming_up"

# What the options dialog stores, once somebody saved it: numbers as floats.
WARMING_UP_OPTIONS = {
    "name": "Warming up",
    "entity_id": TEMPERATURE,
    "invert": False,
    "max_samples": 10.0,
    "min_samples": 2.0,
    "min_gradient": 0.0,
    "sample_duration": 0.0,
}


async def async_add_trend(
    hass: HomeAssistant, options: dict[str, Any]
) -> MockConfigEntry:
    """Set up a trend helper with these options."""
    entry = MockConfigEntry(
        domain=TREND, title=options["name"], minor_version=2, options=options
    )
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    return entry


async def async_set_up(hass: HomeAssistant) -> MockConfigEntry:
    """Set up a trend on the living room temperature, at 20 degrees.

    Its entity is `binary_sensor.warming_up`. With the trend set up,
    Spook's action is too.
    """
    hass.states.async_set(TEMPERATURE, "20")
    entry = await async_add_trend(hass, WARMING_UP_OPTIONS)

    # A message is read from the translations of what is loaded, so Spook
    # counts as loaded, as it is when its actions are there.
    hass.config.components.add(DOMAIN)
    await async_get_translations(hass, "en", "exceptions", {DOMAIN})

    assert set_sampling.SpookService(hass).async_register()
    return entry


@pytest.fixture
async def warming_up(hass: HomeAssistant) -> MockConfigEntry:
    """Return the trend on the living room temperature, with Spook's action."""
    return await async_set_up(hass)


async def async_set_sampling(hass: HomeAssistant, user: MockUser, **data: Any) -> None:
    """Call trend.set_sampling as this user."""
    await hass.services.async_call(
        TREND,
        "set_sampling",
        data,
        blocking=True,
        context=Context(user_id=user.id),
    )
    await hass.async_block_till_done()
