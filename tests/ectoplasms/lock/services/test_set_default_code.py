"""Tests for the lock set_default_code service."""
# pylint: disable=redefined-outer-name

from __future__ import annotations

import logging
import re
from typing import TYPE_CHECKING, Any

import pytest

from homeassistant.components.lock import DOMAIN, LockEntity
from homeassistant.exceptions import HomeAssistantError, Unauthorized
from homeassistant.helpers import entity_registry as er

from custom_components.spook.ectoplasms.lock.services import set_default_code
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

FRONT_DOOR = "lock.front_door"
SHED = "lock.shed"
ACTION = "lock.set_default_code"
# Unlikely to turn up in a log line by chance.
KEYPAD = "8264"


class _Lock(LockEntity):
    """A lock that remembers the code it was unlocked with."""

    _attr_should_poll = False
    _attr_is_locked = True

    def __init__(self, name: str, code_format: str | None) -> None:
        """Initialize the lock."""
        self._attr_name = name
        self._attr_unique_id = name.lower().replace(" ", "_")
        self._attr_code_format = code_format
        self.unlocked_with: str | None = None

    async def async_unlock(self, **kwargs: Any) -> None:
        """Unlock, and keep the code it got."""
        self.unlocked_with = kwargs.get("code")
        self._attr_is_locked = False
        self.async_write_ha_state()


@pytest.fixture
async def front_door(hass: HomeAssistant) -> _Lock:
    """Set up a front door lock with a four digit code, a shed without one."""
    front_door = _Lock("Front door", r"^\d{4}$")
    await async_set_up_entities(hass, {DOMAIN: [front_door, _Lock("Shed", None)]})
    set_default_code.SpookService(hass).async_register()
    return front_door


async def test_the_front_door_unlocks_without_asking(
    hass: HomeAssistant, hass_admin_user: MockUser, front_door: _Lock
) -> None:
    """Test the code lands merged in the options, and the lock uses it."""
    er.async_get(hass).async_update_entity_options(FRONT_DOOR, DOMAIN, {"kept": 1})

    await async_call(
        hass, hass_admin_user, ACTION, {"entity_id": FRONT_DOOR, "default_code": KEYPAD}
    )
    await hass.services.async_call(
        DOMAIN, "unlock", {"entity_id": FRONT_DOOR}, blocking=True
    )

    assert options(hass, FRONT_DOOR, DOMAIN) == {"kept": 1, "default_code": KEYPAD}
    assert front_door.unlocked_with == KEYPAD


@pytest.mark.parametrize("cleared", [None, ""])
@pytest.mark.usefixtures("front_door")
async def test_null_or_empty_takes_the_code_away(
    hass: HomeAssistant, hass_admin_user: MockUser, cleared: str | None
) -> None:
    """Test both ways the code is taken away, like the dialog's empty field."""
    await async_call(
        hass, hass_admin_user, ACTION, {"entity_id": FRONT_DOOR, "default_code": KEYPAD}
    )
    await async_call(
        hass,
        hass_admin_user,
        ACTION,
        {"entity_id": FRONT_DOOR, "default_code": cleared},
    )

    assert options(hass, FRONT_DOOR, DOMAIN) == {}


@pytest.mark.usefixtures("front_door")
async def test_a_code_that_does_not_fit_is_refused_without_saying_it(
    hass: HomeAssistant, hass_admin_user: MockUser, caplog: pytest.LogCaptureFixture
) -> None:
    """Test a code the lock would never use changes nothing, and stays secret.

    The lock only uses a default code that matches its format. The error says
    which lock and which format, never the code that was asked for.
    """
    caplog.set_level(logging.DEBUG)
    wrong = "secret-word"

    with pytest.raises(HomeAssistantError, match=re.escape(FRONT_DOOR)) as err:
        await async_call(
            hass,
            hass_admin_user,
            ACTION,
            {"entity_id": FRONT_DOOR, "default_code": wrong},
        )

    assert wrong not in str(err.value)
    assert wrong not in spook_log(caplog)
    assert options(hass, FRONT_DOOR, DOMAIN) == {}


@pytest.mark.usefixtures("front_door")
async def test_spook_logs_no_code(
    hass: HomeAssistant, hass_admin_user: MockUser, caplog: pytest.LogCaptureFixture
) -> None:
    """Test Spook's own loggers never write the code, even at debug level.

    Home Assistant logs the data of every action call at debug level itself,
    code included. That one Spook cannot keep a code out of.
    """
    caplog.set_level(logging.DEBUG)

    await async_call(
        hass, hass_admin_user, ACTION, {"entity_id": FRONT_DOOR, "default_code": KEYPAD}
    )

    assert KEYPAD not in spook_log(caplog)


@pytest.mark.usefixtures("front_door")
async def test_a_lock_without_a_code_is_refused(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a lock that takes no code is refused, with the lock before it.

    The lock would store it and never use it.
    """
    with pytest.raises(
        HomeAssistantError, match=re.escape(f"{SHED} does not take a code")
    ):
        await async_call(
            hass,
            hass_admin_user,
            ACTION,
            {"entity_id": [FRONT_DOOR, SHED], "default_code": KEYPAD},
        )

    assert options(hass, FRONT_DOOR, DOMAIN) == {}
    assert options(hass, SHED, DOMAIN) == {}


@pytest.mark.usefixtures("front_door")
async def test_for_admins_only(
    hass: HomeAssistant, hass_read_only_user: MockUser
) -> None:
    """Test somebody who is not an admin cannot set a code."""
    with pytest.raises(Unauthorized):
        await async_call(
            hass,
            hass_read_only_user,
            ACTION,
            {"entity_id": FRONT_DOOR, "default_code": KEYPAD},
        )

    assert options(hass, FRONT_DOOR, DOMAIN) == {}


@pytest.mark.usefixtures("front_door")
async def test_an_unknown_lock_changes_nothing(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test an unknown lock in the list leaves the known one alone."""
    with pytest.raises(HomeAssistantError, match=re.escape("lock.nope")):
        await async_call(
            hass,
            hass_admin_user,
            ACTION,
            {"entity_id": [FRONT_DOOR, "lock.nope"], "default_code": KEYPAD},
        )

    assert options(hass, FRONT_DOOR, DOMAIN) == {}
