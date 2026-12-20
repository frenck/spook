"""Tests for reading the numbers of sensors from a real recorder.

Hourly statistics are imported the way an integration does, see
`conftest.py`, and each way the recorder cannot know is asked for.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from datetime import date, time, timedelta
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from homeassistant.helpers import translation
from homeassistant.helpers.recorder import get_instance
from homeassistant.setup import async_setup_component

from custom_components.spook.const import DOMAIN
from custom_components.spook.recorder_database.history import HistoryNotKnownError
from custom_components.spook.recorder_database.value_history import (
    EntityValues,
    async_values_from_recorder,
)
import pytest
from tests.recorder_database.conftest import (
    ENERGY,
    LAST_BLOCK,
    TEMPERATURE,
    async_add_energy,
    async_add_temperature,
    local,
)

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory

    from homeassistant.core import HomeAssistant

# Before the recorder starts, so it has worked out its statistics up to
# 12:00 in Amsterdam.
pytestmark = pytest.mark.freeze_time("2026-06-17 10:03:20+00:00")


@pytest.fixture(autouse=True)
def auto_enable_custom_integrations(
    recorder_db_url: str,
    enable_custom_integrations: None,
) -> None:
    """Prepare the recorder's database before Home Assistant starts."""
    _ = recorder_db_url, enable_custom_integrations


@pytest.fixture(autouse=True)
async def recorder(recorder_mock: Any, hass: HomeAssistant) -> None:
    """Start Home Assistant in Amsterdam, with a recorder and statistics."""
    _ = recorder_mock
    await hass.config.async_set_time_zone("Europe/Amsterdam")
    assert await async_setup_component(hass, "homeassistant", {})
    hass.config.components.add(DOMAIN)
    await translation.async_load_integrations(hass, {DOMAIN})
    await async_add_temperature(hass)
    await async_add_energy(hass)


async def _values(
    hass: HomeAssistant,
    window: dict[str, Any],
    compared_to: str | None = None,
    entity_id: str = TEMPERATURE,
) -> EntityValues:
    """Read the numbers of one sensor, failing when they are not known."""
    values = await async_values_from_recorder(hass, [entity_id], window, compared_to)
    result = values[entity_id]
    assert isinstance(result, EntityValues), result
    return result


async def _error(
    hass: HomeAssistant, window: dict[str, Any], compared_to: str | None = None
) -> HistoryNotKnownError:
    """Read the numbers of the temperature, which are not known, and say why."""
    values = await async_values_from_recorder(hass, [TEMPERATURE], window, compared_to)
    result = values[TEMPERATURE]
    assert isinstance(result, HistoryNotKnownError), result
    return result


async def test_a_temperature_yesterday(hass: HomeAssistant) -> None:
    """Test yesterday's highest, lowest and average, against the day before."""
    values = await _values(hass, {"period": "yesterday"}, "period_before")

    assert values.unit == "°C"
    assert values.now.start == local(date(2026, 6, 16))
    assert values.now.end == local(date(2026, 6, 17))
    assert (values.now.highest, values.now.lowest) == (25.0, 15.0)
    assert values.now.average == pytest.approx(20.0)
    assert values.now.usage is None

    assert values.earlier is not None
    assert values.earlier.start == local(date(2026, 6, 15))
    assert (values.earlier.highest, values.earlier.lowest) == (24.0, 12.0)
    assert values.difference("average") == pytest.approx(2.0)


async def test_energy_today_so_far(hass: HomeAssistant) -> None:
    """Test today's usage so far, against the same part of yesterday."""
    values = await _values(hass, {"period": "today"}, "period_before", ENERGY)

    assert values.unit == "kWh"
    assert values.has == {"usage"}
    assert values.now.end == LAST_BLOCK
    # Twelve hours since midnight in Amsterdam, twice as much as yesterday.
    assert values.now.usage == pytest.approx(24.0)
    assert values.earlier is not None
    assert values.earlier.usage == pytest.approx(12.0)
    assert values.difference("usage") == pytest.approx(12.0)
    assert values.now.highest is None


async def test_a_unit_the_sensor_shows(hass: HomeAssistant) -> None:
    """Test the numbers come in the unit the sensor shows now."""
    hass.states.async_set(TEMPERATURE, "70", {"unit_of_measurement": "°F"})

    values = await _values(hass, {"period": "yesterday"})

    assert values.unit == "°F"
    assert values.now.highest == pytest.approx(77.0)


async def test_no_statistics(hass: HomeAssistant) -> None:
    """Test a sensor without statistics says it needs a state class."""
    values = await async_values_from_recorder(
        hass, ["sensor.no_state_class"], {"period": "yesterday"}, None
    )

    error = values["sensor.no_state_class"]
    assert isinstance(error, HistoryNotKnownError)
    assert error.translation_key == "value_history_no_statistics"
    assert "state class" in str(error)


async def test_statistics_start_after_the_earlier_window(hass: HomeAssistant) -> None:
    """Test a year earlier, before the statistics start, is not known."""
    error = await _error(hass, {"period": "yesterday"}, "year_before")

    assert error.translation_key == "value_history_before_statistics"
    assert "2026-06-14 00:00" in str(error)


async def test_statistics_start_after_the_window(hass: HomeAssistant) -> None:
    """Test this month, which started before the statistics did, is not known."""
    error = await _error(hass, {"period": "this_month"})

    assert error.translation_key == "value_history_before_statistics"


async def test_one_not_known_leaves_the_others(hass: HomeAssistant) -> None:
    """Test each sensor answers on its own."""
    values = await async_values_from_recorder(
        hass, [TEMPERATURE, "sensor.no_state_class"], {"period": "yesterday"}, None
    )

    assert isinstance(values[TEMPERATURE], EntityValues)
    assert isinstance(values["sensor.no_state_class"], HistoryNotKnownError)


async def test_excluded_from_the_recorder(hass: HomeAssistant) -> None:
    """Test a sensor the recorder does not keep is not known."""
    with patch.object(get_instance(hass), "entity_filter", lambda _: False):
        error = await _error(hass, {"period": "yesterday"})

    assert error.translation_key == "history_entity_excluded"


async def test_recording_switched_off(hass: HomeAssistant) -> None:
    """Test with recording off, nothing new is kept, so nothing is known."""
    get_instance(hass).set_enable(False)
    try:
        error = await _error(hass, {"period": "yesterday"})
    finally:
        get_instance(hass).set_enable(True)

    assert error.translation_key == "history_recording_off"


async def test_the_window_ends_where_the_statistics_are_worked_out(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test right after a whole 5 minutes, the window ends at the one before.

    The recorder works the last 5 minutes out a few seconds after they end.
    Until then, its window ends where its statistics do.
    """
    freezer.move_to(LAST_BLOCK + timedelta(minutes=5, seconds=3))

    values = await _values(hass, {"in_the_last": timedelta(hours=1)})

    assert values.now.end == LAST_BLOCK
    assert values.now.start == LAST_BLOCK - timedelta(hours=1)


async def test_right_after_midnight(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test at 00:00:03 today is not known yet, and yesterday is the day that ended.

    The statistics are worked out until a moment long before; the window of
    a calendar period still goes by the clock.
    """
    freezer.move_to(local(date(2026, 6, 18), time(0, 0, 3)))

    error = await _error(hass, {"period": "today"})
    values = await _values(hass, {"period": "yesterday"})

    assert error.translation_key == "value_history_not_yet"
    assert values.now.start == local(date(2026, 6, 17))
