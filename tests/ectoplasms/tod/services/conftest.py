"""Times of the Day helpers, made the way the helpers page makes them.

Home Assistant's own Times of the Day integration, with integration entries
of the test's own.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from datetime import datetime
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry

from homeassistant.core import Context
from homeassistant.helpers.translation import async_get_translations
from homeassistant.util import dt as dt_util

from custom_components.spook.const import DOMAIN
from custom_components.spook.ectoplasms.tod.services import set_times
import pytest

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

TOD = "tod"


def local(hour: int, minute: int = 0, *, day: int = 3) -> datetime:
    """Return a time in December 2026, in the time zone of Home Assistant."""
    return datetime(2026, 12, day, hour, minute, tzinfo=dt_util.get_default_time_zone())


def time_of(entry: MockConfigEntry, moment: str) -> str | None:
    """Return when a helper turns on (after) or off (before), as stored.

    Home Assistant 2027.1 stores {"time": ...} under after and before, where
    2026.12 stores the times under after_time and before_time.
    """
    if isinstance(stored := entry.options.get(moment), dict):
        return stored.get("time")
    return entry.options.get(f"{moment}_time")


async def async_add_tod(
    hass: HomeAssistant, name: str, after: str, before: str
) -> MockConfigEntry:
    """Set up a Times of the Day helper, on after and off before these times."""
    entry = MockConfigEntry(
        domain=TOD,
        title=name,
        options={"name": name, "after_time": after, "before_time": before},
    )
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    return entry


async def async_set_up(hass: HomeAssistant) -> MockConfigEntry:
    """Set up quiet hours, from 22:00 to 07:00 the next morning.

    Its entity is `binary_sensor.quiet_hours`. With the helper set up,
    Spook's action is too.
    """
    entry = await async_add_tod(hass, "Quiet hours", "22:00:00", "07:00:00")

    # A message is read from the translations of what is loaded, so Spook
    # counts as loaded, as it is when its actions are there.
    hass.config.components.add(DOMAIN)
    await async_get_translations(hass, "en", "exceptions", {DOMAIN})

    assert set_times.SpookService(hass).async_register()
    return entry


@pytest.fixture
async def quiet_hours(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> MockConfigEntry:
    """Return quiet hours from 22:00 to 07:00, with Spook's action set up.

    At 23:00, so the helper is on.
    """
    freezer.move_to(local(23))
    return await async_set_up(hass)


async def async_set_times(hass: HomeAssistant, user: MockUser, **data: Any) -> None:
    """Call tod.set_times as this user."""
    await hass.services.async_call(
        TOD,
        "set_times",
        data,
        blocking=True,
        context=Context(user_id=user.id),
    )
    await hass.async_block_till_done()
