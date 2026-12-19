"""Tests for the spook.history action.

A real recorder with the front door's history written at moments the test
picks. The action asks the recorder directly, so it also sees what is
still in the recorder's queue.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.components.recorder.common import (
    async_wait_recording_done,
)

from homeassistant.core import Context
from homeassistant.exceptions import ServiceValidationError, Unauthorized
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util

from custom_components.spook.const import DOMAIN
from custom_components.spook.ectoplasms.spook.services.history import SpookService
import pytest

# Importing Spook puts it in `sys.modules`, which is what lets Home Assistant's
# loader resolve the integration.
import custom_components.spook  # noqa: F401  # pylint: disable=unused-import

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

DOOR = "binary_sensor.front_door"


@pytest.fixture(autouse=True)
def auto_enable_custom_integrations(
    recorder_db_url: str,
    enable_custom_integrations: None,
) -> None:
    """Prepare the recorder's database before Home Assistant starts."""
    _ = recorder_db_url, enable_custom_integrations


@pytest.fixture(autouse=True)
async def recorder(
    recorder_mock: Any, hass: HomeAssistant, spook_translations: None
) -> None:
    """Start Home Assistant with a recorder, and register the action."""
    _ = recorder_mock, spook_translations
    assert await async_setup_component(hass, "homeassistant", {})
    SpookService(hass).async_register()


@pytest.fixture
async def door(hass: HomeAssistant, freezer: FrozenDateTimeFactory) -> datetime:
    """Give the front door history: open from 10 to 20 minutes, asked at 30."""
    began = dt_util.utcnow()
    for minutes, state in ((1, "off"), (10, "on"), (20, "off")):
        freezer.move_to(began + timedelta(minutes=minutes))
        hass.states.async_set(DOOR, state)
    await async_wait_recording_done(hass)
    freezer.move_to(began + timedelta(minutes=30))
    return began


async def _history(
    hass: HomeAssistant, context: Context | None = None, **data: Any
) -> dict[str, Any]:
    """Call the action and hand back its response."""
    return await hass.services.async_call(  # type: ignore[return-value]
        DOMAIN,
        "history",
        {"entity_id": DOOR, "state": "on", **data},
        blocking=True,
        return_response=True,
        context=context,
    )


async def test_answers_all_four(hass: HomeAssistant, door: datetime) -> None:
    """Test the action answers every question, with the window it looked at."""
    response = await _history(hass, window={"in_the_last": {"minutes": 25}})

    assert response == {
        "was": True,
        "time_spent": 600,
        "how_often": 1,
        "last_time": (door + timedelta(minutes=20)).isoformat(),
        "window_start": (door + timedelta(minutes=5)).isoformat(),
        "window_end": (door + timedelta(minutes=30)).isoformat(),
    }


async def test_nothing_found(hass: HomeAssistant, door: datetime) -> None:
    """Test a window without the state answers no, zero and null."""
    _ = door
    response = await _history(hass, window={"in_the_last": {"minutes": 5}})

    assert response["was"] is False
    assert response["time_spent"] == 0
    assert response["how_often"] == 0
    assert response["last_time"] is None


async def test_the_editor_shape(hass: HomeAssistant, door: datetime) -> None:
    """Test the window as the editor writes it counts only the active choice."""
    _ = door
    response = await _history(
        hass,
        window={
            "active_choice": "in_the_last",
            "in_the_last": {"minutes": 25},
            "period": "today",
        },
    )

    assert response["how_often"] == 1


@pytest.mark.usefixtures("door")
async def test_unknown_is_an_error(hass: HomeAssistant) -> None:
    """Test a window older than the recorder keeps says why, translated."""
    with pytest.raises(ServiceValidationError) as caught:
        await _history(hass, window={"in_the_last": {"days": 30}})

    assert caught.value.translation_key == "history_before_keep_days"
    assert "keeps 10 days of history" in str(caught.value)


@pytest.mark.usefixtures("door")
async def test_only_who_may_read_the_entity(
    hass: HomeAssistant, hass_read_only_user: MockUser
) -> None:
    """Test a user who may not read the entity gets no history of it.

    The way Home Assistant's own history does it. With nobody behind the
    call, like an automation, it answers.
    """
    window = {"in_the_last": {"minutes": 25}}
    hass_read_only_user.mock_policy({"entities": {"entity_ids": {"light.porch": True}}})

    with pytest.raises(Unauthorized):
        await _history(hass, Context(user_id=hass_read_only_user.id), window=window)

    hass_read_only_user.mock_policy({"entities": {"entity_ids": {DOOR: True}}})
    response = await _history(
        hass, Context(user_id=hass_read_only_user.id), window=window
    )
    assert response["was"] is True
    assert (await _history(hass, window=window))["was"] is True
