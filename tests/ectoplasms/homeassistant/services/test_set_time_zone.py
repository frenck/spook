"""Tests for the homeassistant.set_time_zone action."""

# pylint: disable=wrong-import-order
from __future__ import annotations

import asyncio
from datetime import datetime
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from homeassistant.const import EVENT_CORE_CONFIG_UPDATE
from homeassistant.core import Context
from homeassistant.core_config import ConfigSource
from homeassistant.exceptions import ServiceValidationError, Unauthorized
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util
from pytest_homeassistant.common import async_capture_events, async_fire_time_changed
import pytest

from custom_components.spook.ectoplasms.homeassistant.services import set_time_zone

if TYPE_CHECKING:
    from collections.abc import AsyncIterator

    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import Event, HomeAssistant, ServiceResponse

# Where the test harness puts every Home Assistant it starts.
HOME = "US/Pacific"
CORE_CONFIG = "core.config"


@pytest.fixture(autouse=True)
async def fixture_action(hass: HomeAssistant) -> None:
    """Set up Home Assistant's own actions, and this one next to them."""
    assert await async_setup_component(hass, "homeassistant", {})
    assert set_time_zone.SpookService(hass).async_register()


@pytest.fixture(name="config_updates")
def fixture_config_updates(hass: HomeAssistant) -> list[Event[dict[str, Any]]]:
    """Return the core configuration updates Home Assistant tells about."""
    return async_capture_events(hass, EVENT_CORE_CONFIG_UPDATE)


async def async_call(
    hass: HomeAssistant,
    user: MockUser,
    time_zone: str,
    *,
    return_response: bool = True,
) -> ServiceResponse:
    """Change the time zone as this user."""
    return await hass.services.async_call(
        "homeassistant",
        "set_time_zone",
        {"time_zone": time_zone},
        blocking=True,
        return_response=return_response,
        context=Context(user_id=user.id),
    )


def assert_unchanged(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    config_updates: list[Event[dict[str, Any]]],
) -> None:
    """Assert the time zone is the one the test started with, and nothing told."""
    assert hass.config.time_zone == HOME
    assert dt_util.get_default_time_zone() == dt_util.get_time_zone(HOME)
    assert CORE_CONFIG not in hass_storage
    assert not config_updates


async def test_changes_the_time_zone(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    hass_admin_user: MockUser,
    config_updates: list[Event[dict[str, Any]]],
) -> None:
    """The new zone is in use, stored, and everything listening is told."""
    response = await async_call(hass, hass_admin_user, "Europe/Amsterdam")

    assert response == {
        "time_zone": "Europe/Amsterdam",
        "previous_time_zone": HOME,
    }
    assert hass.config.time_zone == "Europe/Amsterdam"
    assert dt_util.get_default_time_zone() == dt_util.get_time_zone("Europe/Amsterdam")
    assert hass_storage[CORE_CONFIG]["data"]["time_zone"] == "Europe/Amsterdam"
    assert [event.data for event in config_updates] == [
        {"time_zone": "Europe/Amsterdam"}
    ]


