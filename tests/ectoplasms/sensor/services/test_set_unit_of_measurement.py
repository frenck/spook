"""Tests for the sensor set_unit_of_measurement service."""
# pylint: disable=redefined-outer-name

from __future__ import annotations

import re
from typing import TYPE_CHECKING

import pytest

from homeassistant.components.sensor import DOMAIN, SensorDeviceClass, SensorEntity
from homeassistant.const import UnitOfPower, UnitOfTemperature
from homeassistant.exceptions import HomeAssistantError, Unauthorized
from homeassistant.helpers import entity_registry as er

from custom_components.spook.ectoplasms.sensor.services import (
    set_display_precision,
    set_unit_of_measurement,
)
from tests.controls.entity_settings_helpers import (
    async_call,
    async_set_up_entities,
    options,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from pytest_homeassistant.common import MockUser

pytestmark = pytest.mark.usefixtures("spook_translations")

POWER = "sensor.power"
TEMPERATURE = "sensor.temperature"
BINS = "sensor.bins"
HORSES = "sensor.horses"
ACTION = "sensor.set_unit_of_measurement"
PRECISION = 2


class _Sensor(SensorEntity):
    """A sensor reporting one value, in the unit the integration picked."""

    _attr_should_poll = False

    def __init__(
        self,
        name: str,
        value: float,
        unit: str,
        device_class: SensorDeviceClass | None = None,
    ) -> None:
        """Initialize the sensor."""
        self._attr_name = name
        self._attr_unique_id = name.lower()
        self._attr_native_value = value
        self._attr_native_unit_of_measurement = unit
        self._attr_device_class = device_class


@pytest.fixture
async def sensors(hass: HomeAssistant) -> None:
    """Set up a power, a temperature and a bin sensor, and the actions."""
    await async_set_up_entities(
        hass,
        {
            DOMAIN: [
                _Sensor("Power", 1500, UnitOfPower.WATT, SensorDeviceClass.POWER),
                _Sensor(
                    "Temperature",
                    20,
                    UnitOfTemperature.CELSIUS,
                    SensorDeviceClass.TEMPERATURE,
                ),
                # No device class: Home Assistant converts nothing.
                _Sensor("Bins", 3, "bins"),
                # A power, in a unit Home Assistant does not convert from.
                _Sensor("Horses", 2, "hp", SensorDeviceClass.POWER),
            ]
        },
    )
    set_unit_of_measurement.SpookService(hass).async_register()
    set_display_precision.SpookService(hass).async_register()


def _shown(hass: HomeAssistant, entity_id: str) -> tuple[str, str]:
    """Return the state of a sensor and the unit it is shown in."""
    state = hass.states.get(entity_id)
    assert state is not None
    return state.state, state.attributes["unit_of_measurement"]


@pytest.mark.usefixtures("sensors")
async def test_a_power_sensor_shows_kilowatts(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the unit lands in the options, and the state is converted."""
    await async_call(
        hass, hass_admin_user, ACTION, {"entity_id": POWER, "unit_of_measurement": "kW"}
    )

    assert options(hass, POWER, DOMAIN)["unit_of_measurement"] == "kW"
    assert _shown(hass, POWER) == ("1.5", "kW")


@pytest.mark.usefixtures("sensors")
async def test_a_temperature_in_fahrenheit(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a temperature sensor in °C can be shown in °F."""
    await async_call(
        hass,
        hass_admin_user,
        ACTION,
        {"entity_id": [TEMPERATURE], "unit_of_measurement": "°F"},
    )

    assert _shown(hass, TEMPERATURE) == ("68.0", "°F")


@pytest.mark.usefixtures("sensors")
async def test_the_display_precision_survives(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the other sensor options are merged, not replaced.

    The registry keeps one mapping per domain and replaces it whole, so
    writing only the unit would take the display precision with it.
    """
    await async_call(
        hass,
        hass_admin_user,
        "sensor.set_display_precision",
        {"entity_id": POWER, "display_precision": PRECISION},
    )
    await async_call(
        hass, hass_admin_user, ACTION, {"entity_id": POWER, "unit_of_measurement": "kW"}
    )

    sensor_options = options(hass, POWER, DOMAIN)
    assert sensor_options["display_precision"] == PRECISION
    assert sensor_options["unit_of_measurement"] == "kW"


@pytest.mark.usefixtures("sensors")
async def test_an_unconvertible_unit_changes_no_sensor(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test one sensor that cannot be shown in the unit changes none of them.

    The temperature cannot be in kW. The power sensor before it in the list
    stays as it was, rather than changed behind an error.
    """
    with pytest.raises(
        HomeAssistantError,
        match=re.escape(
            "Home Assistant cannot show sensor.temperature in kW. It can show it in: K, °C, °F"
        ),
    ):
        await async_call(
            hass,
            hass_admin_user,
            ACTION,
            {"entity_id": [POWER, TEMPERATURE], "unit_of_measurement": "kW"},
        )

    assert "unit_of_measurement" not in options(hass, POWER, DOMAIN)
    assert _shown(hass, POWER) == ("1500", "W")


@pytest.mark.parametrize("entity_id", [BINS, HORSES])
@pytest.mark.usefixtures("sensors")
async def test_a_sensor_without_a_converter_is_refused(
    hass: HomeAssistant, hass_admin_user: MockUser, entity_id: str
) -> None:
    """Test a sensor Home Assistant shows in one unit only is refused.

    One without a device class, and a power in a unit Home Assistant cannot
    convert from. Stored anyway, Home Assistant would ignore it, and the
    action would have said it worked.
    """
    with pytest.raises(
        HomeAssistantError,
        match=re.escape(f"cannot show {entity_id} in another unit"),
    ):
        await async_call(
            hass,
            hass_admin_user,
            ACTION,
            {"entity_id": entity_id, "unit_of_measurement": "kW"},
        )

    assert "unit_of_measurement" not in options(hass, entity_id, DOMAIN)


@pytest.mark.usefixtures("sensors")
async def test_null_goes_back_to_the_integration_unit(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test null takes the unit away, and the sensor shows watts again."""
    await async_call(
        hass, hass_admin_user, ACTION, {"entity_id": POWER, "unit_of_measurement": "kW"}
    )
    await async_call(
        hass, hass_admin_user, ACTION, {"entity_id": POWER, "unit_of_measurement": None}
    )

    assert "unit_of_measurement" not in options(hass, POWER, DOMAIN)
    assert _shown(hass, POWER) == ("1500", "W")


@pytest.mark.usefixtures("sensors")
async def test_for_admins_only(
    hass: HomeAssistant, hass_read_only_user: MockUser
) -> None:
    """Test somebody who is not an admin cannot change it, like in the UI."""
    with pytest.raises(Unauthorized):
        await async_call(
            hass,
            hass_read_only_user,
            ACTION,
            {"entity_id": POWER, "unit_of_measurement": "kW"},
        )

    assert "unit_of_measurement" not in options(hass, POWER, DOMAIN)


@pytest.mark.usefixtures("sensors")
async def test_an_unknown_entity_changes_nothing(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test an unknown sensor late in the list leaves the first one alone."""
    with pytest.raises(HomeAssistantError, match=re.escape("sensor.nope")):
        await async_call(
            hass,
            hass_admin_user,
            ACTION,
            {"entity_id": [POWER, "sensor.nope"], "unit_of_measurement": "kW"},
        )

    assert "unit_of_measurement" not in options(hass, POWER, DOMAIN)


@pytest.mark.usefixtures("sensors")
async def test_a_sensor_that_is_not_loaded(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a unit is refused for a sensor that is not loaded, null is not.

    Only the sensor itself knows what it converts by. Taking the setting
    away needs nothing from it.
    """
    ghost = (
        er.async_get(hass)
        .async_get_or_create(DOMAIN, "gone", "ghost", suggested_object_id="ghost")
        .entity_id
    )
    er.async_get(hass).async_update_entity_options(
        ghost, DOMAIN, {"unit_of_measurement": "kW"}
    )

    with pytest.raises(HomeAssistantError, match="is not loaded right now"):
        await async_call(
            hass,
            hass_admin_user,
            ACTION,
            {"entity_id": ghost, "unit_of_measurement": "W"},
        )
    await async_call(
        hass, hass_admin_user, ACTION, {"entity_id": ghost, "unit_of_measurement": None}
    )

    assert options(hass, ghost, DOMAIN) == {}
