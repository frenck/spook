"""Tests for the spook__fire_event tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.core import Event, callback

import pytest

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.homeassistant.tools.conftest import CallTool

_NAME = "spook__fire_event"


def _heard(hass: HomeAssistant, event_type: str) -> list[Event]:
    """Return the events of a type that fire from now on, as they come."""
    heard: list[Event] = []

    @callback
    def _async_heard(event: Event) -> None:
        heard.append(event)

    hass.bus.async_listen(event_type, _async_heard)
    return heard


async def test_fires_the_event_as_the_person(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test the event fires with its data, in a context of the person."""
    heard = _heard(hass, "doorbell_pressed")

    result = await call(
        _NAME,
        hass_admin_user,
        event_type=" doorbell_pressed ",
        event_data={"button": "front"},
    )
    await hass.async_block_till_done()

    assert not result.error
    assert result.data["action"] == "fired"
    assert result.data["event_type"] == "doorbell_pressed"
    assert result.data["listeners"] == 1
    assert len(heard) == 1
    event = heard[0]
    assert event.data == {"button": "front"}
    assert event.context.user_id == hass_admin_user.id
    assert result.data["context"] == {
        "id": event.context.id,
        "user_id": hass_admin_user.id,
    }


async def test_twice_is_two_events(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test each call fires again, without data when none is given."""
    heard = _heard(hass, "knock")

    await call(_NAME, hass_admin_user, event_type="knock")
    await call(_NAME, hass_admin_user, event_type="knock")
    await hass.async_block_till_done()

    assert [event.data for event in heard] == [{}, {}]


async def test_says_when_nothing_listens(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an event type nobody listens for still fires, and it says so."""
    result = await call(_NAME, hass_admin_user, event_type="nobody_listens")

    assert not result.error
    assert result.data["listeners"] == 0
    assert "nothing in Home Assistant listens" in result.data["note"]


@pytest.mark.parametrize(
    "event_type",
    [
        "state_changed",
        "call_service",
        "homeassistant_stop",
        "homeassistant_started",
        "component_loaded",
        "core_config_updated",
        "service_registered",
        "themes_updated",
        "entity_registry_updated",
        "area_registry_updated",
        "repairs_issue_registry_updated",
        "user_added",
        "user_updated",
        "user_removed",
        "automation_triggered",
        "script_started",
    ],
)
async def test_refuses_home_assistants_own(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool, event_type: str
) -> None:
    """Test Home Assistant's own events are not fired."""
    heard = _heard(hass, event_type)

    result = await call(_NAME, hass_admin_user, event_type=event_type)
    await hass.async_block_till_done()

    assert result.error
    assert "Home Assistant's own events" in result.data["error"]
    assert not heard


@pytest.mark.parametrize("event_type", ["", "   ", "*", "x" * 65])
async def test_refuses_what_is_no_event_type(
    hass_admin_user: MockUser, call: CallTool, event_type: str
) -> None:
    """Test an empty, too long, or match-all event type is refused."""
    result = await call(_NAME, hass_admin_user, event_type=event_type)

    assert result.error
    assert "Nothing was fired" in result.data["error"]


async def test_refuses_without_a_user(hass: HomeAssistant, call: CallTool) -> None:
    """Test it only fires for a signed-in administrator."""
    heard = _heard(hass, "doorbell_pressed")

    result = await call(_NAME, None, event_type="doorbell_pressed")
    await hass.async_block_till_done()

    assert result.error
    assert not heard
