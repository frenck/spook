"""Tests for the spook__list_people tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING

import pytest
from tests.ectoplasms.homeassistant.tools.conftest import offered

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.homeassistant.tools.conftest import CallTool

_NAME = "spook__list_people"


def test_no_person_integration_no_tool(hass: HomeAssistant) -> None:
    """Test the tool is not handed out without the person integration."""
    assert _NAME not in offered(hass)


@pytest.mark.usefixtures("people")
async def test_list_people(hass_admin_user: MockUser, call: CallTool) -> None:
    """Test the people come by name, with their user, place and trackers."""
    result = await call(_NAME, hass_admin_user)

    assert not result.error
    assert result.data["total"] == 2  # noqa: PLR2004
    assert [person["name"] for person in result.data["people"]] == ["Frenck", "Guest"]

    assert result.data["people"][0] == {
        "entity_id": "person.frenck",
        "name": "Frenck",
        "state": "Work",
        "zone": {"entity_id": "zone.work", "name": "Work"},
        "user": {"user_id": hass_admin_user.id, "name": hass_admin_user.name},
        "trackers": [
            {
                "entity_id": "device_tracker.frenck_phone",
                "name": "Frenck's phone",
                "state": "Work",
                "zone": {"entity_id": "zone.work", "name": "Work"},
                "source_type": "gps",
                "in_use": True,
            }
        ],
    }


@pytest.mark.usefixtures("people")
async def test_a_person_without_a_user(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a person from YAML without a user, at home, by the router."""
    result = await call(_NAME, hass_admin_user)

    guest = result.data["people"][1]
    home = hass.states.get("zone.home")
    assert home is not None

    assert guest["name"] == "Guest"
    assert guest["user"] is None
    assert guest["state"] == "home"
    assert guest["zone"] == {"entity_id": "zone.home", "name": home.name}
    assert guest["trackers"] == [
        {
            "entity_id": "device_tracker.guest_laptop",
            "name": "Guest laptop",
            "state": "home",
            "zone": {"entity_id": "zone.home", "name": home.name},
            "source_type": "router",
            "in_use": True,
        },
        # Still listed by the person, but gone from Home Assistant.
        {
            "entity_id": "device_tracker.gone",
            "name": None,
            "state": None,
            "zone": None,
            "source_type": None,
            "in_use": False,
        },
    ]


@pytest.mark.usefixtures("people")
async def test_a_person_away(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a person away from every zone is in none."""
    hass.states.async_set(
        "device_tracker.frenck_phone",
        "not_home",
        {"source_type": "gps", "latitude": 50.0, "longitude": 5.0, "in_zones": []},
    )
    await hass.async_block_till_done()

    result = await call(_NAME, hass_admin_user)

    frenck = result.data["people"][0]
    assert frenck["state"] == "not_home"
    assert frenck["zone"] is None
    assert frenck["trackers"][0]["zone"] is None


@pytest.mark.usefixtures("people")
async def test_a_zone_named_like_away_holds_nobody_away(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a person away is in no zone, even one that is named not_home."""
    hass.states.async_set(
        "zone.odd", "0", {"friendly_name": "not_home", "passive": False}
    )
    hass.states.async_set(
        "device_tracker.frenck_phone",
        "not_home",
        {"source_type": "gps", "latitude": 50.0, "longitude": 5.0},
    )
    await hass.async_block_till_done()

    result = await call(_NAME, hass_admin_user)

    frenck = result.data["people"][0]
    assert frenck["state"] == "not_home"
    assert frenck["zone"] is None


@pytest.mark.usefixtures("people")
async def test_a_passive_zone_of_the_same_name_is_not_where_one_is(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a person is placed in the zone, not in a passive one named alike.

    A passive zone is only for automations: a person's state never names it.
    """
    hass.states.async_set(
        "zone.a_work_passive", "0", {"friendly_name": "Work", "passive": True}
    )
    hass.states.async_set(
        "device_tracker.frenck_phone",
        "Work",
        {"source_type": "gps", "latitude": 52.37, "longitude": 4.89},
    )
    await hass.async_block_till_done()

    result = await call(_NAME, hass_admin_user)

    assert result.data["people"][0]["zone"] == {
        "entity_id": "zone.work",
        "name": "Work",
    }


@pytest.mark.usefixtures("people")
async def test_no_user_is_told_nothing(call: CallTool) -> None:
    """Test a request without a signed-in user learns nothing about people.

    A voice satellite has no user. It should not tell whoever walks by who
    lives here, or where they are.
    """
    result = await call(_NAME, None)

    assert result.error
    assert "signed-in administrator" in result.data["error"]
    assert set(result.data) == {"error"}
