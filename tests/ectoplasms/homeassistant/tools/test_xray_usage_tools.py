"""Tests for Spook's X-ray tools about what uses what: impact, reach and single points.

The home of `tests.xray.xray_usage_home`: the model behind these is tested
there, so these hold what a model reads.
"""

# pylint: disable=redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.helpers import entity_registry as er
import pytest

from custom_components.spook.ectoplasms.homeassistant.tools import xray_impact
from custom_components.spook.xray.model import DATA_XRAY
from custom_components.spook.xray.usage import DATA_XRAY_USAGE
from tests.xray.xray_usage_home import async_set_up_home

if TYPE_CHECKING:
    from pathlib import Path

    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from .conftest import CallTool

IMPACT = "spook__xray_impact"
REACH = "spook__automation_reach"
SINGLE_POINTS = "spook__xray_single_points"

# What connects through the coordinator: the router, the sensor behind it,
# and the lamp.
BEHIND_THE_COORDINATOR = 3


@pytest.fixture(autouse=True)
async def stop_xray(hass: HomeAssistant) -> Any:
    """Stop X-ray after each test, the way Spook unloading does."""
    yield
    for key in (DATA_XRAY_USAGE, DATA_XRAY):
        if (kept := hass.data.get(key)) is not None:
            kept.async_stop()


@pytest.fixture
async def home(
    hass: HomeAssistant, hass_storage: dict[str, Any], tmp_path: Path
) -> dict[str, str]:
    """Set up the home, with every kind of place that uses it."""
    return await async_set_up_home(hass, hass_storage, tmp_path)


def _place(rows: list[dict[str, Any]], place_id: str) -> dict[str, Any]:
    """Return one place of a tool answer."""
    return next(row for row in rows if row["id"] == place_id)


async def test_impact_of_a_device(
    call: CallTool, hass_admin_user: MockUser, home: dict[str, str]
) -> None:
    """Test what uses the lamp, said the short way, by name or through a room."""
    result = await call(IMPACT, hass_admin_user, thing="Lamp")

    assert not result.error, result.data
    assert result.data["thing"]["id"] == home["lamp"]
    assert result.data["total"] == len(result.data["uses"])
    uses = result.data["uses"]
    assert _place(uses, "automation.lamp_on_motion") == {
        "kind": "automation",
        "id": "automation.lamp_on_motion",
        "name": "Lamp on motion",
        "names": [home["kitchen_lamp"]],
        "roles": ["does"],
    }
    assert _place(uses, "automation.kitchen_off")["through"] == ["area Kitchen"]
    assert _place(uses, "automation.the_lamp_itself")["names"] == ["device"]
    assert _place(uses, "automation.from_a_blueprint")["blueprint"] == (
        "spook/lamp.yaml"
    )
    assert "behind" not in result.data
    assert any(
        "Every light (automation: goes through many entities at once)" in said
        for said in result.data["not_read"]
    )


async def test_impact_of_an_entity_and_of_a_hub(
    call: CallTool, hass_admin_user: MockUser, home: dict[str, str]
) -> None:
    """Test an entity is asked about as itself, and a hub says what is behind it."""
    result = await call(IMPACT, hass_admin_user, thing=home["plug_switch"])

    assert not result.error, result.data
    assert result.data["thing"] == {"entity_id": home["plug_switch"]}
    assert _place(result.data["uses"], "automation.switched_off")["off"] == (
        "switched off"
    )

    result = await call(IMPACT, hass_admin_user, thing="Coordinator", limit=1)
    assert not result.error, result.data
    assert result.data["behind"]["things"] == BEHIND_THE_COORDINATOR
    assert result.data["behind"]["total"] > 1
    assert len(result.data["behind"]["uses"]) == 1
    assert result.data["behind"]["another_network"] == 0
    assert result.data["behind"]["reached_total"] > 1
    assert len(result.data["behind"]["reached"]) == 1

    result = await call(IMPACT, hass_admin_user, thing="Coordinator")
    kitchen_off = _place(result.data["behind"]["reached"], "automation.kitchen_off")
    assert kitchen_off["through"] == ["area Kitchen"]
    assert kitchen_off["behind"] == "1 of 1"
    assert "another_network" not in kitchen_off

    result = await call(IMPACT, hass_admin_user, thing="nothing at all")
    assert result.error


