"""Tests for the input_button.update action.

The shared base is tested in depth with the input number. These pin that it
is wired to the input button, and its fields.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import pytest

from homeassistant.components.input_button import DOMAIN
from homeassistant.exceptions import ServiceValidationError

from custom_components.spook.ectoplasms.input_button.services import update
from tests.stored_helper_helpers import async_change, async_set_up, async_stored

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("spook_translations")

DOORBELL = "input_button.doorbell"


@pytest.fixture(autouse=True)
async def _buttons(hass: HomeAssistant, hass_storage: dict[str, Any]) -> None:
    """Set up a button made in the UI, one from YAML, and the action."""
    await async_set_up(
        hass,
        hass_storage,
        DOMAIN,
        [{"id": "doorbell", "name": "Doorbell", "icon": "mdi:doorbell"}],
        {"from_yaml": {"name": "From YAML"}},
        update,
    )


async def test_a_change_is_stored_and_the_rest_stays(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """The new icon is stored; the name and the entity ID stay."""
    await async_change(hass, DOMAIN, "update", DOORBELL, icon="mdi:bell-ring")

    state = hass.states.get(DOORBELL)
    assert (state.name, state.attributes["icon"]) == ("Doorbell", "mdi:bell-ring")
    assert (await async_stored(hass, hass_storage, DOMAIN))["doorbell"] == {
        "id": "doorbell",
        "name": "Doorbell",
        "icon": "mdi:bell-ring",
    }


async def test_one_from_yaml_is_refused(hass: HomeAssistant) -> None:
    """Only a button made in the UI is stored where this can change it."""
    with pytest.raises(
        ServiceValidationError, match=r"input_button\.from_yaml is set up in YAML"
    ):
        await async_change(
            hass, DOMAIN, "update", "input_button.from_yaml", name="Something else"
        )


async def test_null_takes_the_icon_away(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """Back to the icon every button has."""
    await async_change(hass, DOMAIN, "update", DOORBELL, icon=None)

    assert "icon" not in hass.states.get(DOORBELL).attributes
    assert (await async_stored(hass, hass_storage, DOMAIN))["doorbell"] == {
        "id": "doorbell",
        "name": "Doorbell",
    }
