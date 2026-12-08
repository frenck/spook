"""Tests for script.run_in, script.run_at and the actions next to them."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any

from homeassistant.core import Context
from homeassistant.exceptions import ServiceValidationError, Unauthorized
from homeassistant.util import dt as dt_util
import pytest
import voluptuous as vol

from custom_components.spook.runs.scheduled_runs import STORAGE_KEY
from tests.runs.scheduled_run_helpers import (
    DRYER,
    WARM_UP,
    async_pass,
    async_schedule,
    async_set_up_actions,
    async_set_up_scripts,
    async_stop_waiting,
    ran,
)

# Importing Spook puts it in `sys.modules`, which is what lets Home Assistant's
# loader resolve the integration.
import custom_components.spook  # noqa: F401  # pylint: disable=unused-import

if TYPE_CHECKING:
    from collections.abc import AsyncIterator

    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

TWENTY_MINUTES = timedelta(minutes=20)
A_MINUTE = timedelta(minutes=1)


@pytest.fixture(autouse=True)
async def stop_waiting(hass: HomeAssistant) -> AsyncIterator[None]:
    """Stop the waits a test leaves armed."""
    yield
    async_stop_waiting(hass)


async def test_run_in_starts_the_script_once_at_its_time(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_storage: dict[str, Any],
    hass_admin_user: MockUser,
) -> None:
    """Test the script runs once, after the duration, with its variables."""
    events = await async_set_up_scripts(hass)
    await async_set_up_actions(hass)

    response = await async_schedule(
        hass,
        "run_in",
        Context(user_id=hass_admin_user.id),
        entity_id=DRYER,
        duration="00:20:00",
        variables={"message": "The dryer is still full"},
    )

    expected = dt_util.utcnow() + TWENTY_MINUTES
    assert response == {DRYER: {"runs_at": expected.isoformat()}}

    await async_pass(hass, freezer, TWENTY_MINUTES - A_MINUTE)
    assert not events, "it ran early"

    await async_pass(hass, freezer, A_MINUTE)
    assert ran(events) == [
        ("dryer_reminder", "The dryer is still full", hass_admin_user.id)
    ]

    # Once, and then it is gone.
    await async_pass(hass, freezer, TWENTY_MINUTES)
    assert len(events) == 1
    assert hass_storage[STORAGE_KEY]["data"] == {}


async def test_run_at_starts_the_script_at_the_time(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_read_only_user: MockUser,
) -> None:
    """Test a time without a zone is local time, and the run is theirs."""
    await hass.config.async_set_time_zone("Europe/Amsterdam")
    freezer.move_to("2026-12-03 12:00:00+00:00")
    events = await async_set_up_scripts(hass)
    await async_set_up_actions(hass)

    # 18:00 in Amsterdam is 17:00 UTC in December.
    response = await async_schedule(
        hass,
        "run_at",
        Context(user_id=hass_read_only_user.id),
        entity_id=WARM_UP,
        at="2026-12-03 18:00:00",
        variables={"message": "Warm"},
    )
    assert response == {WARM_UP: {"runs_at": "2026-12-03T17:00:00+00:00"}}

    await async_pass(hass, freezer, timedelta(hours=4, minutes=59))
    assert not events

    await async_pass(hass, freezer, A_MINUTE)
    assert ran(events) == [("warm_up", "Warm", hass_read_only_user.id)]


async def test_anybody_who_may_start_a_script_may_schedule_one(
    hass: HomeAssistant,
    hass_read_only_user: MockUser,
) -> None:
    """Test the actions check as much as `script.turn_on`, which is nothing.

    A read-only user may start any script in Home Assistant, so the same
    user may start one later, and cancel that.
    """
    events = await async_set_up_scripts(hass)
    await async_set_up_actions(hass)
    context = Context(user_id=hass_read_only_user.id)

    await hass.services.async_call(
        "script", "turn_on", {"entity_id": DRYER}, blocking=True, context=context
    )
    await hass.async_block_till_done()
    assert len(events) == 1

    await async_schedule(hass, "run_in", context, entity_id=DRYER, duration="00:20:00")
    response = await async_schedule(
        hass, "cancel_scheduled_run", context, entity_id=DRYER
    )
    assert response == {DRYER: {"cancelled": True}}


async def test_asking_again_moves_the_run(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a second run for the same script replaces the first.

    The "in 20 minutes" button pressed again moves the time, it does not
    add a second reminder.
    """
    events = await async_set_up_scripts(hass)
    await async_set_up_actions(hass)

    await async_schedule(
        hass,
        "run_in",
        entity_id=DRYER,
        duration="00:20:00",
        variables={"message": "first"},
    )
    await async_pass(hass, freezer, timedelta(minutes=10))
    await async_schedule(
        hass,
        "run_in",
        entity_id=DRYER,
        duration="00:20:00",
        variables={"message": "second"},
    )

    # Where the first one was due.
    await async_pass(hass, freezer, timedelta(minutes=11))
    assert not events, "the first run was not replaced"

    await async_pass(hass, freezer, timedelta(minutes=10))
    assert ran(events) == [("dryer_reminder", "second", None)]


