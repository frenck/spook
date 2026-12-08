"""Tests for the number set_unit_of_measurement service."""
# pylint: disable=redefined-outer-name

from __future__ import annotations

import re
from typing import TYPE_CHECKING

import pytest

from homeassistant.components.number import DOMAIN, NumberDeviceClass, NumberEntity
from homeassistant.const import UnitOfPower
from homeassistant.exceptions import HomeAssistantError, Unauthorized
from homeassistant.helpers import entity_registry as er

from custom_components.spook.ectoplasms.number.services import set_unit_of_measurement
from tests.controls.entity_settings_helpers import (
    async_call,
    async_set_up_entities,
    options,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from pytest_homeassistant.common import MockUser

pytestmark = pytest.mark.usefixtures("spook_translations")

LIMIT = "number.charge_limit"
ACTION = "number.set_unit_of_measurement"


class _PowerLimit(NumberEntity):
    """The power a charger may draw, set in watts."""

    _attr_should_poll = False
    _attr_name = "Charge limit"
    _attr_unique_id = "charge_limit"
    _attr_device_class = NumberDeviceClass.POWER
    _attr_native_unit_of_measurement = UnitOfPower.WATT
    _attr_native_min_value = 0
    _attr_native_max_value = 11000
    _attr_native_value = 4000


@pytest.fixture
async def charger(hass: HomeAssistant) -> None:
    """Set up a charger with its power limit, and the action."""
    await async_set_up_entities(hass, {DOMAIN: [_PowerLimit()]})
    set_unit_of_measurement.SpookService(hass).async_register()


@pytest.mark.usefixtures("charger")
async def test_a_power_limit_in_kilowatts(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the unit lands merged in the options, and the state is converted."""
    er.async_get(hass).async_update_entity_options(LIMIT, DOMAIN, {"kept": True})

    await async_call(
        hass, hass_admin_user, ACTION, {"entity_id": LIMIT, "unit_of_measurement": "kW"}
    )

    assert options(hass, LIMIT, DOMAIN) == {"kept": True, "unit_of_measurement": "kW"}
    state = hass.states.get(LIMIT)
    assert state is not None
    assert (state.state, state.attributes["unit_of_measurement"]) == ("4.0", "kW")


@pytest.mark.usefixtures("charger")
async def test_a_unit_of_another_kind_is_refused(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a unit Home Assistant does not convert a power to changes nothing."""
    with pytest.raises(
        HomeAssistantError,
        match=re.escape("Home Assistant cannot show number.charge_limit in °F"),
    ):
        await async_call(
            hass,
            hass_admin_user,
            ACTION,
            {"entity_id": LIMIT, "unit_of_measurement": "°F"},
        )

    assert options(hass, LIMIT, DOMAIN) == {}


@pytest.mark.usefixtures("charger")
async def test_null_takes_the_unit_away(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test null goes back to watts."""
    await async_call(
        hass, hass_admin_user, ACTION, {"entity_id": LIMIT, "unit_of_measurement": "kW"}
    )
    await async_call(
        hass, hass_admin_user, ACTION, {"entity_id": LIMIT, "unit_of_measurement": None}
    )

    assert options(hass, LIMIT, DOMAIN) == {}
    state = hass.states.get(LIMIT)
    assert state is not None
    assert state.attributes["unit_of_measurement"] == "W"


@pytest.mark.usefixtures("charger")
async def test_for_admins_only(
    hass: HomeAssistant, hass_read_only_user: MockUser
) -> None:
    """Test somebody who is not an admin cannot change it."""
    with pytest.raises(Unauthorized):
        await async_call(
            hass,
            hass_read_only_user,
            ACTION,
            {"entity_id": LIMIT, "unit_of_measurement": "kW"},
        )

    assert options(hass, LIMIT, DOMAIN) == {}


@pytest.mark.usefixtures("charger")
async def test_an_unknown_number_changes_nothing(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test an unknown number in the list leaves the known one alone."""
    with pytest.raises(HomeAssistantError, match=re.escape("number.nope")):
        await async_call(
            hass,
            hass_admin_user,
            ACTION,
            {"entity_id": [LIMIT, "number.nope"], "unit_of_measurement": "kW"},
        )

    assert options(hass, LIMIT, DOMAIN) == {}
