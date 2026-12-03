"""Threshold helpers, made the way the helpers page makes them.

Home Assistant's own threshold integration, with integration entries of
the test's own, on a humidity sensor the test sets.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry

from homeassistant.core import Context
from homeassistant.helpers.translation import async_get_translations

from custom_components.spook.const import DOMAIN
from custom_components.spook.ectoplasms.threshold.services import set_limits
import pytest

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

THRESHOLD = "threshold"
HUMIDITY = "sensor.bathroom_humidity"


async def async_add_threshold(
    hass: HomeAssistant, name: str, **limits: float | None
) -> MockConfigEntry:
    """Set up a threshold helper on the humidity, with these limits."""
    entry = MockConfigEntry(
        domain=THRESHOLD,
        title=name,
        minor_version=2,
        options={
            "name": name,
            "entity_id": HUMIDITY,
            "hysteresis": 0.0,
            "lower": None,
            "upper": None,
            **limits,
        },
    )
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    return entry


async def async_set_up(hass: HomeAssistant) -> MockConfigEntry:
    """Set up a threshold between 30 and 60, on a humidity of 50.

    Its entity is `binary_sensor.humid`. With the threshold set up, Spook's
    action is too.
    """
    hass.states.async_set(HUMIDITY, "50")
    entry = await async_add_threshold(hass, "Humid", lower=30.0, upper=60.0)

    # A message is read from the translations of what is loaded, so Spook
    # counts as loaded, as it is when its actions are there.
    hass.config.components.add(DOMAIN)
    await async_get_translations(hass, "en", "exceptions", {DOMAIN})

    assert set_limits.SpookService(hass).async_register()
    return entry


@pytest.fixture
async def humid(hass: HomeAssistant) -> MockConfigEntry:
    """Return the threshold between 30 and 60, with Spook's action set up."""
    return await async_set_up(hass)


async def async_set_limits(hass: HomeAssistant, user: MockUser, **data: Any) -> None:
    """Call threshold.set_limits as this user."""
    await hass.services.async_call(
        THRESHOLD,
        "set_limits",
        data,
        blocking=True,
        context=Context(user_id=user.id),
    )
    await hass.async_block_till_done()