async def test_changes_it_without_asking_for_the_response(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """An automation that does not want to know, does not have to."""
    response = await async_call(
        hass, hass_admin_user, "Asia/Tokyo", return_response=False
    )

    assert response is None
    assert hass.config.time_zone == "Asia/Tokyo"


async def test_refuses_an_unknown_time_zone(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    hass_admin_user: MockUser,
    config_updates: list[Event[dict[str, Any]]],
) -> None:
    """A zone that does not exist is named in the error, and nothing changes."""
    with pytest.raises(ServiceValidationError) as raised:
        await async_call(hass, hass_admin_user, "Mars/Olympus_Mons")

    assert raised.value.translation_key == "time_zone_unknown"
    assert raised.value.translation_placeholders == {"time_zone": "Mars/Olympus_Mons"}
    assert_unchanged(hass, hass_storage, config_updates)
    assert hass.config.config_source == ConfigSource.DEFAULT


async def test_an_unknown_time_zone_never_reaches_the_update(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Some Home Assistant versions mark the settings as stored first.

    Those find out the time zone does not exist only after that, so the
    update is not even tried.
    """
    with (
        patch.object(hass.config, "async_update") as update,
        pytest.raises(ServiceValidationError),
    ):
        await async_call(hass, hass_admin_user, "Mars/Olympus_Mons")

    update.assert_not_called()


async def test_refuses_when_configured_in_yaml(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    hass_admin_user: MockUser,
    config_updates: list[Event[dict[str, Any]]],
) -> None:
    """The settings stay in configuration.yaml, and stay marked as such."""
    hass.config.config_source = ConfigSource.YAML

    with pytest.raises(ServiceValidationError) as raised:
        await async_call(hass, hass_admin_user, "Europe/Amsterdam")

    assert raised.value.translation_key == "time_zone_in_yaml"
    assert raised.value.translation_placeholders == {"time_zone": "Europe/Amsterdam"}
    assert_unchanged(hass, hass_storage, config_updates)
    assert hass.config.config_source == ConfigSource.YAML


async def test_the_same_time_zone_changes_nothing(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    hass_admin_user: MockUser,
    config_updates: list[Event[dict[str, Any]]],
) -> None:
    """An automation following a GPS position asks for the same zone a lot."""
    response = await async_call(hass, hass_admin_user, HOME)

    assert response == {"time_zone": HOME, "previous_time_zone": HOME}
    assert_unchanged(hass, hass_storage, config_updates)


async def test_the_same_time_zone_is_fine_with_the_settings_in_yaml(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    hass_admin_user: MockUser,
    config_updates: list[Event[dict[str, Any]]],
) -> None:
    """Nothing would change, so there is nothing to refuse."""
    hass.config.config_source = ConfigSource.YAML

    response = await async_call(hass, hass_admin_user, HOME)

    assert response == {"time_zone": HOME, "previous_time_zone": HOME}
    assert_unchanged(hass, hass_storage, config_updates)
    assert hass.config.config_source == ConfigSource.YAML


# Kept, so the slow lookup below still finds the real one while patched in.
real_lookup = dt_util.async_get_time_zone


async def _slow_lookup(time_zone: str) -> Any:
    """Look a time zone up the way Home Assistant does, after a moment."""
    await asyncio.sleep(0)
    return await real_lookup(time_zone)


async def test_two_calls_at_once_change_it_once(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    config_updates: list[Event[dict[str, Any]]],
) -> None:
    """Both ask for the same time zone, at the same time."""
    with patch.object(set_time_zone.dt_util, "async_get_time_zone", _slow_lookup):
        first, second = await asyncio.gather(
            async_call(hass, hass_admin_user, "Europe/Amsterdam"),
            async_call(hass, hass_admin_user, "Europe/Amsterdam"),
        )

    assert first == {"time_zone": "Europe/Amsterdam", "previous_time_zone": HOME}
    assert second == {
        "time_zone": "Europe/Amsterdam",
        "previous_time_zone": "Europe/Amsterdam",
    }
    assert len(config_updates) == 1


async def test_two_calls_at_once_each_answer_with_the_zone_before_them(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """The second one changes it from where the first one left it."""
    with patch.object(set_time_zone.dt_util, "async_get_time_zone", _slow_lookup):
        first, second = await asyncio.gather(
            async_call(hass, hass_admin_user, "Europe/Amsterdam"),
            async_call(hass, hass_admin_user, "Asia/Tokyo"),
        )

    assert first == {"time_zone": "Europe/Amsterdam", "previous_time_zone": HOME}
    assert second == {
        "time_zone": "Asia/Tokyo",
        "previous_time_zone": "Europe/Amsterdam",
    }
    assert hass.config.time_zone == "Asia/Tokyo"


async def test_puts_the_previous_time_zone_back(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """What the response hands back is enough to undo the change."""
    response = await async_call(hass, hass_admin_user, "Europe/Lisbon")
    assert isinstance(response, dict)

    await async_call(hass, hass_admin_user, response["previous_time_zone"])

    assert hass.config.time_zone == HOME


async def test_refused_for_a_non_admin(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    hass_read_only_user: MockUser,
    config_updates: list[Event[dict[str, Any]]],
) -> None:
    """The clock everything runs on is for an admin to change."""
    with pytest.raises(Unauthorized):
        await async_call(hass, hass_read_only_user, "Europe/Amsterdam")

    assert_unchanged(hass, hass_storage, config_updates)


async def async_move_to(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, utc: str
) -> None:
    """Move the clock to this moment in UTC, and let what is due go off."""
    moment = datetime.fromisoformat(utc)
    freezer.move_to(moment)
    async_fire_time_changed(hass, moment)
    await hass.async_block_till_done()


@pytest.fixture(name="alarms")
async def fixture_alarms(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> AsyncIterator[list[Event[dict[str, Any]]]]:
    """Set up an automation for 07:00 at 05:00, and return when it went off.

    Turned off after the test, which takes the time it is due next with it.
    """
    await async_move_to(hass, freezer, "2026-12-03T13:00:00+00:00")
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": {
                "id": "alarm_clock",
                "triggers": {"trigger": "time", "at": "07:00:00"},
                "actions": {
                    "event": "alarm_clock",
                    "event_data": {"at": "{{ trigger.now.isoformat() }}"},
                },
            }
        },
    )
    await hass.async_block_till_done()

    yield async_capture_events(hass, "alarm_clock")

    await hass.services.async_call(
        "automation", "turn_off", {"entity_id": "all"}, blocking=True
    )


def went_off_at(alarms: list[Event[dict[str, Any]]]) -> list[str]:
    """Return the local times the automation went off, to the minute."""
    return [alarm.data["at"][:16] for alarm in alarms]


async def test_a_time_trigger_goes_off_once_more_at_the_old_time(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_admin_user: MockUser,
    alarms: list[Event[dict[str, Any]]],
) -> None:
    """Going east: a time trigger keeps the next time it had worked out.

    Home Assistant works out when a time trigger is due next, and only works
    it out again after it went off. So it goes off once more at 07:00 in the
    old zone, which is 16:00 in Amsterdam, and at 07:00 in Amsterdam after.
    """
    # It is 05:00 in the old zone, 14:00 in the new one.
    await async_call(hass, hass_admin_user, "Europe/Amsterdam")
    await async_move_to(hass, freezer, "2026-12-03T15:00:01+00:00")
    await async_move_to(hass, freezer, "2026-12-04T06:00:01+00:00")

    assert went_off_at(alarms) == ["2026-12-03T16:00", "2026-12-04T07:00"]


async def test_a_time_trigger_can_go_off_twice_in_a_day(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_admin_user: MockUser,
    alarms: list[Event[dict[str, Any]]],
) -> None:
    """Going west: the old 07:00 comes first, and the new 07:00 that same day.

    07:00 in the old zone is 05:00 in Honolulu, still before 07:00 there.
    """
    # It is 05:00 in the old zone, 03:00 in the new one.
    await async_call(hass, hass_admin_user, "Pacific/Honolulu")
    await async_move_to(hass, freezer, "2026-12-03T15:00:01+00:00")
    await async_move_to(hass, freezer, "2026-12-03T17:00:01+00:00")

    assert went_off_at(alarms) == ["2026-12-03T05:00", "2026-12-03T07:00"]
