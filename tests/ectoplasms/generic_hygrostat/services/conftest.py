"""Generic hygrostats, made the way the helpers page makes them.

Home Assistant's own generic hygrostat integration, with integration
entries of the test's own, on a humidity sensor and a humidifier switch the
test sets.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry

from homeassistant.core import Context
from homeassistant.helpers.translation import async_get_translations

from custom_components.spook.const import DOMAIN
from custom_components.spook.ectoplasms.generic_hygrostat.services import (
    set_tolerances,
)
import pytest

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

GENERIC_HYGROSTAT = "generic_hygrostat"
HUMIDITY = "sensor.bedroom_humidity"
HUMIDIFIER = "switch.bedroom_humidifier"

BEDROOM_OPTIONS = {
    "name": "Bedroom",
    "device_class": "humidifier",
    "target_sensor": HUMIDITY,
    "humidifier": HUMIDIFIER,
    "dry_tolerance": 3.0,
    "wet_tolerance": 3.0,
}


async def async_add_hygrostat(
    hass: HomeAssistant, options: dict[str, Any]
) -> MockConfigEntry:
    """Set up a generic hygrostat with these options."""
    entry = MockConfigEntry(
        domain=GENERIC_HYGROSTAT,
        title=options["name"],
        minor_version=2,
        options=options,
    )
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    return entry


async def async_set_up(hass: HomeAssistant) -> MockConfigEntry:
    """Set up the bedroom humidifier, at 50% with the switch off.

    Its entity is `humidifier.bedroom`. With the hygrostat set up, Spook's
    action is too.
    """
    hass.states.async_set(HUMIDITY, "50")
    hass.states.async_set(HUMIDIFIER, "off")
    entry = await async_add_hygrostat(hass, BEDROOM_OPTIONS)

    # A message is read from the translations of what is loaded, so Spook
    # counts as loaded, as it is when its actions are there.
    hass.config.components.add(DOMAIN)
    await async_get_translations(hass, "en", "exceptions", {DOMAIN})

    assert set_tolerances.SpookService(hass).async_register()
    return entry


@pytest.fixture
async def bedroom(hass: HomeAssistant) -> MockConfigEntry:
    """Return the bedroom hygrostat, with Spook's action set up."""
    return await async_set_up(hass)


async def async_set_tolerances(
    hass: HomeAssistant, user: MockUser, **data: Any
) -> None:
    """Call generic_hygrostat.set_tolerances as this user."""
    await hass.services.async_call(
        GENERIC_HYGROSTAT,
        "set_tolerances",
        data,
        blocking=True,
        context=Context(user_id=user.id),
    )
    await hass.async_block_till_done()
