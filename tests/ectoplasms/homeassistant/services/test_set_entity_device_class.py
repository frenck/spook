"""Tests for the homeassistant set_entity_device_class service."""
# pylint: disable=redefined-outer-name

from __future__ import annotations

import re
from typing import TYPE_CHECKING, Any

import pytest

from homeassistant.components.switch import SwitchEntity
from homeassistant.exceptions import HomeAssistantError, Unauthorized
from homeassistant.helpers import entity_registry as er

from custom_components.spook.ectoplasms.homeassistant.services import (
    set_entity_device_class,
)
from tests.controls.entity_settings_helpers import async_call, async_set_up_entities

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from pytest_homeassistant.common import MockUser

pytestmark = pytest.mark.usefixtures("spook_translations")

HEATER = "switch.heater_plug"
ACTION = "homeassistant.set_entity_device_class"


class _Plug(SwitchEntity):
    """A smart plug, which its integration calls a switch."""

    _attr_should_poll = False
    _attr_name = "Heater plug"
    _attr_unique_id = "heater_plug"
    _attr_is_on = False

    async def async_turn_on(self, **kwargs: Any) -> None:
        """Turn on."""

    async def async_turn_off(self, **kwargs: Any) -> None:
        """Turn off."""


@pytest.fixture
async def plug(hass: HomeAssistant) -> None:
    """Set up the plug the heater is on, and the action."""
    await async_set_up_entities(hass, {"switch": [_Plug()]})
    set_entity_device_class.SpookService(hass).async_register()


def _entry(hass: HomeAssistant, entity_id: str) -> er.RegistryEntry:
    """Return the registry entry of an entity."""
    entry = er.async_get(hass).async_get(entity_id)
    assert entry is not None
    return entry


def _registered(hass: HomeAssistant, domain: str, object_id: str, **kwargs: Any) -> str:
    """Register an entity without setting it up, and return its ID."""
    return (
        er.async_get(hass)
        .async_get_or_create(
            domain, "test", object_id, suggested_object_id=object_id, **kwargs
        )
        .entity_id
    )


@pytest.mark.usefixtures("plug")
async def test_the_heater_plug_shows_as_an_outlet(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the choice is the user's device class, and the state shows it."""
    await async_call(
        hass, hass_admin_user, ACTION, {"entity_id": HEATER, "device_class": "outlet"}
    )

    entry = _entry(hass, HEATER)
    assert entry.device_class == "outlet"
    assert entry.original_device_class is None
    state = hass.states.get(HEATER)
    assert state is not None
    assert state.attributes["device_class"] == "outlet"


@pytest.mark.usefixtures("plug")
async def test_null_goes_back_to_the_integration(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test null takes the choice away."""
    for device_class in ("outlet", None):
        await async_call(
            hass,
            hass_admin_user,
            ACTION,
            {"entity_id": HEATER, "device_class": device_class},
        )

    assert _entry(hass, HEATER).device_class is None


@pytest.mark.usefixtures("plug")
async def test_binary_sensors_and_covers_too(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the other domains with Show as, and picking the integration's own.

    The integration's own is stored as no choice, the way the dialog does,
    so a later change by the integration comes through.
    """
    contact = _registered(
        hass, "binary_sensor", "back_door", original_device_class="door"
    )
    garage = _registered(hass, "cover", "garage")
    er.async_get(hass).async_update_entity(contact, device_class="opening")

    await async_call(
        hass, hass_admin_user, ACTION, {"entity_id": contact, "device_class": "door"}
    )
    await async_call(
        hass, hass_admin_user, ACTION, {"entity_id": garage, "device_class": "garage"}
    )

    assert _entry(hass, contact).device_class is None
    assert _entry(hass, garage).device_class == "garage"


@pytest.mark.usefixtures("plug")
async def test_a_domain_without_show_as_changes_nothing(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a light in the list refuses the call, the plug before it included."""
    lamp = _registered(hass, "light", "lamp")

    with pytest.raises(HomeAssistantError, match=re.escape(f"{lamp} has no Show as")):
        await async_call(
            hass,
            hass_admin_user,
            ACTION,
            {"entity_id": [HEATER, lamp], "device_class": "outlet"},
        )

    assert _entry(hass, HEATER).device_class is None
    assert _entry(hass, lamp).device_class is None


@pytest.mark.usefixtures("plug")
async def test_a_device_class_of_another_domain_is_refused(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a switch cannot be shown as a garage door, which only covers are."""
    with pytest.raises(
        HomeAssistantError,
        match=re.escape(
            f"{HEATER} cannot be shown as garage. It can be shown as: outlet, switch"
        ),
    ):
        await async_call(
            hass,
            hass_admin_user,
            ACTION,
            {"entity_id": HEATER, "device_class": "garage"},
        )

    assert _entry(hass, HEATER).device_class is None


@pytest.mark.usefixtures("plug")
async def test_for_admins_only(
    hass: HomeAssistant, hass_read_only_user: MockUser
) -> None:
    """Test somebody who is not an admin cannot change it."""
    with pytest.raises(Unauthorized):
        await async_call(
            hass,
            hass_read_only_user,
            ACTION,
            {"entity_id": HEATER, "device_class": "outlet"},
        )

    assert _entry(hass, HEATER).device_class is None