@pytest.mark.usefixtures("home")
async def test_impact_of_what_the_model_lost_is_said_as_me(
    call: CallTool, hass_admin_user: MockUser, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test a thing gone from the model between two reads is said as "I"."""
    monkeypatch.setattr(xray_impact, "async_impact", lambda *_, **__: None)

    result = await call(IMPACT, hass_admin_user, thing="Lamp")

    assert result.error
    assert result.data["error"] == "I do not know 'Lamp' yet. Ask again."


async def test_impact_of_an_entity_found_another_way(
    call: CallTool, hass_admin_user: MockUser, home: dict[str, str]
) -> None:
    """Test an entity found by its ID in another case is that entity, not its device."""
    result = await call(IMPACT, hass_admin_user, thing=home["lamp_signal"].upper())

    assert not result.error, result.data
    assert result.data["thing"] == {"entity_id": home["lamp_signal"]}
    # Naming the kitchen lamp is no use of its signal.
    assert "automation.lamp_on_motion" not in {row["id"] for row in result.data["uses"]}


@pytest.mark.usefixtures("home")
async def test_impact_of_an_entity_without_a_device_in_another_case(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test an entity without a device is found by its ID in another case too."""
    loose = (
        er.async_get(hass)
        .async_get_or_create("switch", "demo", "loose", suggested_object_id="loose")
        .entity_id
    )

    for asked in (loose, loose.upper()):
        result = await call(IMPACT, hass_admin_user, thing=asked)

        assert not result.error, result.data
        assert result.data["thing"] == {"entity_id": loose}


async def test_reach_of_an_automation(
    call: CallTool, hass_admin_user: MockUser, home: dict[str, str]
) -> None:
    """Test what the floor automation touches, and what an unsure one says."""
    result = await call(REACH, hass_admin_user, automation="Upstairs")

    assert not result.error, result.data
    assert result.data["automation"]["id"] == "automation.upstairs"
    devices = {row["id"]: row["how"] for row in result.data["devices"]["devices"]}
    assert devices[home["lamp"]] == [f"through floor {home['upstairs']}"]
    hubs = {row["id"]: row["hubs"] for row in result.data["devices"]["devices"]}
    assert hubs[home["sensor"]] == [home["router"], home["coordinator"]]
    assert hubs[home["coordinator"]] == []
    assert [hub["id"] for hub in result.data["hubs"]] == [
        home["coordinator"],
        home["router"],
    ]
    assert "unsure" not in result.data

    # An entity it names carries its room by name, the way a person reads it.
    result = await call(REACH, hass_admin_user, automation="Lamp on motion")
    assert not result.error, result.data
    assert result.data["entities"]["entities"] == [
        {
            "entity_id": home["kitchen_lamp"],
            "device": home["lamp"],
            "area": "Kitchen",
            "known": True,
            "roles": ["does"],
        }
    ]

    result = await call(REACH, hass_admin_user, automation="automation.some_room")
    assert not result.error, result.data
    assert result.data["devices"]["total"] == 0
    assert result.data["unsure"]

    result = await call(REACH, hass_admin_user, automation="nothing")
    assert result.error


async def test_single_points(
    call: CallTool, hass_admin_user: MockUser, home: dict[str, str]
) -> None:
    """Test the coordinator is what the most depends on."""
    result = await call(SINGLE_POINTS, hass_admin_user)

    assert not result.error, result.data
    top = result.data["hubs"][0]
    assert top["id"] == home["coordinator"]
    assert top["behind"] == BEHIND_THE_COORDINATOR
    assert top["by_kind"]["automation"] >= 1
    assert top["another_network"] == 0
    assert top["places_another_network"] == 0
    # The kitchen, upstairs and the label reach the lamp behind it.
    assert top["places_reached"] > 0
