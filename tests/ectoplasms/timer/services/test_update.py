"""Tests for the timer.update action.

The shared base is tested in depth with the input number. These pin what is
the timer's own: the duration is stored the way Home Assistant stores it,
and a running timer keeps running.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import pytest
import voluptuous as vol

from homeassistant.components.timer import DOMAIN
from homeassistant.exceptions import ServiceValidationError

from custom_components.spook.ectoplasms.timer.services import update
from tests.stored_helper_helpers import async_change, async_set_up, async_stored

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("spook_translations")

BATHROOM_FAN = "timer.bathroom_fan"
STORED = {
    "id": "bathroom_fan",
    "name": "Bathroom fan",
    "duration": "0:10:00",
    "restore": True,
    "icon": "mdi:fan-clock",
}


@pytest.fixture(autouse=True)
async def _timers(hass: HomeAssistant, hass_storage: dict[str, Any]) -> None:
    """Set up a timer made in the UI, one from YAML, and the action."""
    await async_set_up(
        hass,
        hass_storage,
        DOMAIN,
        [dict(STORED)],
        {"from_yaml": {"duration": 60}},
        update,
    )


async def test_a_new_duration_is_stored_and_the_rest_stays(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """Twenty minutes, however it is written, stored as Home Assistant does."""
    await async_change(hass, DOMAIN, "update", BATHROOM_FAN, duration={"minutes": 20})

    assert hass.states.get(BATHROOM_FAN).attributes["duration"] == "0:20:00"
    assert (await async_stored(hass, hass_storage, DOMAIN))["bathroom_fan"] == {
        **STORED,
        "duration": "0:20:00",
    }


async def test_a_running_timer_keeps_running(hass: HomeAssistant) -> None:
    """The new duration is for the next start; this run keeps its own."""
    await hass.services.async_call(
        DOMAIN, "start", {"entity_id": BATHROOM_FAN}, blocking=True
    )

    await async_change(hass, DOMAIN, "update", BATHROOM_FAN, duration="00:20:00")

    state = hass.states.get(BATHROOM_FAN)
    assert state.state == "active"
    assert state.attributes["duration"] == "0:10:00"

    await hass.services.async_call(
        DOMAIN, "cancel", {"entity_id": BATHROOM_FAN}, blocking=True
    )
    assert hass.states.get(BATHROOM_FAN).attributes["duration"] == "0:20:00"


async def test_one_from_yaml_is_refused(hass: HomeAssistant) -> None:
    """Only a timer made in the UI is stored where this can change it."""
    with pytest.raises(
        ServiceValidationError, match=r"timer\.from_yaml is set up in YAML"
    ):
        await async_change(
            hass, DOMAIN, "update", "timer.from_yaml", duration="00:02:00"
        )


async def test_null_takes_the_icon_away(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """Back to the icon every timer has; the rest stays."""
    await async_change(hass, DOMAIN, "update", BATHROOM_FAN, icon=None)

    assert "icon" not in hass.states.get(BATHROOM_FAN).attributes
    stored = (await async_stored(hass, hass_storage, DOMAIN))["bathroom_fan"]
    assert stored == {key: value for key, value in STORED.items() if key != "icon"}


@pytest.mark.parametrize("name", ["", "   "])
async def test_an_empty_name_is_refused(hass: HomeAssistant, name: str) -> None:
    """Home Assistant takes it for a timer; a timer without a name is lost."""
    with pytest.raises(vol.Invalid, match="cannot be empty"):
        await async_change(hass, DOMAIN, "update", BATHROOM_FAN, name=name)

    assert hass.states.get(BATHROOM_FAN).name == "Bathroom fan"
