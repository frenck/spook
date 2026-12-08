"""Tests for the alarm control panel set_default_code service."""
# pylint: disable=redefined-outer-name

from __future__ import annotations

import logging
from typing import TYPE_CHECKING

import pytest

from homeassistant.components.alarm_control_panel import (
    DOMAIN,
    AlarmControlPanelEntity,
    AlarmControlPanelEntityFeature,
    AlarmControlPanelState,
    CodeFormat,
)
from homeassistant.exceptions import Unauthorized

from custom_components.spook.ectoplasms.alarm_control_panel.services import (
    set_default_code,
)
from tests.controls.entity_settings_helpers import (
    async_call,
    async_set_up_entities,
    options,
    spook_log,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from pytest_homeassistant.common import MockUser

pytestmark = pytest.mark.usefixtures("spook_translations")

HOUSE = "alarm_control_panel.house"
GARDEN = "alarm_control_panel.garden"
ACTION = "alarm_control_panel.set_default_code"
KEYPAD = "5921"


class _Panel(AlarmControlPanelEntity):
    """An alarm panel that remembers the code it was armed with."""

    _attr_should_poll = False
    _attr_alarm_state = AlarmControlPanelState.DISARMED
    _attr_supported_features = AlarmControlPanelEntityFeature.ARM_AWAY

    def __init__(self, name: str, code_format: CodeFormat | None) -> None:
        """Initialize the panel."""
        self._attr_name = name
        self._attr_unique_id = name.lower()
        self._attr_code_format = code_format
        self.armed_with: str | None = None

    async def async_alarm_arm_away(self, code: str | None = None) -> None:
        """Arm, and keep the code it got."""
        self.armed_with = code
        self._attr_alarm_state = AlarmControlPanelState.ARMED_AWAY
        self.async_write_ha_state()


@pytest.fixture
async def panels(hass: HomeAssistant) -> tuple[_Panel, _Panel]:
    """Set up a house alarm with a keypad, and a garden one without a format."""
    panels = (_Panel("House", CodeFormat.NUMBER), _Panel("Garden", None))
    await async_set_up_entities(hass, {DOMAIN: list(panels)})
    set_default_code.SpookService(hass).async_register()
    return panels


@pytest.fixture
def house(panels: tuple[_Panel, _Panel]) -> _Panel:
    """Return the house alarm."""
    return panels[0]


@pytest.fixture
def garden(panels: tuple[_Panel, _Panel]) -> _Panel:
    """Return the garden alarm."""
    return panels[1]


async def test_the_alarm_arms_with_the_default_code(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    house: _Panel,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Test the code is stored, used when arming without one, and Spook logs none."""
    caplog.set_level(logging.DEBUG)

    await async_call(
        hass, hass_admin_user, ACTION, {"entity_id": HOUSE, "default_code": KEYPAD}
    )
    await hass.services.async_call(
        DOMAIN, "alarm_arm_away", {"entity_id": HOUSE}, blocking=True
    )

    assert options(hass, HOUSE, DOMAIN) == {"default_code": KEYPAD}
    assert house.armed_with == KEYPAD
    assert KEYPAD not in spook_log(caplog)


@pytest.mark.usefixtures("house")
async def test_null_takes_the_code_away(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test null clears the code."""
    for code in (KEYPAD, None):
        await async_call(
            hass, hass_admin_user, ACTION, {"entity_id": HOUSE, "default_code": code}
        )

    assert options(hass, HOUSE, DOMAIN) == {}


async def test_a_panel_without_a_code_format_takes_one(
    hass: HomeAssistant, hass_admin_user: MockUser, garden: _Panel
) -> None:
    """Test a panel without a code format still gets, and uses, a default code.

    Home Assistant hands an alarm panel its default code whatever its code
    format says. One that asks for a code to arm without saying in which
    format, like an MQTT panel, cannot be armed without it.
    """
    await async_call(
        hass,
        hass_admin_user,
        ACTION,
        {"entity_id": [HOUSE, GARDEN], "default_code": KEYPAD},
    )
    await hass.services.async_call(
        DOMAIN, "alarm_arm_away", {"entity_id": GARDEN}, blocking=True
    )

    assert options(hass, GARDEN, DOMAIN) == {"default_code": KEYPAD}
    assert garden.armed_with == KEYPAD


@pytest.mark.usefixtures("house")
async def test_for_admins_only(
    hass: HomeAssistant, hass_read_only_user: MockUser
) -> None:
    """Test somebody who is not an admin cannot set a code."""
    with pytest.raises(Unauthorized):
        await async_call(
            hass,
            hass_read_only_user,
            ACTION,
            {"entity_id": HOUSE, "default_code": KEYPAD},
        )

    assert options(hass, HOUSE, DOMAIN) == {}
