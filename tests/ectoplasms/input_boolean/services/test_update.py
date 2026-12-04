"""Tests for the input_boolean.update action.

The shared base is tested in depth with the input number. These pin that it
is wired to the input boolean, and its fields.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import pytest
import voluptuous as vol

from homeassistant.components.input_boolean import DOMAIN
from homeassistant.exceptions import ServiceValidationError

from custom_components.spook.ectoplasms.input_boolean.services import update
from tests.stored_helper_helpers import async_change, async_set_up, async_stored

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("spook_translations")

GUEST_MODE = "input_boolean.guest_mode"


@pytest.fixture(autouse=True)
async def _toggles(hass: HomeAssistant, hass_storage: dict[str, Any]) -> None:
    """Set up a toggle made in the UI, one from YAML, and the action."""
    await async_set_up(
        hass,
        hass_storage,
        DOMAIN,
        [{"id": "guest_mode", "name": "Guest mode", "icon": "mdi:account"}],
        {"from_yaml": {"name": "From YAML"}},
        update,
    )


async def test_a_change_is_stored_and_the_rest_stays(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """The new name and initial value are stored; the icon and the ID stay."""
    await async_change(
        hass, DOMAIN, "update", GUEST_MODE, name="Guests staying", initial=True
    )

    assert hass.states.get(GUEST_MODE).name == "Guests staying"
    assert (await async_stored(hass, hass_storage, DOMAIN))["guest_mode"] == {
        "id": "guest_mode",
        "name": "Guests staying",
        "initial": True,
        "icon": "mdi:account",
    }


async def test_one_from_yaml_is_refused(hass: HomeAssistant) -> None:
    """Only a toggle made in the UI is stored where this can change it."""
    with pytest.raises(
        ServiceValidationError, match=r"input_boolean\.from_yaml is set up in YAML"
    ):
        await async_change(
            hass, DOMAIN, "update", "input_boolean.from_yaml", icon="mdi:bed"
        )


async def test_null_takes_the_initial_value_away_again(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """Without one, a restart picks up where the toggle was."""
    await async_change(hass, DOMAIN, "update", GUEST_MODE, initial=True)

    await async_change(hass, DOMAIN, "update", GUEST_MODE, initial=None, icon=None)

    assert (await async_stored(hass, hass_storage, DOMAIN))["guest_mode"] == {
        "id": "guest_mode",
        "name": "Guest mode",
    }


async def test_null_does_not_take_the_name_away(hass: HomeAssistant) -> None:
    """Home Assistant needs a name: refused before anything is looked at."""
    with pytest.raises(vol.Invalid):
        await async_change(hass, DOMAIN, "update", GUEST_MODE, name=None)

    assert hass.states.get(GUEST_MODE).name == "Guest mode"


async def test_a_name_of_only_spaces_is_refused(hass: HomeAssistant) -> None:
    """Not empty to Home Assistant, but nothing to pick it by either."""
    with pytest.raises(vol.Invalid, match="cannot be empty"):
        await async_change(hass, DOMAIN, "update", GUEST_MODE, name="   ")

    assert hass.states.get(GUEST_MODE).name == "Guest mode"
