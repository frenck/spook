"""Tests for spook__find_calendar_events, which goes through calendar.find_events."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING

import pytest

from custom_components.spook.llm_tools import base as llm_tools
from custom_components.spook.ectoplasms.calendar.services import find_events
from tests.ectoplasms.calendar.services.conftest import (
    AGENDA,
    READ_ONLY,
    an_event,
    async_set_up_calendars,
    at,
)
from tests.tool_helpers import async_call_tool, async_set_up_spook_tools, offered_tools

# Importing Spook puts it in `sys.modules`, which is what lets Home Assistant's
# loader resolve the integration.
import custom_components.spook  # noqa: F401  # pylint: disable=unused-import

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import Context, HomeAssistant

    from tests.ectoplasms.calendar.services.conftest import FakeCalendar

TOOL = "spook__find_calendar_events"


@pytest.fixture
async def calendars(hass: HomeAssistant) -> dict[str, FakeCalendar]:
    """Set up an agenda and a holiday feed, the action, and the tools."""
    await async_set_up_spook_tools(hass)
    calendars = await async_set_up_calendars(hass)
    find_events.SpookService(hass).async_register()
    calendars[AGENDA].events = [
        an_event("Put the bins out", 2, "bins"),
        an_event("Dentist", 3, "dentist"),
    ]
    calendars[READ_ONLY].events = [an_event("Bin collection moved", 4, "moved")]
    await hass.async_block_till_done()
    return calendars


@pytest.mark.usefixtures("calendars")
async def test_every_calendar_is_searched(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test without a calendar, all of them are searched, uids and all."""
    assert TOOL in offered_tools(hass)

    result = await async_call_tool(hass, TOOL, hass_admin_user, search="BIN")

    assert not result.error
    found = {
        entity_id: [(event["summary"], event["uid"]) for event in answer["events"]]
        for entity_id, answer in result.data["calendars"].items()
    }
    assert found == {
        AGENDA: [("Put the bins out", "bins")],
        READ_ONLY: [("Bin collection moved", "moved")],
    }


@pytest.mark.usefixtures("calendars")
async def test_one_calendar_and_a_window(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test one calendar is searched, in the window given."""
    result = await async_call_tool(
        hass,
        TOOL,
        hass_admin_user,
        entity_id=" Calendar.Agenda ",
        start_time=at(3).isoformat(),
        end_time=at(10).isoformat(),
    )

    assert not result.error
    assert list(result.data["calendars"]) == [AGENDA]
    assert [
        event["summary"] for event in result.data["calendars"][AGENDA]["events"]
    ] == ["Dentist"]


@pytest.mark.usefixtures("calendars")
@pytest.mark.parametrize(
    ("entity_id", "refusal"),
    [
        ("todo.shopping", "is not a calendar"),
        ("calendar.nowhere", "There is no calendar calendar.nowhere"),
    ],
)
async def test_what_is_not_a_calendar_is_refused(
    hass: HomeAssistant, hass_admin_user: MockUser, entity_id: str, refusal: str
) -> None:
    """Test a calendar that is not there, or not a calendar, is said so."""
    result = await async_call_tool(hass, TOOL, hass_admin_user, entity_id=entity_id)

    assert result.error
    assert refusal in result.data["error"]


@pytest.mark.usefixtures("calendars")
async def test_what_the_action_refuses_is_passed_on(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a window the action refuses comes back as an error to read."""
    result = await async_call_tool(
        hass,
        TOOL,
        hass_admin_user,
        start_time=at(0).isoformat(),
        end_time=at(24 * 400).isoformat(),
    )

    assert result.error
    assert result.data["error"].startswith("calendar.find_events was refused")


async def test_no_calendars_is_said(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a home without calendars gets told, not an empty answer."""
    await async_set_up_spook_tools(hass)
    await async_set_up_calendars(hass)
    find_events.SpookService(hass).async_register()
    for entity_id in hass.states.async_entity_ids("calendar"):
        hass.states.async_remove(entity_id)

    result = await async_call_tool(hass, TOOL, hass_admin_user)

    assert result.error
    assert "no calendars" in result.data["error"]


@pytest.mark.usefixtures("calendars")
async def test_appointments_are_not_told_without_a_user(hass: HomeAssistant) -> None:
    """Test a request without a signed-in user gets nothing out of a calendar."""
    result = await async_call_tool(hass, TOOL, None)

    assert result.error
    assert "signed-in" in result.data["error"]


@pytest.mark.usefixtures("calendars")
async def test_the_tool_goes_as_the_user_who_asked(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the action is called in the context of the conversation."""
    contexts: list[Context] = []
    hass.bus.async_listen("call_service", lambda event: contexts.append(event.context))

    await async_call_tool(hass, TOOL, hass_admin_user)
    await hass.async_block_till_done()

    assert [context.user_id for context in contexts] == [hass_admin_user.id]


@pytest.mark.usefixtures("calendars")
def test_the_tool_says_how_to_change_one_occurrence(hass: HomeAssistant) -> None:
    """Test the model is told to pass the recurrence ID of one occurrence.

    Every occurrence of a repeating event has the same uid, and update and
    delete event find by uid in a window: one that holds two reaches both.
    And that calendars are read over the network, like Google Calendar.
    """
    tool = next(
        tool for tool in llm_tools.async_get_spook_tools(hass) if tool.name == TOOL
    )

    assert "pass its recurrence_id too" in tool.description
    assert tool.annotations.read_only
    assert tool.annotations.open_world
