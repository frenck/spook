"""Tests for the input_text.update action.

The shared base is tested in depth with the input number. These pin what is
the input text's own: its lengths are checked as a whole.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import pytest

from homeassistant.components.input_text import DOMAIN
from homeassistant.exceptions import ServiceValidationError

from custom_components.spook.ectoplasms.input_text.services import update
from tests.stored_helper_helpers import async_change, async_set_up, async_stored

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("spook_translations")

WIFI = "input_text.guest_wifi_password"
# Stored the way the settings dialog makes it: no initial value.
STORED = {
    "id": "guest_wifi_password",
    "name": "Guest WiFi password",
    "min": 0,
    "max": 100,
    "mode": "text",
}


@pytest.fixture(autouse=True)
async def _texts(hass: HomeAssistant, hass_storage: dict[str, Any]) -> None:
    """Set up an input text made in the UI, one from YAML, and the action."""
    await async_set_up(
        hass,
        hass_storage,
        DOMAIN,
        [dict(STORED)],
        {"from_yaml": {"name": "From YAML"}},
        update,
    )


async def test_a_change_is_stored_and_the_rest_stays(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """Hidden like a password, at least eight long; the rest stays."""
    await async_change(hass, DOMAIN, "update", WIFI, mode="password", min=8)

    assert hass.states.get(WIFI).attributes["mode"] == "password"
    assert (await async_stored(hass, hass_storage, DOMAIN))["guest_wifi_password"] == {
        **STORED,
        "mode": "password",
        "min": 8,
    }


async def test_a_change_home_assistant_refuses_changes_nothing(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """A shortest above the longest it has: checked as a whole, and refused."""
    with pytest.raises(ServiceValidationError, match="not greater than min len"):
        await async_change(hass, DOMAIN, "update", WIFI, min=120)

    assert (await async_stored(hass, hass_storage, DOMAIN))[
        "guest_wifi_password"
    ] == STORED


async def test_one_from_yaml_is_refused(hass: HomeAssistant) -> None:
    """Only a helper made in the UI is stored where this can change it."""
    with pytest.raises(
        ServiceValidationError, match=r"input_text\.from_yaml is set up in YAML"
    ):
        await async_change(hass, DOMAIN, "update", "input_text.from_yaml", max=20)


async def test_null_takes_the_pattern_away(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """Set, then taken away again: stored as it was made."""
    await async_change(hass, DOMAIN, "update", WIFI, pattern="[a-z]+", icon="mdi:wifi")

    await async_change(hass, DOMAIN, "update", WIFI, pattern=None, icon=None)

    assert hass.states.get(WIFI).attributes["pattern"] is None
    stored = await async_stored(hass, hass_storage, DOMAIN)
    assert stored["guest_wifi_password"] == STORED
