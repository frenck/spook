"""Tests for the spook__list_zones tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING

from custom_components.spook import llm as spook_llm
import probatio
import pytest
from tests.ectoplasms.homeassistant.tools.conftest import llm_context, offered

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.homeassistant.tools.conftest import CallTool

_NAME = "spook__list_zones"

ZONE_TOOLS = {"spook__create_zone", "spook__list_zones", "spook__update_zone"}


def test_no_zone_integration_no_tools(hass: HomeAssistant) -> None:
    """Test no zone tool is handed out without the zone integration."""
    assert not offered(hass) & ZONE_TOOLS


@pytest.mark.usefixtures("zones")
def test_zone_integration_offers_its_tools(hass: HomeAssistant) -> None:
    """Test every zone tool is handed out once it is set up, plainly."""
    assert offered(hass) >= ZONE_TOOLS


@pytest.mark.usefixtures("zones")
async def test_list_zones(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test the zones come home first, then by name, with where each is from."""
    result = await call(_NAME, hass_admin_user)

    assert not result.error
    assert result.data["total"] == 3  # noqa: PLR2004
    home, beach, work = result.data["zones"]

    assert home["entity_id"] == "zone.home"
    assert home["latitude"] == hass.config.latitude
    assert home["longitude"] == hass.config.longitude
    assert home["source"] == "home"
    assert home["editable"] is False

    assert beach["name"] == "Beach"
    assert beach["source"] == "yaml"
    assert beach["editable"] is False

    assert work == {
        "entity_id": "zone.work",
        "name": "Work",
        "latitude": 52.37,
        "longitude": 4.89,
        "radius": 200.0,
        "passive": False,
        "icon": "mdi:briefcase",
        "source": "ui",
        "editable": True,
        "people": [],
    }


@pytest.mark.usefixtures("people")
async def test_who_is_in_each_zone(hass_admin_user: MockUser, call: CallTool) -> None:
    """Test the people in a zone come by name."""
    result = await call(_NAME, hass_admin_user)

    zones = {zone["entity_id"]: zone for zone in result.data["zones"]}
    assert zones["zone.work"]["people"] == [
        {"entity_id": "person.frenck", "name": "Frenck"}
    ]
    assert zones["zone.home"]["people"] == [
        {"entity_id": "person.guest", "name": "Guest"}
    ]
    assert zones["zone.beach"]["people"] == []


@pytest.mark.usefixtures("people")
async def test_in_a_zone_by_state_alone(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a person counts in a zone their tracker names but does not list.

    Older GPS trackers report the zone by name only. Home Assistant then
    leaves the person out of the zone, while their own state says they are
    in it, and spook__list_people says so too.
    """
    hass.states.async_set(
        "device_tracker.frenck_phone",
        "Work",
        {
            "friendly_name": "Frenck's phone",
            "source_type": "gps",
            "latitude": 52.37,
            "longitude": 4.89,
            "gps_accuracy": 10,
        },
    )
    await hass.async_block_till_done()
    assert hass.states.get("zone.work").attributes["persons"] == []

    result = await call(_NAME, hass_admin_user)

    zones = {zone["entity_id"]: zone for zone in result.data["zones"]}
    assert zones["zone.work"]["people"] == [
        {"entity_id": "person.frenck", "name": "Frenck"}
    ]


@pytest.mark.usefixtures("zones")
def test_zone_tool_schemas_convert_plainly(hass: HomeAssistant) -> None:
    """Test the coordinates and radius come out as numbers a model reads.

    Home Assistant's own test of every schema only sees the tools that are
    always on offer, and these only are once the zones are set up.
    """
    tools = spook_llm.async_get_tools(
        hass, llm_context(None), spook_llm.LLM_API_HOME_ASSISTANT
    )
    assert tools is not None
    for tool in tools.tools:
        if tool.name not in ZONE_TOOLS:
            continue
        schema = probatio.to_openapi(tool.parameters)
        assert "allOf" not in str(schema), tool.name
        if "radius" in schema.get("properties", {}):
            assert schema["properties"]["radius"]["type"] == "number"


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
