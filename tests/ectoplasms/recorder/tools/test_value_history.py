"""Tests for the spook__value_history tool.

Hourly statistics imported into the real recorder of these tools' fixtures,
see `tests/recorder_database/conftest.py`.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.helpers import area_registry as ar, entity_registry as er

import pytest
from tests.recorder_database.conftest import (
    ENERGY,
    TEMPERATURE,
    async_add_energy,
    async_add_temperature,
)

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.recorder.tools.conftest import CallTool

# Before the recorder starts, so today is the same day all through a test.
pytestmark = pytest.mark.freeze_time("2026-06-17 10:03:20+00:00")

_NAME = "spook__value_history"


@pytest.fixture(autouse=True)
async def statistics(hass: HomeAssistant) -> None:
    """Live in Amsterdam, with a temperature and an energy meter."""
    await hass.config.async_set_time_zone("Europe/Amsterdam")
    await async_add_temperature(hass)
    await async_add_energy(hass)


async def test_the_numbers_of_yesterday(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test the tool answers the numbers of the window."""
    result = await call(
        _NAME, hass_admin_user, entity_ids=[TEMPERATURE], period="yesterday"
    )

    assert not result.error
    temperature = result.data["entities"][TEMPERATURE]
    assert (temperature["highest"], temperature["lowest"]) == (25.0, 15.0)
    assert temperature["unit"] == "°C"
    assert temperature["usage"] is None


async def test_warmer_than_yesterday(call: CallTool, hass_admin_user: MockUser) -> None:
    """Test compared to a day earlier gives the difference, now minus then."""
    result = await call(
        _NAME,
        hass_admin_user,
        entity_ids=[TEMPERATURE, " Sensor.Energy_Meter "],
        period="today",
        compared_to="day_before",
    )

    assert not result.error
    assert result.data["compared_to"] == "day_before"
    entities = result.data["entities"]
    assert entities[TEMPERATURE]["difference"]["highest"] == pytest.approx(3.0)
    assert entities[ENERGY]["difference"]["usage"] == pytest.approx(12.0)


async def test_an_area_by_name(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test an area by its name brings its sensors along, and only those."""
    garden = ar.async_get(hass).async_create("Garden")
    entities = er.async_get(hass)
    for domain, object_id in (("sensor", "outdoor_temperature"), ("light", "lamp")):
        entry = entities.async_get_or_create(
            domain, "test", object_id, suggested_object_id=object_id
        )
        entities.async_update_entity(entry.entity_id, area_id=garden.id)
    hass.states.async_set("light.lamp", "on")

    result = await call(_NAME, hass_admin_user, area="garden", in_the_last="24:00:00")

    assert not result.error
    assert set(result.data["entities"]) == {TEMPERATURE}


async def test_a_window_is_needed(call: CallTool, hass_admin_user: MockUser) -> None:
    """Test without a window, or with both, the tool says what to give."""
    result = await call(_NAME, hass_admin_user, entity_ids=[TEMPERATURE])

    assert result.error
    assert "Give a window" in result.data["error"]


async def test_a_target_is_needed(call: CallTool, hass_admin_user: MockUser) -> None:
    """Test without sensors, the tool says what to give."""
    result = await call(_NAME, hass_admin_user, period="today")

    assert result.error
    assert "entity_ids, an area" in result.data["error"]


@pytest.mark.usefixtures("spook_translations")
async def test_unknown_says_why(call: CallTool, hass_admin_user: MockUser) -> None:
    """Test a sensor without statistics says it needs a state class."""
    result = await call(
        _NAME, hass_admin_user, entity_ids=["sensor.no_state_class"], period="today"
    )

    assert not result.error
    assert "state class" in result.data["entities"]["sensor.no_state_class"]["error"]


async def test_only_sensors(call: CallTool, hass_admin_user: MockUser) -> None:
    """Test a light named outright is refused: it keeps no statistics."""
    result = await call(
        _NAME, hass_admin_user, entity_ids=["light.porch"], period="yesterday"
    )

    assert result.error
    assert "light.porch" in result.data["error"]


async def test_without_a_user_it_tells_nothing(call: CallTool) -> None:
    """Test a sensor can tell where people are, so not to no one."""
    result = await call(_NAME, None, entity_ids=[TEMPERATURE], period="yesterday")

    assert result.error
    assert "signed-in administrator" in result.data["error"]


async def test_only_for_administrators(
    call: CallTool, hass_read_only_user: MockUser
) -> None:
    """Test someone who is not an administrator gets nothing."""
    result = await call(
        _NAME, hass_read_only_user, entity_ids=[TEMPERATURE], period="yesterday"
    )

    assert result.error
