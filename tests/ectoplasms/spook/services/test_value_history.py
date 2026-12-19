"""Tests for the spook.value_history action.

A real recorder with hourly statistics imported, see
`tests/recorder_database/conftest.py`. The action asks the recorder
directly.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from datetime import date
from typing import TYPE_CHECKING, Any

from homeassistant.core import Context
from homeassistant.exceptions import ServiceValidationError, Unauthorized
from homeassistant.helpers import area_registry as ar, entity_registry as er
from homeassistant.setup import async_setup_component

from custom_components.spook.const import DOMAIN
from custom_components.spook.ectoplasms.spook.services.value_history import (
    SpookService,
)
import pytest
from tests.recorder_database.conftest import (
    ENERGY,
    TEMPERATURE,
    async_add_energy,
    async_add_temperature,
    local,
)

# Importing Spook puts it in `sys.modules`, which is what lets Home Assistant's
# loader resolve the integration.
import custom_components.spook  # noqa: F401  # pylint: disable=unused-import

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.freeze_time("2026-06-17 10:03:20+00:00")

YESTERDAY = {"period": "yesterday"}
HIGHEST_YESTERDAY = 25.0


@pytest.fixture(autouse=True)
def auto_enable_custom_integrations(
    recorder_db_url: str,
    enable_custom_integrations: None,
) -> None:
    """Prepare the recorder's database before Home Assistant starts."""
    _ = recorder_db_url, enable_custom_integrations


@pytest.fixture(autouse=True)
async def recorder(
    recorder_mock: Any, hass: HomeAssistant, spook_translations: None
) -> None:
    """Start Home Assistant in Amsterdam with statistics, and the action."""
    _ = recorder_mock, spook_translations
    await hass.config.async_set_time_zone("Europe/Amsterdam")
    assert await async_setup_component(hass, "homeassistant", {})
    await async_add_temperature(hass)
    await async_add_energy(hass)
    SpookService(hass).async_register()


@pytest.fixture
def garden(hass: HomeAssistant) -> str:
    """Put the temperature and the energy meter in the garden."""
    area = ar.async_get(hass).async_create("Garden")
    entities = er.async_get(hass)
    for unique_id in ("outdoor_temperature", "energy_meter"):
        entry = entities.async_get_or_create(
            "sensor", "test", unique_id, suggested_object_id=unique_id
        )
        entities.async_update_entity(entry.entity_id, area_id=area.id)

    # A lamp in the garden too, which keeps no statistics.
    lamp = entities.async_get_or_create(
        "light", "test", "garden_lamp", suggested_object_id="garden_lamp"
    )
    entities.async_update_entity(lamp.entity_id, area_id=area.id)
    hass.states.async_set(lamp.entity_id, "on")
    return area.id


async def _value_history(
    hass: HomeAssistant, context: Context | None = None, **data: Any
) -> dict[str, Any]:
    """Call the action and hand back its response."""
    return await hass.services.async_call(  # type: ignore[return-value]
        DOMAIN,
        "value_history",
        {"entity_id": TEMPERATURE, **data},
        blocking=True,
        return_response=True,
        context=context,
    )


async def test_all_numbers_of_a_window(hass: HomeAssistant) -> None:
    """Test the action answers every number, with the window it looked at."""
    response = await _value_history(hass, window=YESTERDAY)

    assert response == {
        "entities": {
            TEMPERATURE: {
                "unit": "°C",
                "window_start": local(date(2026, 6, 16)).isoformat(),
                "window_end": local(date(2026, 6, 17)).isoformat(),
                "highest": HIGHEST_YESTERDAY,
                "lowest": 15.0,
                "average": pytest.approx(20.0),
                "usage": None,
            }
        }
    }


