"""Statistics helpers, made the way the helpers page makes them.

Home Assistant's own statistics integration, with integration entries of
the test's own, on a humidity the test sets.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry

from homeassistant.core import Context
from homeassistant.helpers.translation import async_get_translations

from custom_components.spook.const import DOMAIN
from custom_components.spook.ectoplasms.statistics.services import set_sampling
import pytest

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

STATISTICS = "statistics"
HUMIDITY = "sensor.bathroom_humidity"
AVERAGE = "sensor.bathroom_humidity_average"

# What the options dialog stores: numbers as floats, the maximum age as the
# hours, minutes and seconds of its duration field.
AVERAGE_OPTIONS = {
    "name": "Bathroom humidity average",
    "entity_id": HUMIDITY,
    "state_characteristic": "mean",
    "sampling_size": 20.0,
    "max_age": {"hours": 0, "minutes": 30, "seconds": 0},
    "keep_last_sample": False,
    "percentile": 50.0,
    "precision": 2.0,
}


async def async_add_statistics(
    hass: HomeAssistant, options: dict[str, Any]
) -> MockConfigEntry:
    """Set up a statistics helper with these options."""
    entry = MockConfigEntry(
        domain=STATISTICS, title=options["name"], minor_version=3, options=options
    )
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    return entry


async def async_set_up(hass: HomeAssistant) -> MockConfigEntry:
    """Set up the average of the bathroom humidity, at 50%.

    Its entity is `sensor.bathroom_humidity_average`. With the helper set
    up, Spook's action is too.
    """
    hass.states.async_set(HUMIDITY, "50", {"unit_of_measurement": "%"})
    entry = await async_add_statistics(hass, AVERAGE_OPTIONS)

    # A message is read from the translations of what is loaded, so Spook
    # counts as loaded, as it is when its actions are there.
    hass.config.components.add(DOMAIN)
    await async_get_translations(hass, "en", "exceptions", {DOMAIN})

    assert set_sampling.SpookService(hass).async_register()
    return entry


@pytest.fixture
async def average(hass: HomeAssistant) -> MockConfigEntry:
    """Return the average of the bathroom humidity, with Spook's action."""
    return await async_set_up(hass)


async def async_set_sampling(hass: HomeAssistant, user: MockUser, **data: Any) -> None:
    """Call statistics.set_sampling as this user."""
    await hass.services.async_call(
        STATISTICS,
        "set_sampling",
        data,
        blocking=True,
        context=Context(user_id=user.id),
    )
    await hass.async_block_till_done()
