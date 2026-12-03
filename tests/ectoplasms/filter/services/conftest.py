"""Filter sensors, made the way the helpers page makes them.

Home Assistant's own filter integration, with integration entries of the
test's own, on a kitchen temperature the test sets.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry

from homeassistant.core import Context
from homeassistant.helpers.translation import async_get_translations

from custom_components.spook.const import DOMAIN
from custom_components.spook.ectoplasms.filter.services import set_options
import pytest

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

FILTER = "filter"
TEMPERATURE = "sensor.kitchen_temperature"
CELSIUS = {"unit_of_measurement": "°C"}

# What the options dialog stores for each kind of filter: whole numbers as
# integers, the radius and the bounds as floats, a window in time as the
# hours, minutes and seconds of its duration field.
FILTERS = {
    "lowpass": {
        "window_size": 1,
        "time_constant": 10,
        "precision": 2,
    },
    "outlier": {
        "window_size": 5,
        "radius": 2.0,
        "precision": 2,
    },
    "range": {
        "lower_bound": 5.0,
        "upper_bound": 40.0,
        "precision": 2,
    },
    "throttle": {
        "window_size": 3,
        "precision": 2,
    },
    "time_simple_moving_average": {
        "type": "last",
        "window_size": {"hours": 0, "minutes": 5, "seconds": 0},
        "precision": 2,
    },
    "time_throttle": {
        "window_size": {"hours": 0, "minutes": 1, "seconds": 0},
        "precision": 2,
    },
}


@pytest.fixture(autouse=True)
def auto_enable_custom_integrations(
    recorder_mock: Any, enable_custom_integrations: None
) -> None:
    """Start the recorder before Home Assistant: a filter depends on it.

    The recorder fixtures insist on going first, and the shared fixture that
    enables custom integrations starts Home Assistant.
    """
    _ = recorder_mock, enable_custom_integrations


def options_of(kind: str, **settings: Any) -> dict[str, Any]:
    """Return what the dialog stores for a filter of this kind."""
    return {
        "name": f"Kitchen temperature {kind}",
        "entity_id": TEMPERATURE,
        "filter": kind,
        **FILTERS[kind],
        **settings,
    }


def entity_of(kind: str) -> str:
    """Return the entity ID of the filter of this kind."""
    return f"sensor.kitchen_temperature_{kind}"


def entry_of(hass: HomeAssistant, kind: str) -> ConfigEntry:
    """Return the integration entry of the filter of this kind."""
    return next(
        entry
        for entry in hass.config_entries.async_entries(FILTER)
        if entry.title == options_of(kind)["name"]
    )


def untouched(hass: HomeAssistant) -> bool:
    """Return whether every filter has the settings it was made with."""
    return all(
        dict(entry.options) == options_of(entry.options["filter"])
        for entry in hass.config_entries.async_entries(FILTER)
    )


async def async_add_filter(
    hass: HomeAssistant, options: dict[str, Any]
) -> MockConfigEntry:
    """Set up a filter sensor with these options."""
    entry = MockConfigEntry(domain=FILTER, title=options["name"], options=options)
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    return entry


async def async_set_up(hass: HomeAssistant) -> dict[str, MockConfigEntry]:
    """Set up a filter of each kind on the kitchen temperature, at 20 °C.

    The entity of each is `sensor.kitchen_temperature_<kind>`. With the
    filters set up, Spook's action is too.
    """
    hass.states.async_set(TEMPERATURE, "20", CELSIUS)
    entries = {kind: await async_add_filter(hass, options_of(kind)) for kind in FILTERS}

    # A message is read from the translations of what is loaded, so Spook
    # counts as loaded, as it is when its actions are there.
    hass.config.components.add(DOMAIN)
    await async_get_translations(hass, "en", "exceptions", {DOMAIN})

    assert set_options.SpookService(hass).async_register()
    return entries


@pytest.fixture
async def filters(hass: HomeAssistant) -> dict[str, MockConfigEntry]:
    """Return a filter of each kind, by kind, with Spook's action."""
    return await async_set_up(hass)


async def async_set_options(hass: HomeAssistant, user: MockUser, **data: Any) -> None:
    """Call filter.set_options as this user."""
    await hass.services.async_call(
        FILTER,
        "set_options",
        data,
        blocking=True,
        context=Context(user_id=user.id),
    )
    await hass.async_block_till_done()
