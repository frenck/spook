"""History stats sensors, made the way the helpers page makes them.

Home Assistant's own history stats integration, with integration entries
of the test's own, on a game console the test turns on and off.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry

from homeassistant.core import Context
from homeassistant.helpers.translation import async_get_translations

from custom_components.spook.const import DOMAIN
from custom_components.spook.ectoplasms.history_stats.services import set_period
import pytest

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

HISTORY_STATS = "history_stats"
CONSOLE = "switch.game_console"
CONSOLE_TIME = "sensor.console_time"

# What the options dialog stores: the templates as written, durations as
# the days, hours, minutes and seconds of its duration field.
CONSOLE_TIME_OPTIONS = {
    "name": "Console time",
    "entity_id": CONSOLE,
    "state": ["on"],
    "type": "time",
    "start": "{{ today_at() }}",
    "end": "{{ now() }}",
    "state_class": "measurement",
    "additional_settings": {
        "min_state_duration": {"days": 0, "hours": 0, "minutes": 1, "seconds": 0}
    },
}


def options_of(entry: MockConfigEntry) -> dict[str, Any]:
    """Return the options of a sensor, without its custom period.

    Home Assistant 2027.1 gives every sensor a period, and a sensor of
    before that a custom one: start, end and duration, the rest compared.
    """
    options = dict(entry.options)
    assert options.pop("period", "custom") == "custom"
    return options


@pytest.fixture(autouse=True)
def auto_enable_custom_integrations(
    recorder_mock: Any, enable_custom_integrations: None
) -> None:
    """Start the recorder before Home Assistant: history stats reads from it.

    The recorder fixtures insist on going first, and the shared fixture that
    enables custom integrations starts Home Assistant.
    """
    _ = recorder_mock, enable_custom_integrations


async def async_add_history_stats(
    hass: HomeAssistant, options: dict[str, Any]
) -> MockConfigEntry:
    """Set up a history stats sensor with these options."""
    entry = MockConfigEntry(
        domain=HISTORY_STATS,
        title=options["name"],
        version=2,
        minor_version=1,
        options=options,
    )
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    return entry


async def async_set_up(hass: HomeAssistant) -> MockConfigEntry:
    """Set up the console time of today, with the console off.

    Its entity is `sensor.console_time`. With the sensor set up, Spook's
    action is too.
    """
    hass.states.async_set(CONSOLE, "off")
    entry = await async_add_history_stats(hass, CONSOLE_TIME_OPTIONS)

    # A message is read from the translations of what is loaded, so Spook
    # counts as loaded, as it is when its actions are there.
    hass.config.components.add(DOMAIN)
    await async_get_translations(hass, "en", "exceptions", {DOMAIN})

    assert set_period.SpookService(hass).async_register()
    return entry


@pytest.fixture
async def console_time(hass: HomeAssistant) -> MockConfigEntry:
    """Return the console time of today, with Spook's action."""
    return await async_set_up(hass)


async def async_set_period(hass: HomeAssistant, user: MockUser, **data: Any) -> None:
    """Call history_stats.set_period as this user."""
    await hass.services.async_call(
        HISTORY_STATS,
        "set_period",
        data,
        blocking=True,
        context=Context(user_id=user.id),
    )
    await hass.async_block_till_done()
