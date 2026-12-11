"""Tests for Spook's X-ray tool about what wants a look in the home."""

# pylint: disable=redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING
from unittest.mock import patch

from homeassistant.helpers import issue_registry as ir
import pytest

from custom_components.spook.ectoplasms.homeassistant.tools.xray_problems import (
    SpookTool,
)
from custom_components.spook.const import DOMAIN
from custom_components.spook.issues.exclusions import IssueOwner, async_get_issue_owners
from custom_components.spook.xray.model import DATA_XRAY, async_get_xray
from custom_components.spook.xray.problems import async_problems
from custom_components.spook.llm_tools.base import READ_ONLY
from tests.xray.xray_problems_house import EXPECTED_FLOORS, ProblemsHouse

if TYPE_CHECKING:
    from collections.abc import Iterator

    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from .conftest import CallTool

PROBLEMS = "spook__xray_problems"


@pytest.fixture(autouse=True)
def stop_xray(hass: HomeAssistant) -> Iterator[None]:
    """Stop the model following the home, after the test."""
    yield
    if (xray := hass.data.get(DATA_XRAY)) is not None:
        xray.async_stop()


async def test_it_says_what_wants_a_look(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test the whole home: devices not reachable first, rooms, repairs."""
    house = ProblemsHouse(hass)
    await hass.async_block_till_done()
    ir.async_create_issue(
        hass,
        "zha",
        "door_battery",
        is_fixable=False,
        severity=ir.IssueSeverity.WARNING,
        translation_key="door_battery",
        translation_placeholders={"entity": "binary_sensor.door"},
    )

    result = await call(PROBLEMS, hass_admin_user)

    assert not result.error, result.data
    assert result.data["counts"]["devices"] == 7  # noqa: PLR2004
    assert result.data["low_at"] == {"level": 20, "from": "spook_settings"}
    marks = [device["mark"] for device in result.data["devices"]]
    assert marks == sorted(marks, key=lambda mark: mark != "unreachable")
    tv = next(device for device in result.data["devices"] if device["name"] == "TV")
    assert tv["area"] == "Hall"
    assert tv["battery"]["entity_id"] == "sensor.tv_remote_battery"
    (repair,) = result.data["repairs"]
    # No translation for a made-up issue: the repairs page's own fallback.
    assert repair["title"] == "zha: door_battery"
    assert repair["rooms"] == ["Hall"]
    assert repair["placed_by"] == "named"
    rooms = {room["name"]: room for room in result.data["rooms"]}
    assert rooms["Hall"]["repairs"] == 1
    assert rooms[None]["devices"] == 1
    assert house.devices["Lamp"] not in {
        device["id"] for device in result.data["devices"]
    }
    assert "spook__next_steps" in result.data["what_else"]


async def test_a_repair_without_a_key_is_titled_by_its_id(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a repair without a translation key looks its title up by its ID.

    The way Home Assistant's repairs page does.
    """
    ir.async_create_issue(
        hass,
        "zha",
        "door_battery",
        is_fixable=False,
        severity=ir.IssueSeverity.WARNING,
        translation_key=None,  # type: ignore[arg-type]
        translation_placeholders={"entity": "binary_sensor.door"},
    )
    titles = {"component.zha.issues.door_battery.title": "Battery of {entity}"}

    with patch(
        "custom_components.spook.ectoplasms.homeassistant.tools.xray_problems."
        "async_get_translations",
        return_value=titles,
    ):
        result = await call(PROBLEMS, hass_admin_user)

    assert not result.error, result.data
    assert result.data["repairs"][0]["title"] == "Battery of binary_sensor.door"


async def test_a_repair_on_a_floor_says_the_floor(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a repair that sits on a floor, in no room, says which floor."""
    ProblemsHouse(hass)
    await hass.async_block_till_done()
    async_get_issue_owners(hass)["floor_unknown_references_first"] = IssueOwner(
        "floor", "first", ("light.gone",)
    )
    ir.async_create_issue(
        hass,
        DOMAIN,
        "floor_unknown_references_first",
        is_fixable=False,
        severity=ir.IssueSeverity.WARNING,
        translation_key="floor_unknown_references",
    )

    result = await call(PROBLEMS, hass_admin_user)

    assert not result.error, result.data
    (repair,) = result.data["repairs"]
    assert (repair["rooms"], repair["floors"]) == ([], ["First"])


async def test_notes_spook_has_about_itself_are_skipped(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test the tool counts what the panel counts: no note about Spook itself."""
    ProblemsHouse(hass)
    await hass.async_block_till_done()
    for issue_id in ("welcome", "restart_required"):
        ir.async_create_issue(
            hass,
            DOMAIN,
            issue_id,
            is_fixable=True,
            severity=ir.IssueSeverity.WARNING,
            translation_key=issue_id,
            translation_placeholders={"count": "0"},
        )

    result = await call(PROBLEMS, hass_admin_user)
    model = await async_get_xray(hass).async_index()
    panel = await async_problems(hass, model)

    assert not result.error, result.data
    assert result.data["repairs"] == []
    assert result.data["not_in_house"] == []
    assert result.data["counts"] == panel["counts"]
    assert result.data["counts"]["repairs"] == 0


async def test_a_room_by_its_name(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test one room, by its name."""
    ProblemsHouse(hass)
    await hass.async_block_till_done()

    result = await call(PROBLEMS, hass_admin_user, area="Attic")

    assert not result.error, result.data
    assert [device["name"] for device in result.data["devices"]] == ["Thermostat"]


@pytest.mark.parametrize(
    ("floor", "floor_id"), [("Ground", "ground"), ("First", "first")]
)
async def test_a_floor_counts_what_the_panel_counts(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    floor: str,
    floor_id: str,
) -> None:
    """Test one floor, by its name, counts what the panel's page of it counts."""
    ProblemsHouse(hass)
    await hass.async_block_till_done()

    result = await call(PROBLEMS, hass_admin_user, floor=floor)

    assert not result.error, result.data
    expected = EXPECTED_FLOORS[floor_id]
    assert result.data["counts"]["unreachable"] == expected["unreachable"]
    assert result.data["counts"]["low"] == expected["low"]
    assert result.data["not_in_house"] == []


async def test_a_floor_and_a_room_at_once(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a floor and a room at once is refused, said so."""
    result = await call(PROBLEMS, hass_admin_user, floor="First", area="Attic")

    assert result.error
    assert "not both" in result.data["error"]


def test_it_only_reads() -> None:
    """Test the tool says it changes nothing."""
    assert SpookTool.annotations == READ_ONLY
