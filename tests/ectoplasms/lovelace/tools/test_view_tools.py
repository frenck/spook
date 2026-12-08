"""Tests for spook__delete_view and spook__move_view."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from custom_components.spook.dashboards.tools import fingerprint
import pytest

from tests.tool_helpers import async_call_tool

from .house import (
    COOKING,
    HOME,
    KITCHEN,
    PANTRY,
    async_saved,
    async_set_up_house,
)

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

_DELETE = "spook__delete_view"
_MOVE = "spook__move_view"

# The position of the last of the three views of the kitchen.
_LAST = 2


@pytest.fixture(autouse=True)
async def house(hass: HomeAssistant, hass_storage: dict[str, Any]) -> None:
    """Set up the house with its dashboards."""
    await async_set_up_house(hass, hass_storage)


async def test_delete_a_view(hass: HomeAssistant, hass_admin_user: MockUser) -> None:
    """Test a view goes with its cards, and the views after it move up."""
    result = await async_call_tool(
        hass,
        _DELETE,
        hass_admin_user,
        dashboard=KITCHEN,
        view="home",
        expected_hash=fingerprint(HOME),
    )

    assert not result.error, result.data
    assert result.data["action"] == "deleted"
    assert result.data["cards"] == len(HOME["cards"])
    saved = await async_saved(hass)
    assert saved["views"] == [COOKING, PANTRY]
    assert saved["title"] == "Kitchen"


async def test_move_a_view(hass: HomeAssistant, hass_admin_user: MockUser) -> None:
    """Test a view takes another position, and stays exactly as it was."""
    result = await async_call_tool(
        hass,
        _MOVE,
        hass_admin_user,
        dashboard=KITCHEN,
        view=2,
        expected_hash=fingerprint(PANTRY),
        index=0,
    )

    assert not result.error, result.data
    assert result.data["action"] == "moved"
    assert result.data["from_index"] == _LAST
    assert result.data["view"]["index"] == 0
    assert (await async_saved(hass))["views"] == [PANTRY, HOME, COOKING]


async def test_move_a_view_past_the_end(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a position past the last puts the view at the end."""
    result = await async_call_tool(
        hass,
        _MOVE,
        hass_admin_user,
        dashboard=KITCHEN,
        view="home",
        expected_hash=fingerprint(HOME),
        index=10,
    )

    assert not result.error, result.data
    assert result.data["view"]["index"] == _LAST
    assert (await async_saved(hass))["views"] == [COOKING, PANTRY, HOME]


async def test_move_a_view_to_where_it_is(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a view moved to its own position saves nothing."""
    before = await async_saved(hass)

    result = await async_call_tool(
        hass,
        _MOVE,
        hass_admin_user,
        dashboard=KITCHEN,
        view="cooking",
        expected_hash=fingerprint(COOKING),
        index=1,
    )

    assert not result.error, result.data
    assert result.data["action"] == "unchanged"
    assert await async_saved(hass) is before


@pytest.mark.parametrize("name", [_DELETE, _MOVE])
@pytest.mark.parametrize(
    ("args", "message"),
    [
        ({"expected_hash": "abc"}, "changed since"),
        ({"view": "nope"}, "no view"),
        ({"dashboard": "dashboard-yaml"}, "YAML"),
        ({"dashboard": "dashboard-map"}, "strategy"),
        ({"dashboard": "dashboard-nope"}, "no dashboard"),
    ],
)
async def test_view_tool_refusals(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    name: str,
    args: dict[str, Any],
    message: str,
) -> None:
    """Test every refusal says why, and nothing is saved."""
    before = await async_saved(hass)
    call = {
        "dashboard": KITCHEN,
        "view": "home",
        "expected_hash": fingerprint(HOME),
        "index": 1,
        **args,
    }
    if name == _DELETE:
        del call["index"]

    result = await async_call_tool(hass, name, hass_admin_user, **call)

    assert result.error
    assert message in result.data["error"]
    assert await async_saved(hass) == before


async def test_view_tools_refuse_who_is_not_an_administrator(
    hass: HomeAssistant, hass_read_only_user: MockUser
) -> None:
    """Test a user who is no administrator, or no user at all, changes nothing."""
    before = await async_saved(hass)
    for user in (hass_read_only_user, None):
        for name, args in ((_DELETE, {}), (_MOVE, {"index": 1})):
            result = await async_call_tool(
                hass,
                name,
                user,
                dashboard=KITCHEN,
                view="home",
                expected_hash=fingerprint(HOME),
                **args,
            )
            assert result.error
    assert await async_saved(hass) == before
