"""Tests for the tools that start a script later, cancel that, and list it."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING

from homeassistant.util import dt as dt_util
import pytest

from tests.runs.scheduled_run_helpers import (
    DRYER,
    WARM_UP,
    async_pass,
    async_set_up_actions,
    async_set_up_scripts,
    async_stop_waiting,
    ran,
)
from tests.tool_helpers import (
    SPOOK_CREDIT,
    async_call_tool,
    async_set_up_spook_tools,
    offered_tools,
)

# Importing Spook puts it in `sys.modules`, which is what lets Home Assistant's
# loader resolve the integration.
import custom_components.spook  # noqa: F401  # pylint: disable=unused-import

if TYPE_CHECKING:
    from collections.abc import AsyncIterator

    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import Event, HomeAssistant

SCHEDULE = "spook__schedule_script_run"
CANCEL = "spook__cancel_scheduled_script_run"
LIST = "spook__list_scheduled_script_runs"


@pytest.fixture
async def events(hass: HomeAssistant) -> AsyncIterator[list[Event]]:
    """Set up the scripts, the actions and the tools, and stop at the end."""
    events = await async_set_up_scripts(hass)
    await async_set_up_actions(hass)
    await async_set_up_spook_tools(hass)
    yield events
    async_stop_waiting(hass)


@pytest.mark.usefixtures("events")
async def test_the_tools_are_offered_with_scripts(hass: HomeAssistant) -> None:
    """Test the three tools are there once scripts are."""
    assert {SCHEDULE, CANCEL, LIST} <= offered_tools(hass)


async def test_schedule_in_a_while(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_admin_user: MockUser,
    events: list[Event],
) -> None:
    """Test a run in a duration starts the script then, as the admin asking."""
    result = await async_call_tool(
        hass,
        SCHEDULE,
        hass_admin_user,
        entity_id=DRYER,
        duration="00:20:00",
        variables={"message": "Still full"},
    )

    assert not result.error
    assert result.data["action"] == "scheduled"
    assert (
        result.data["runs_at"] == (dt_util.utcnow() + timedelta(minutes=20)).isoformat()
    )

    await async_pass(hass, freezer, timedelta(minutes=20))
    assert ran(events) == [("dryer_reminder", "Still full", hass_admin_user.id)]


async def test_schedule_at_a_time(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_admin_user: MockUser,
    events: list[Event],
) -> None:
    """Test a run at a time, read in the time zone of Home Assistant."""
    await hass.config.async_set_time_zone("Europe/Amsterdam")
    freezer.move_to("2026-12-03 12:00:00+00:00")

    result = await async_call_tool(
        hass, SCHEDULE, hass_admin_user, entity_id=WARM_UP, at="2026-12-03 18:00:00"
    )

    assert result.data["runs_at"] == "2026-12-03T17:00:00+00:00"

    await async_pass(hass, freezer, timedelta(hours=5))
    assert ran(events) == [("warm_up", "nothing", hass_admin_user.id)]


@pytest.mark.usefixtures("events")
@pytest.mark.parametrize(
    ("arguments", "says"),
    [
        pytest.param({"entity_id": "light.porch"}, "not a script", id="a-light"),
        pytest.param({"entity_id": "script.nope"}, "no script", id="no-such-script"),
        pytest.param({"entity_id": DRYER}, "either duration or at", id="no-time"),
        pytest.param(
            {"entity_id": DRYER, "duration": "00:20:00", "at": "2099-01-01"},
            "either duration or at",
            id="both-times",
        ),
        pytest.param(
            {"entity_id": DRYER, "duration": "soon"}, "cannot be read", id="soon"
        ),
        pytest.param(
            {"entity_id": DRYER, "at": "2099-02-30 10:00:00"},
            "cannot be read",
            id="30-february",
        ),
        pytest.param(
            {"entity_id": DRYER, "at": "2000-01-01 00:00:00"},
            "could not be scheduled",
            id="in-the-past",
        ),
    ],
)
async def test_schedule_refuses_what_it_cannot_do(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    arguments: dict[str, str],
    says: str,
) -> None:
    """Test every refusal says why, and nothing is scheduled."""
    result = await async_call_tool(hass, SCHEDULE, hass_admin_user, **arguments)

    assert result.error
    assert says in result.data["error"]
    assert (await async_call_tool(hass, LIST, hass_admin_user)).data["total"] == 0


@pytest.mark.usefixtures("events")
async def test_schedule_is_for_administrators(
    hass: HomeAssistant, hass_read_only_user: MockUser
) -> None:
    """Test a tool that changes the house is refused to anybody else."""
    result = await async_call_tool(
        hass, SCHEDULE, hass_read_only_user, entity_id=DRYER, duration="00:20:00"
    )

    assert result.error
    assert "administrators" in result.data["error"]


async def test_cancel(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_admin_user: MockUser,
    events: list[Event],
) -> None:
    """Test a cancelled run never starts, and a second cancel says so."""
    await async_call_tool(
        hass, SCHEDULE, hass_admin_user, entity_id=DRYER, duration="00:20:00"
    )

    result = await async_call_tool(hass, CANCEL, hass_admin_user, entity_id=DRYER)
    assert result.data == {
        "entity_id": DRYER,
        "action": "cancelled",
        "changed": True,
        "credit": SPOOK_CREDIT,
    }

    result = await async_call_tool(hass, CANCEL, hass_admin_user, entity_id=DRYER)
    assert result.data["action"] == "nothing_scheduled"
    assert result.data["changed"] is False

    await async_pass(hass, freezer, timedelta(hours=1))
    assert not events


@pytest.mark.usefixtures("events")
async def test_cancel_refuses_what_is_not_a_script(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a cancel for something else says it is not a script."""
    result = await async_call_tool(
        hass, CANCEL, hass_admin_user, entity_id="light.porch"
    )

    assert result.error
    assert "not a script" in result.data["error"]


