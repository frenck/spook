"""Tests for Spook's Home Assistant buttons."""

from __future__ import annotations

from typing import TYPE_CHECKING

import pytest
from homeassistant.components.homeassistant import (
    DOMAIN,
    SERVICE_HOMEASSISTANT_RESTART,
    SERVICE_RELOAD_ALL,
)
from homeassistant.core import Context, HomeAssistant, ServiceCall
from homeassistant.exceptions import Unauthorized
from homeassistant.helpers.service import async_register_admin_service

from custom_components.spook.ectoplasms.homeassistant.button import (
    BUTTONS,
    HomeAssistantSpookButtonEntity,
)

if TYPE_CHECKING:
    from pytest_homeassistant_custom_component.common import MockUser

ACTION_OF_BUTTON = {
    "restart": SERVICE_HOMEASSISTANT_RESTART,
    "reload": SERVICE_RELOAD_ALL,
}


def _register_admin_actions(hass: HomeAssistant) -> list[ServiceCall]:
    """Register stand-ins for the restart and reload actions, admin only like Core's."""
    calls: list[ServiceCall] = []

    async def _record(call: ServiceCall) -> None:
        calls.append(call)

    for action in ACTION_OF_BUTTON.values():
        async_register_admin_service(hass, DOMAIN, action, _record)

    return calls


def _button(hass: HomeAssistant, key: str) -> HomeAssistantSpookButtonEntity:
    """Return the Spook button with the given key, attached to Home Assistant."""
    description = next(button for button in BUTTONS if button.key == key)
    entity = HomeAssistantSpookButtonEntity(description)
    entity.hass = hass
    return entity


@pytest.mark.parametrize("key", ACTION_OF_BUTTON)
async def test_press_by_user_who_is_not_an_administrator_is_refused(
    hass: HomeAssistant,
    hass_read_only_user: MockUser,
    key: str,
) -> None:
    """Test a person who is not an administrator cannot restart or reload."""
    calls = _register_admin_actions(hass)
    button = _button(hass, key)
    button.async_set_context(Context(user_id=hass_read_only_user.id))

    with pytest.raises(Unauthorized):
        await button.async_press()

    assert not calls


@pytest.mark.parametrize("key", ACTION_OF_BUTTON)
async def test_press_by_administrator_calls_the_action(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    key: str,
) -> None:
    """Test an administrator's press runs the action, with their context."""
    calls = _register_admin_actions(hass)
    button = _button(hass, key)
    context = Context(user_id=hass_admin_user.id)
    button.async_set_context(context)

    await button.async_press()

    assert [call.service for call in calls] == [ACTION_OF_BUTTON[key]]
    assert calls[0].context is context


@pytest.mark.parametrize("key", ACTION_OF_BUTTON)
async def test_press_without_a_user_calls_the_action(
    hass: HomeAssistant,
    key: str,
) -> None:
    """Test a press without a person behind it, like an automation's, still works."""
    calls = _register_admin_actions(hass)
    button = _button(hass, key)

    await button.async_press()

    assert [call.service for call in calls] == [ACTION_OF_BUTTON[key]]
