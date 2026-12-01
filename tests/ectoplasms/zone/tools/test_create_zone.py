"""Tests for the spook__create_zone tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING

import probatio
import pytest

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.auth.models import User
    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.homeassistant.tools.conftest import CallTool

_NAME = "spook__create_zone"

pytestmark = pytest.mark.usefixtures("zones")


async def test_create_zone(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a zone is added, the way the zones page adds one."""
    result = await call(
        _NAME,
        hass_admin_user,
        name=" School ",
        latitude=52.01,
        longitude=4.36,
        radius=150,
        icon="mdi:school",
    )

    assert not result.error
    assert result.data["action"] == "created"
    assert result.data["changed"] is True
    assert result.data["zone"] == {
        "entity_id": "zone.school",
        "name": "School",
        "latitude": 52.01,
        "longitude": 4.36,
        "radius": 150.0,
        "passive": False,
        "icon": "mdi:school",
        "source": "ui",
        "editable": True,
        "people": [],
    }

    state = hass.states.get("zone.school")
    assert state is not None
    assert state.attributes["radius"] == 150.0  # noqa: PLR2004


async def test_create_zone_takes_the_default_radius(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a zone without a radius gets the one the zones page gives it."""
    result = await call(
        _NAME, hass_admin_user, name="Gym", latitude=52.0, longitude=4.0, passive=True
    )

    assert result.data["zone"]["radius"] == 100.0  # noqa: PLR2004
    assert result.data["zone"]["passive"] is True


async def test_a_name_that_is_taken_is_refused(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a zone by a name that is taken is not added twice."""
    result = await call(
        _NAME, hass_admin_user, name="work", latitude=52.0, longitude=4.0
    )

    assert result.error
    assert "zone.work" in result.data["error"]
    assert "spook__update_zone" in result.data["error"]
    assert len(hass.states.async_all("zone")) == 3  # noqa: PLR2004


async def test_a_name_a_disabled_zone_has_is_refused(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test the name of a zone that is stored, but not running, counts too.

    A zone made in the UI and then disabled has no entity, and no state.
    """
    hass.states.async_remove("zone.work")

    result = await call(
        _NAME, hass_admin_user, name="work", latitude=52.0, longitude=4.0
    )

    assert result.error
    assert "already" in result.data["error"]


async def test_two_at_once_make_one(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test two requests at once for the same zone add it once."""
    results = await asyncio.gather(
        *(
            call(_NAME, hass_admin_user, name="School", latitude=52.01, longitude=4.36)
            for _ in range(2)
        )
    )

    assert sorted(result.error for result in results) == [False, True]
    schools = [
        state
        for state in hass.states.async_all("zone")
        if state.name.casefold() == "school"
    ]
    assert len(schools) == 1


@pytest.mark.parametrize(
    "args",
    [
        {"name": "Moon", "latitude": 91, "longitude": 4.0},
        {"name": "Moon", "latitude": 52.0, "longitude": -181},
        {"name": "Moon", "latitude": 52.0, "longitude": 4.0, "radius": 0},
        {"name": "Moon", "latitude": 52.0, "longitude": 4.0, "radius": -5},
        {"name": "Moon", "latitude": 52.0, "longitude": 4.0, "radius": "inf"},
        {"name": "Moon", "latitude": 52.0, "longitude": 4.0, "radius": "nan"},
        {"name": "Moon", "latitude": "nan", "longitude": 4.0},
        {"name": "", "latitude": 52.0, "longitude": 4.0},
        {"latitude": 52.0, "longitude": 4.0},
    ],
)
async def test_what_is_no_zone_is_refused(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    call: CallTool,
    args: dict[str, object],
) -> None:
    """Test coordinates off the globe, no size or no name are refused."""
    with pytest.raises(probatio.Invalid):
        await call(_NAME, hass_admin_user, **args)

    assert len(hass.states.async_all("zone")) == 3  # noqa: PLR2004


async def test_a_blank_name_is_refused(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a name of only spaces is no name."""
    result = await call(
        _NAME, hass_admin_user, name="   ", latitude=52.0, longitude=4.0
    )

    assert result.error
    assert "needs a name" in result.data["error"]
    assert len(hass.states.async_all("zone")) == 3  # noqa: PLR2004


async def test_an_icon_home_assistant_does_not_take_is_refused(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test the zone's own checks are told, and nothing is added."""
    result = await call(
        _NAME,
        hass_admin_user,
        name="Gym",
        latitude=52.0,
        longitude=4.0,
        icon="dumbbell",
    )

    assert result.error
    assert "did not take the zone" in result.data["error"]
    assert hass.states.get("zone.gym") is None


async def test_create_zone_needs_an_administrator(
    hass: HomeAssistant, paulus: User, call: CallTool
) -> None:
    """Test a change needs an administrator, and a conversation with a user."""
    for user in (paulus, None):
        result = await call(_NAME, user, name="Gym", latitude=52.0, longitude=4.0)
        assert result.error

    assert hass.states.get("zone.gym") is None