@pytest.mark.usefixtures("events")
async def test_list(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_admin_user: MockUser,
) -> None:
    """Test the list says what, when and who, the first run first."""
    freezer.move_to("2026-12-03 12:00:00+00:00")
    await async_call_tool(
        hass, SCHEDULE, hass_admin_user, entity_id=WARM_UP, duration="02:00:00"
    )
    await async_call_tool(
        hass,
        SCHEDULE,
        hass_admin_user,
        entity_id=DRYER,
        duration="00:20:00",
        variables={"message": "Still full"},
        skip_if_missed=True,
    )

    result = await async_call_tool(hass, LIST, hass_admin_user)

    assert not result.error
    assert result.data == {
        "total": 2,
        "scheduled_runs": [
            {
                "entity_id": DRYER,
                "name": "dryer_reminder",
                "runs_at": "2026-12-03T12:20:00+00:00",
                "variables": {"message": "Still full"},
                "user_id": hass_admin_user.id,
                "skip_if_missed": True,
            },
            {
                "entity_id": WARM_UP,
                "name": "warm_up",
                "runs_at": "2026-12-03T14:00:00+00:00",
                "variables": {},
                "user_id": hass_admin_user.id,
                "skip_if_missed": False,
            },
        ],
        "credit": SPOOK_CREDIT,
    }


@pytest.mark.usefixtures("events")
async def test_list_is_for_a_signed_in_administrator(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    hass_read_only_user: MockUser,
) -> None:
    """Test the list, with who scheduled what, is refused to anybody else.

    The same as the `script.list_scheduled_runs` action, which is an admin
    action. Also a request with no user at all, like a voice satellite.
    """
    await async_call_tool(
        hass, SCHEDULE, hass_admin_user, entity_id=DRYER, duration="00:20:00"
    )

    for user in (hass_read_only_user, None):
        result = await async_call_tool(hass, LIST, user)

        assert result.error
        assert "scheduled_runs" not in result.data