async def test_cancel_drops_the_run(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_storage: dict[str, Any],
) -> None:
    """Test a cancelled run never starts, and a script without one is fine."""
    events = await async_set_up_scripts(hass)
    await async_set_up_actions(hass)

    await async_schedule(hass, "run_in", entity_id=DRYER, duration="00:20:00")

    response = await async_schedule(
        hass, "cancel_scheduled_run", entity_id=[DRYER, WARM_UP]
    )
    assert response == {
        DRYER: {"cancelled": True},
        WARM_UP: {"cancelled": False},
    }
    assert hass_storage[STORAGE_KEY]["data"] == {}

    await async_pass(hass, freezer, timedelta(hours=1))
    assert not events


async def test_cancel_all_drops_every_run(hass: HomeAssistant) -> None:
    """Test `all` is every script that has a run."""
    await async_set_up_scripts(hass)
    await async_set_up_actions(hass)

    await async_schedule(hass, "run_in", entity_id=DRYER, duration="00:20:00")

    response = await async_schedule(hass, "cancel_scheduled_run", entity_id="all")

    assert response == {DRYER: {"cancelled": True}}


async def test_cancel_all_leaves_an_excluded_script_alone(
    hass: HomeAssistant,
) -> None:
    """Test `all` less what the target excludes keeps that run."""
    await async_set_up_scripts(hass)
    await async_set_up_actions(hass)

    await async_schedule(hass, "run_in", entity_id=DRYER, duration="00:20:00")
    await async_schedule(hass, "run_in", entity_id=WARM_UP, duration="00:20:00")

    response = await async_schedule(
        hass,
        "cancel_scheduled_run",
        entity_id="all",
        exclude={"entity_id": WARM_UP},
    )

    assert response == {DRYER: {"cancelled": True}}
    listed = await async_schedule(hass, "list_scheduled_runs")
    assert WARM_UP in str(listed)


async def test_list_shows_every_run(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_admin_user: MockUser,
) -> None:
    """Test the list says when, what and who, the first run first."""
    freezer.move_to("2026-12-03 12:00:00+00:00")
    await async_set_up_scripts(hass)
    await async_set_up_actions(hass)
    now = dt_util.utcnow()

    await async_schedule(
        hass,
        "run_in",
        Context(user_id=hass_admin_user.id),
        entity_id=WARM_UP,
        duration="02:00:00",
        variables={"message": "Warm", "rooms": ["hall"]},
    )
    await async_schedule(
        hass,
        "run_in",
        entity_id=DRYER,
        duration="00:20:00",
        skip_if_missed=True,
    )

    response = await async_schedule(
        hass, "list_scheduled_runs", Context(user_id=hass_admin_user.id)
    )

    assert response == {
        "scheduled_runs": {
            DRYER: {
                "runs_at": (now + TWENTY_MINUTES).isoformat(),
                "variables": {},
                "user_id": None,
                "skip_if_missed": True,
            },
            WARM_UP: {
                "runs_at": (now + timedelta(hours=2)).isoformat(),
                "variables": {"message": "Warm", "rooms": ["hall"]},
                "user_id": hass_admin_user.id,
                "skip_if_missed": False,
            },
        }
    }
    assert list(response["scheduled_runs"]) == [DRYER, WARM_UP]


