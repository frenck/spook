"""Tests for the spook__house_layout tool.

A house with a ground floor, a kitchen on it, a living room known as the
lounge, and a garden on no floor. The plan of the person adds to that.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.helpers import area_registry as ar, floor_registry as fr

import pytest
from custom_components.spook.base.settings import async_get_settings
from tests.ectoplasms.homeassistant.tools.conftest import confirming

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.auth.models import User
    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.homeassistant.tools.conftest import CallTool

_NAME = "spook__house_layout"

# Two floors, the person's words: the ground floor by another case, the
# living room by its alias, and a new floor with new rooms.
_PLAN: dict[str, Any] = {
    "floors": [
        {"name": "ground floor", "level": 0, "areas": ["KITCHEN", "Lounge", "Hall"]},
        {"name": "First floor", "level": 1, "areas": ["Bedroom", "Bathroom"]},
    ],
    "areas": ["Garden", "Driveway"],
}


# Not outside: not marked itself, and not on a floor that is.
_INSIDE: dict[str, Any] = {"outside": False, "outside_from": None}


@pytest.fixture
def call(call: CallTool) -> CallTool:
    """Confirm the way a model does: with the token of the preview it was shown."""
    return confirming(call)


@pytest.fixture
def house(hass: HomeAssistant) -> dict[str, str]:
    """Return the IDs of what is in the house before the plan."""
    floor_registry = fr.async_get(hass)
    area_registry = ar.async_get(hass)

    ground = floor_registry.async_create("Ground floor", level=0)
    attic = floor_registry.async_create("Attic", level=2)
    kitchen = area_registry.async_create("Kitchen", floor_id=ground.floor_id)
    living = area_registry.async_create(
        "Living room", aliases={"Lounge"}, floor_id=ground.floor_id
    )
    garden = area_registry.async_create("Garden", floor_id=ground.floor_id)
    shed = area_registry.async_create("Shed")
    return {
        "ground": ground.floor_id,
        "attic": attic.floor_id,
        "kitchen": kitchen.id,
        "living": living.id,
        "garden": garden.id,
        "shed": shed.id,
    }


def _layout(hass: HomeAssistant) -> dict[str, str | None]:
    """Return each area of the house, with the name of its floor."""
    floor_registry = fr.async_get(hass)
    layout: dict[str, str | None] = {}
    for area in ar.async_get(hass).async_list_areas():
        floor = floor_registry.async_get_floor(area.floor_id) if area.floor_id else None
        layout[area.name] = floor.name if floor is not None else None
    return layout


def _floors(hass: HomeAssistant) -> dict[str, int | None]:
    """Return each floor of the house, with its level."""
    return {floor.name: floor.level for floor in fr.async_get(hass).async_list_floors()}


async def test_the_preview_changes_nothing(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    house: dict[str, str],
) -> None:
    """Test without confirm it says what would happen, with a token, and does nothing."""
    before = (_layout(hass), _floors(hass))

    result = await call(_NAME, hass_admin_user, **_PLAN)

    assert not result.error
    data = result.data
    assert data["action"] == "nothing_changed"
    assert data["confirm"]
    assert data["create"] == {
        "floors": [{"name": "First floor", "level": 1, "outside": False}],
        "areas": [
            {"name": "Hall", "floor": "Ground floor", **_INSIDE},
            {"name": "Bedroom", "floor": "First floor", **_INSIDE},
            {"name": "Bathroom", "floor": "First floor", **_INSIDE},
            {"name": "Driveway", "floor": None, **_INSIDE},
        ],
    }
    assert data["move"] == []
    assert data["already_there"]["floors"] == [
        {
            "floor_id": house["ground"],
            "name": "Ground floor",
            "level": 0,
            "matched_by": "name",
            "outside": False,
        }
    ]
    assert data["already_there"]["areas"] == [
        {
            "area_id": house["kitchen"],
            "name": "Kitchen",
            "floor": "Ground floor",
            "matched_by": "name",
            **_INSIDE,
        },
        {
            "area_id": house["living"],
            "name": "Living room",
            "floor": "Ground floor",
            "matched_by": "alias",
            "plan_name": "Lounge",
            **_INSIDE,
        },
        # On no floor in the plan, it stays on the floor it is on.
        {
            "area_id": house["garden"],
            "name": "Garden",
            "floor": "Ground floor",
            "matched_by": "name",
            **_INSIDE,
        },
    ]
    assert data["not_in_plan"] == {
        "floors": [
            {
                "floor_id": house["attic"],
                "name": "Attic",
                "level": 2,
                "outside": False,
            }
        ],
        "areas": [{"area_id": house["shed"], "name": "Shed", "floor": None, **_INSIDE}],
    }
    assert (_layout(hass), _floors(hass)) == before


async def test_confirmed_it_lays_out_what_is_missing(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    house: dict[str, str],
) -> None:
    """Test a confirm makes the floors with their level, and the areas on them.

    Matched by name or alias in any case, nothing is made twice, and what
    the plan does not name is left as it was.
    """
    result = await call(_NAME, hass_admin_user, **_PLAN, confirm=True)

    assert not result.error
    data = result.data
    assert data["action"] == "laid_out"
    assert [floor["name"] for floor in data["created"]["floors"]] == ["First floor"]
    assert [area["name"] for area in data["created"]["areas"]] == [
        "Hall",
        "Bedroom",
        "Bathroom",
        "Driveway",
    ]
    assert data["moved"] == []

    assert _floors(hass) == {"Ground floor": 0, "Attic": 2, "First floor": 1}
    assert _layout(hass) == {
        "Kitchen": "Ground floor",
        "Living room": "Ground floor",
        "Garden": "Ground floor",
        "Shed": None,
        "Hall": "Ground floor",
        "Bedroom": "First floor",
        "Bathroom": "First floor",
        "Driveway": None,
    }
    assert ar.async_get(hass).async_get_area(house["living"]).aliases == {"Lounge"}


async def test_the_same_plan_twice_changes_nothing(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    house: dict[str, str],  # noqa: ARG001 # pylint: disable=unused-argument
) -> None:
    """Test a plan the house already matches changes nothing, and says so."""
    await call(_NAME, hass_admin_user, **_PLAN, confirm=True)
    after = (_layout(hass), _floors(hass))

    result = await call(_NAME, hass_admin_user, **_PLAN)

    assert not result.error
    assert result.data["action"] == "nothing_to_change"
    assert "confirm" not in result.data
    assert result.data["create"] == {"floors": [], "areas": []}
    assert result.data["move"] == []

    # A confirm sent again, with the token of the first preview, is no error.
    result = await call(_NAME, hass_admin_user, **_PLAN, confirm="old token")
    assert not result.error
    assert result.data["action"] == "nothing_to_change"
    assert (_layout(hass), _floors(hass)) == after


async def test_an_area_moves_to_the_floor_of_the_plan(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    house: dict[str, str],
) -> None:
    """Test an area named under another floor moves, also to a new floor."""
    plan = {
        "floors": [
            {"name": "Attic", "areas": ["kitchen"]},
            {"name": "Basement", "level": -1, "areas": ["Shed"]},
        ]
    }

    preview = await call(_NAME, hass_admin_user, **plan)
    assert preview.data["move"] == [
        {
            "area_id": house["kitchen"],
            "area": "Kitchen",
            "from_floor": "Ground floor",
            "to_floor": "Attic",
            **_INSIDE,
        },
        {
            "area_id": house["shed"],
            "area": "Shed",
            "from_floor": None,
            "to_floor": "Basement",
            **_INSIDE,
        },
    ]

    result = await call(_NAME, hass_admin_user, **plan, confirm=True)

    assert not result.error
    assert result.data["moved"] == preview.data["move"]
    assert result.data["created"]["areas"] == []
    assert _layout(hass) == {
        "Kitchen": "Attic",
        "Living room": "Ground floor",
        "Garden": "Ground floor",
        "Shed": "Basement",
    }
    assert _floors(hass) == {"Ground floor": 0, "Attic": 2, "Basement": -1}


async def test_an_existing_floor_keeps_its_level(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    house: dict[str, str],  # noqa: ARG001 # pylint: disable=unused-argument
) -> None:
    """Test a level in the plan does not change a floor that is there."""
    result = await call(
        _NAME,
        hass_admin_user,
        floors=[{"name": "Attic", "level": 3, "areas": ["Storage"]}],
        confirm=True,
    )

    assert not result.error
    assert _floors(hass) == {"Ground floor": 0, "Attic": 2}
    assert _layout(hass)["Storage"] == "Attic"


async def test_a_change_since_the_preview_is_refused(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    house: dict[str, str],  # noqa: ARG001 # pylint: disable=unused-argument
) -> None:
    """Test a confirm after the house changed changes nothing."""
    preview = await call(_NAME, hass_admin_user, **_PLAN)
    ar.async_get(hass).async_create("Office")
    before = (_layout(hass), _floors(hass))

    result = await call(
        _NAME, hass_admin_user, **_PLAN, confirm=preview.data["confirm"]
    )

    assert result.error
    assert "preview" in result.data["error"]
    assert (_layout(hass), _floors(hass)) == before


@pytest.mark.parametrize(
    ("plan", "said"),
    [
        (
            {"floors": [{"name": "Upstairs"}, {"name": "upstairs "}]},
            "floor Upstairs twice",
        ),
        ({"areas": ["Hall", "hall"]}, "area Hall twice"),
        (
            {
                "floors": [
                    {"name": "Upstairs", "areas": ["Study"]},
                    {"name": "Downstairs", "areas": ["Study"]},
                ]
            },
            "under Upstairs and under Downstairs",
        ),
        (
            {"floors": [{"name": "Upstairs", "areas": ["Study"]}], "areas": ["Study"]},
            "under Upstairs and on no floor",
        ),
        # The same area of the house, once by its name and once by its alias.
        ({"areas": ["Living room", "Lounge"]}, "same area"),
        ({"areas": [" "]}, "no name"),
        ({}, "empty"),
    ],
)
@pytest.mark.usefixtures("house")
async def test_a_plan_that_cannot_be_laid_out_is_refused(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    plan: dict[str, Any],
    said: str,
) -> None:
    """Test a plan naming something twice, or nothing, is refused whole."""
    before = (_layout(hass), _floors(hass))

    result = await call(_NAME, hass_admin_user, **plan)

    assert result.error
    assert said in result.data["error"]
    assert (_layout(hass), _floors(hass)) == before


async def test_an_alias_of_two_areas_is_refused(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
) -> None:
    """Test an alias two areas share is not guessed at."""
    area_registry = ar.async_get(hass)
    area_registry.async_create("Front room", aliases={"Den"})
    area_registry.async_create("Back room", aliases={"Den"})

    result = await call(_NAME, hass_admin_user, areas=["Den"])

    assert result.error
    assert "Back room, Front room" in result.data["error"]
    assert result.data["error"].endswith("Nothing was changed.")
    assert _layout(hass) == {"Front room": None, "Back room": None}


async def test_only_an_administrator_lays_out(
    hass: HomeAssistant,
    call: CallTool,
    paulus: User,
) -> None:
    """Test a user who is not an administrator changes nothing."""
    result = await call(_NAME, paulus, areas=["Kitchen"])

    assert result.error
    assert not ar.async_get(hass).areas


def _mark_outside(hass: HomeAssistant, kind: str, place_id: str) -> None:
    """Mark a floor or an area outside, the way spook__set_outside does."""
    async_get_settings(hass).async_set_outside(kind, place_id, outside=True)


async def test_the_preview_says_what_is_outside(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    house: dict[str, str],
) -> None:
    """Test floors and areas that are there say if they are outside, and why.

    The ground floor is outside, so its kitchen is too, by its floor. The
    garden on it was marked itself as well: marked itself goes first. Out of
    the plan, the attic and the shed say it the same way.
    """
    _mark_outside(hass, "floor", house["ground"])
    _mark_outside(hass, "floor", house["attic"])
    _mark_outside(hass, "area", house["garden"])
    _mark_outside(hass, "area", house["shed"])

    data = (await call(_NAME, hass_admin_user, **_PLAN)).data

    assert data["already_there"]["floors"][0]["outside"] is True
    assert {
        row["name"]: (row["outside"], row["outside_from"])
        for row in data["already_there"]["areas"]
    } == {
        "Kitchen": (True, "floor"),
        "Living room": (True, "floor"),
        "Garden": (True, "area"),
    }
    # A new area on an outside floor is outside the moment it is made.
    assert {
        row["name"]: (row["outside"], row["outside_from"])
        for row in data["create"]["areas"]
    } == {
        "Hall": (True, "floor"),
        "Bedroom": (False, None),
        "Bathroom": (False, None),
        "Driveway": (False, None),
    }
    assert data["create"]["floors"][0]["outside"] is False
    assert data["not_in_plan"]["floors"][0]["outside"] is True
    assert data["not_in_plan"]["areas"][0]["outside_from"] == "area"


async def test_a_move_says_what_is_outside_after_it(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    house: dict[str, str],
) -> None:
    """Test a moved area says if it is outside as it will be after the move.

    Off the outside ground floor, the kitchen is no longer outside, but the
    garden, marked itself, still is. Onto the outside attic, the shed is.
    """
    _mark_outside(hass, "floor", house["ground"])
    _mark_outside(hass, "floor", house["attic"])
    _mark_outside(hass, "area", house["garden"])
    plan = {
        "floors": [
            {"name": "Basement", "level": -1, "areas": ["Kitchen", "Garden"]},
            {"name": "Attic", "areas": ["Shed"]},
        ]
    }

    move = (await call(_NAME, hass_admin_user, **plan)).data["move"]

    assert {row["area"]: (row["outside"], row["outside_from"]) for row in move} == {
        "Kitchen": (False, None),
        "Garden": (True, "area"),
        "Shed": (True, "floor"),
    }


async def test_laid_out_it_says_what_the_preview_said(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    house: dict[str, str],
) -> None:
    """Test the rows of what was made and moved say outside as the preview did.

    Row for row: what the preview would create and move, made and moved.
    """
    _mark_outside(hass, "floor", house["ground"])
    _mark_outside(hass, "floor", house["attic"])
    _mark_outside(hass, "area", house["garden"])
    plan = {
        "floors": [
            {"name": "Basement", "level": -1, "areas": ["Kitchen", "Garden"]},
            {"name": "Attic", "areas": ["Shed", "Loft"]},
            {"name": "Ground floor", "areas": ["Porch"]},
        ]
    }

    preview = (await call(_NAME, hass_admin_user, **plan)).data
    done = (await call(_NAME, hass_admin_user, **plan, confirm=preview["confirm"])).data

    assert done["action"] == "laid_out"
    assert done["moved"] == preview["move"]
    assert [
        {key: value for key, value in row.items() if key != "floor_id"}
        for row in done["created"]["floors"]
    ] == preview["create"]["floors"]
    assert [
        {key: value for key, value in row.items() if key != "area_id"}
        for row in done["created"]["areas"]
    ] == preview["create"]["areas"]
    assert {
        row["name"]: (row["outside"], row["outside_from"])
        for row in done["created"]["areas"]
    } == {"Loft": (True, "floor"), "Porch": (True, "floor")}


async def test_marked_outside_since_the_preview_is_refused(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    house: dict[str, str],
) -> None:
    """Test a confirm after a floor of the plan was marked outside changes nothing.

    The preview said the hall would be made inside: it no longer would be.
    """
    preview = await call(_NAME, hass_admin_user, **_PLAN)
    _mark_outside(hass, "floor", house["ground"])
    before = (_layout(hass), _floors(hass))

    result = await call(
        _NAME, hass_admin_user, **_PLAN, confirm=preview.data["confirm"]
    )

    assert result.error
    assert "outside" in result.data["error"]
    assert (_layout(hass), _floors(hass)) == before