async def test_compared_to(hass: HomeAssistant) -> None:
    """Test with Compared to, the earlier numbers and the differences."""
    response = await _value_history(
        hass,
        entity_id=ENERGY,
        window={
            "active_choice": "period",
            "in_the_last": {"hours": 1},
            "period": "today",
        },
        compared_to="day_before",
    )

    energy = response["entities"][ENERGY]
    assert energy["usage"] == pytest.approx(24.0)
    assert energy["compared_to"]["usage"] == pytest.approx(12.0)
    assert energy["compared_to"]["window_start"] == local(date(2026, 6, 16)).isoformat()
    assert energy["difference"] == {
        "highest": None,
        "lowest": None,
        "average": None,
        "usage": pytest.approx(12.0),
    }


@pytest.mark.usefixtures("garden")
async def test_each_sensor_of_an_area(hass: HomeAssistant, garden: str) -> None:
    """Test an area answers for each sensor in it, never added up."""
    response = await _value_history(
        hass, entity_id=[], area_id=garden, window=YESTERDAY
    )

    assert set(response["entities"]) == {TEMPERATURE, ENERGY}
    assert response["entities"][ENERGY]["usage"] == pytest.approx(24.0)


async def test_only_sensors_are_asked(hass: HomeAssistant) -> None:
    """Test a light named outright is refused: it keeps no statistics."""
    with pytest.raises(ServiceValidationError) as caught:
        await _value_history(
            hass, entity_id=[TEMPERATURE, "light.garden_lamp"], window=YESTERDAY
        )

    assert caught.value.translation_key == "value_history_not_a_sensor"
    assert caught.value.translation_placeholders == {"entity_id": "light.garden_lamp"}


async def test_one_not_known_leaves_the_others(hass: HomeAssistant) -> None:
    """Test a sensor that cannot be known says why, next to the answers."""
    response = await _value_history(
        hass, entity_id=[TEMPERATURE, "sensor.no_state_class"], window=YESTERDAY
    )

    assert response["entities"][TEMPERATURE]["highest"] == HIGHEST_YESTERDAY
    assert response["entities"]["sensor.no_state_class"] == {
        "error": (
            "Value history is not known: sensor.no_state_class has no long-term "
            "statistics. A sensor gets them with a state class, like measurement "
            "or total"
        )
    }


async def test_everything_is_refused(hass: HomeAssistant) -> None:
    """Test all sensors at once is not a question for the statistics."""
    with pytest.raises(ServiceValidationError) as caught:
        await _value_history(hass, entity_id="all", window=YESTERDAY)

    assert caught.value.translation_key == "history_everything"


async def test_only_who_may_read_the_sensor(
    hass: HomeAssistant, hass_read_only_user: MockUser
) -> None:
    """Test a user who may not read the sensor gets no numbers of it.

    With nobody behind the call, like an automation, it answers.
    """
    hass_read_only_user.mock_policy({"entities": {"entity_ids": {"light.porch": True}}})

    with pytest.raises(Unauthorized):
        await _value_history(
            hass, Context(user_id=hass_read_only_user.id), window=YESTERDAY
        )

    hass_read_only_user.mock_policy({"entities": {"entity_ids": {TEMPERATURE: True}}})
    response = await _value_history(
        hass, Context(user_id=hass_read_only_user.id), window=YESTERDAY
    )
    assert response["entities"][TEMPERATURE]["highest"] == HIGHEST_YESTERDAY
    assert (await _value_history(hass, window=YESTERDAY))["entities"][TEMPERATURE]


@pytest.mark.usefixtures("garden")
async def test_an_area_leaves_out_what_may_not_be_read(
    hass: HomeAssistant, garden: str, hass_read_only_user: MockUser
) -> None:
    """Test an area brings along only what the caller may read."""
    context = Context(user_id=hass_read_only_user.id)
    hass_read_only_user.mock_policy({"entities": {"entity_ids": {TEMPERATURE: True}}})

    response = await _value_history(
        hass, context, entity_id=[], area_id=garden, window=YESTERDAY
    )

    assert set(response["entities"]) == {TEMPERATURE}
