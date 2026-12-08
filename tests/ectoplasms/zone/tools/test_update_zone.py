"""Tests for the spook__update_zone tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING

from custom_components.spook.ui_helpers.managing import async_get_storage_collection
from custom_components.spook.llm_tools.zones import writing
import probatio
import pytest

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.homeassistant.tools.conftest import CallTool

_NAME = "spook__update_zone"

pytestmark = pytest.mark.usefixtures("zones")


async def test_update_zone(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test only what is given changes."""
    result = await call(
        _NAME, hass_admin_user, entity_id="zone.work", radius=350, passive=True
    )

    assert not result.error
    assert result.data["action"] == "updated"
    assert result.data["changed"] is True
    zone = result.data["zone"]
    assert zone["radius"] == 350.0  # noqa: PLR2004
    assert zone["passive"] is True
    assert zone["name"] == "Work"
    assert zone["icon"] == "mdi:briefcase"

    state = hass.states.get("zone.work")
    assert state is not None
    assert state.attributes["radius"] == 350.0  # noqa: PLR2004

    # The same change again is the same zone.
    result = await call(
        _NAME, hass_admin_user, entity_id="zone.work", radius=350, passive=True
    )
    assert not result.error
    assert result.data["changed"] is False


async def test_rename_a_zone(hass_admin_user: MockUser, call: CallTool) -> None:
    """Test a zone takes a new name, and keeps its entity ID."""
    result = await call(_NAME, hass_admin_user, entity_id="zone.work", name="Office")

    assert not result.error
    assert result.data["zone"]["entity_id"] == "zone.work"
    assert result.data["zone"]["name"] == "Office"


async def test_the_home_zone_is_refused(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test the home zone is not moved, and where it is moved is told."""
    latitude = hass.config.latitude

    result = await call(_NAME, hass_admin_user, entity_id="zone.home", latitude=10)

    assert result.error
    assert "location of the house" in result.data["error"]
    assert "config__update_core_config" in result.data["error"]
    assert hass.config.latitude == latitude


async def test_a_zone_from_yaml_is_refused(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a zone from YAML is left to the YAML."""
    result = await call(_NAME, hass_admin_user, entity_id="zone.beach", radius=10)

    assert result.error
    assert "YAML" in result.data["error"]
    state = hass.states.get("zone.beach")
    assert state is not None
    assert state.attributes["radius"] == 500  # noqa: PLR2004


@pytest.mark.parametrize(
    ("entity_id", "message"),
    [
        ("zone.nowhere", "There is no zone zone.nowhere"),
        ("light.kitchen", "is a light entity"),
        ("not an entity", "is not an entity ID"),
    ],
)
async def test_a_zone_that_is_not_there_is_told(
    hass_admin_user: MockUser, call: CallTool, entity_id: str, message: str
) -> None:
    """Test what is not a zone is told, with where to find the zones."""
    result = await call(_NAME, hass_admin_user, entity_id=entity_id, radius=10)

    assert result.error
    assert message in result.data["error"]
    assert "spook__list_zones" in result.data["error"]


@pytest.mark.parametrize("radius", ["inf", "nan", "-inf"])
async def test_a_radius_that_is_no_number_is_refused(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool, radius: str
) -> None:
    """Test a radius Home Assistant would store as nothing is refused."""
    with pytest.raises(probatio.Invalid):
        await call(_NAME, hass_admin_user, entity_id="zone.work", radius=radius)

    assert hass.states.get("zone.work").attributes["radius"] != float("inf")


async def test_nothing_to_change_is_told(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a call without a change says what can be changed."""
    result = await call(_NAME, hass_admin_user, entity_id="zone.work")

    assert result.error
    assert "Nothing to change" in result.data["error"]


@pytest.mark.parametrize("name", ["  ", "beach"])
async def test_a_name_that_will_not_do_is_refused(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool, name: str
) -> None:
    """Test a blank name, and one another zone has, are refused."""
    result = await call(_NAME, hass_admin_user, entity_id="zone.work", name=name)

    assert result.error
    state = hass.states.get("zone.work")
    assert state is not None
    assert state.name == "Work"


@pytest.mark.parametrize(
    "args",
    [{"latitude": -91}, {"longitude": 180.5}, {"radius": 0}, {"radius": "far"}],
)
async def test_what_is_no_zone_is_refused(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    call: CallTool,
    args: dict[str, object],
) -> None:
    """Test coordinates off the globe and a radius of no size are refused."""
    with pytest.raises(probatio.Invalid):
        await call(_NAME, hass_admin_user, entity_id="zone.work", **args)

    state = hass.states.get("zone.work")
    assert state is not None
    assert state.attributes["radius"] == 200.0  # noqa: PLR2004


async def test_update_zone_needs_a_user(hass: HomeAssistant, call: CallTool) -> None:
    """Test a conversation without a user changes nothing."""
    result = await call(_NAME, None, entity_id="zone.work", radius=10)

    assert result.error
    state = hass.states.get("zone.work")
    assert state is not None
    assert state.attributes["radius"] == 200.0  # noqa: PLR2004


async def test_a_zone_removed_while_waiting_is_refused(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a zone removed while the call waited is refused, not a crash.

    Another zone tool can hold the lock, and the zone can go in the UI
    meanwhile.
    """
    lock = writing(hass)
    await lock.acquire()
    task = hass.async_create_task(
        call(_NAME, hass_admin_user, entity_id="zone.work", radius=500)
    )
    await asyncio.sleep(0)

    collection = async_get_storage_collection(hass, "zone")
    del collection.data[next(iter(collection.data))]
    lock.release()
    result = await task

    assert result.error
    assert "removed just now" in result.data["error"]