async def test_list_is_for_administrators(
    hass: HomeAssistant,
    hass_read_only_user: MockUser,
) -> None:
    """Test the list shows the whole house, so it is an admin action."""
    await async_set_up_scripts(hass)
    await async_set_up_actions(hass)

    with pytest.raises(Unauthorized):
        await async_schedule(
            hass, "list_scheduled_runs", Context(user_id=hass_read_only_user.id)
        )


@pytest.mark.parametrize(
    "at",
    [
        pytest.param("2026-12-03 12:59:00", id="a-minute-ago"),
        pytest.param("2026-12-03 13:00:00", id="right-now"),
        pytest.param("2025-12-03 18:00:00", id="last-year"),
    ],
)
async def test_a_time_that_is_not_ahead_is_refused(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_storage: dict[str, Any],
    at: str,
) -> None:
    """Test run_at refuses a time that is gone, rather than run it now."""
    await hass.config.async_set_time_zone("Europe/Amsterdam")
    freezer.move_to("2026-12-03 12:00:00+00:00")
    await async_set_up_scripts(hass)
    await async_set_up_actions(hass)

    with pytest.raises(ServiceValidationError) as raised:
        await async_schedule(hass, "run_at", entity_id=DRYER, at=at)

    assert raised.value.translation_key == "script_run_at_in_the_past"
    assert hass_storage[STORAGE_KEY]["data"] == {}


async def test_a_duration_past_the_calendar_is_refused(hass: HomeAssistant) -> None:
    """Test a duration that lands past the year 9999 is refused, not raised."""
    await async_set_up_scripts(hass)
    await async_set_up_actions(hass)

    with pytest.raises(ServiceValidationError) as raised:
        await async_schedule(
            hass, "run_in", entity_id=DRYER, duration={"days": 3_000_000}
        )

    assert raised.value.translation_key == "script_run_nonexistent_time"


async def test_nothing_at_all_is_no_duration(hass: HomeAssistant) -> None:
    """Test a duration of nothing is refused, as for every timed action."""
    await async_set_up_scripts(hass)
    await async_set_up_actions(hass)

    with pytest.raises(vol.Invalid):
        await async_schedule(hass, "run_in", entity_id=DRYER, duration="00:00:00")


async def test_variables_that_cannot_be_written_down_are_refused(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
) -> None:
    """Test a run Spook cannot keep across a restart is refused up front.

    Accepted, it would run before a restart and be gone after one, or worse,
    fail the write of every other run.
    """
    await async_set_up_scripts(hass)
    await async_set_up_actions(hass)

    with pytest.raises(ServiceValidationError) as raised:
        await async_schedule(
            hass,
            "run_in",
            entity_id=DRYER,
            duration="00:20:00",
            variables={"message": "fine", "thing": object(), "also": object()},
        )

    assert raised.value.translation_key == "script_variables_not_storable"
    assert raised.value.translation_placeholders == {"variables": "also, thing"}
    assert hass_storage[STORAGE_KEY]["data"] == {}


async def test_variables_reach_the_script_as_they_read_back_from_disk(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a run before a restart gets what a run after one would get."""
    events = await async_set_up_scripts(hass)
    await async_set_up_actions(hass)

    await async_schedule(
        hass,
        "run_in",
        entity_id=DRYER,
        duration="00:20:00",
        variables={"message": dt_util.parse_datetime("2026-12-03T18:00:00+00:00")},
    )
    await async_pass(hass, freezer, TWENTY_MINUTES)

    assert ran(events) == [("dryer_reminder", "2026-12-03T18:00:00+00:00", None)]
