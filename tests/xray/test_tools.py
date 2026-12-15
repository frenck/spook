"""Tests for what X-ray's tools share: energy floors, and what they cannot tell.

A floor is the sum of its rooms, never measured. The tools that give
floors are tested with a real home in `test_xray_energy_tools.py` and
`test_always_on.py`. What the tools say they could not read or do not
know yet, they say as "I", the way Spook speaks.
"""

from __future__ import annotations

from types import SimpleNamespace
from typing import TYPE_CHECKING, Any, cast

from homeassistant.helpers import device_registry as dr
import pytest
from pytest_homeassistant.common import MockConfigEntry

from custom_components.spook.templates.doubt import UNSURE_GOES_THROUGH_MANY
from custom_components.spook.xray.model import ModelArea, ModelFloor
from custom_components.spook.xray.tools import (
    ALWAYS_ON_FLOORS,
    KWH_FLOORS,
    WATTS_FLOORS,
    async_find_device,
    energy_floors,
    not_read_says,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

    from custom_components.spook.xray.model import Model

HOME = 1000.0

# The hall on Always on, the one room of the ground floor with a number.
HALL_ALWAYS_ON = 15.0

# Two rooms of 0.1 and 0.2 kWh, which floats add up to 0.30000000000000004.
KITCHEN_AND_HALL_KWH = 0.3


def _model() -> Model:
    """Return a home of three floors, a room on none, one on a floor gone."""
    floors = {
        "ground": ModelFloor(
            id="ground", name="Ground floor", level=0, icon=None, position=0
        ),
        "up": ModelFloor(id="up", name="Upstairs", level=1, icon=None, position=1),
        "attic": ModelFloor(id="attic", name="Attic", level=2, icon=None, position=2),
    }
    areas = {
        area.id: area
        for area in (
            ModelArea(id="kitchen", name="Kitchen", floor_id="ground", icon=None),
            ModelArea(id="hall", name="Hall", floor_id="ground", icon=None),
            ModelArea(id="bedroom", name="Bedroom", floor_id="up", icon=None),
            ModelArea(id="shed", name="Shed", floor_id=None, icon=None),
            ModelArea(id="loft", name="Loft", floor_id="gone", icon=None),
        )
    }
    return cast("Model", SimpleNamespace(floors=floors, areas=areas))


def _room(
    area: str | None, value: float | None, *, at_least: bool = False
) -> dict[str, Any]:
    """Return a room of a power or energy answer, by area ID."""
    return {"area": area, "value": value, "at_least": at_least, "parts_over": False}


def test_the_floors_add_up_to_the_rooms() -> None:
    """Test every room counts on one row, the ones on no floor in the last."""
    rooms = [
        _room(None, 10.0),
        _room("bedroom", 300.0),
        _room("hall", 50.0),
        _room("kitchen", 400.0),
        _room("shed", 40.0),
        _room("loft", 5.0),
    ]

    floors = energy_floors(_model(), rooms, WATTS_FLOORS, HOME)

    assert floors == [
        {
            "id": "ground",
            "name": "Ground floor",
            "watts": 450.0,
            "at_least": False,
            "share": 0.45,
            "rooms": ["Kitchen", "Hall"],
        },
        {
            "id": "up",
            "name": "Upstairs",
            "watts": 300.0,
            "at_least": False,
            "share": 0.3,
            "rooms": ["Bedroom"],
        },
        # On no floor, on a floor that is gone, and in no room yet.
        {
            "id": None,
            "name": None,
            "watts": 55.0,
            "at_least": False,
            "share": 0.055,
            "rooms": ["Shed", None, "Loft"],
        },
    ]
    assert sum(floor["watts"] for floor in floors) == sum(
        room["value"] for room in rooms
    )


def test_a_floor_without_a_room_counted_is_no_row() -> None:
    """Test the attic, where nothing is counted: no row, not 0."""
    floors = energy_floors(_model(), [_room("kitchen", 400.0)], WATTS_FLOORS, HOME)

    assert [floor["id"] for floor in floors] == ["ground"]


def test_a_room_at_least_makes_its_floor_at_least() -> None:
    """Test a room that is a lower bound, or not known: so is its floor."""
    floors = energy_floors(
        _model(),
        [
            _room("kitchen", 400.0, at_least=True),
            _room("hall", 50.0),
            _room("bedroom", 300.0),
            _room("shed", None, at_least=True),
            _room(None, 10.0),
        ],
        WATTS_FLOORS,
        HOME,
    )

    by_id = {floor["id"]: floor for floor in floors}
    assert by_id["ground"]["at_least"]
    assert not by_id["up"]["at_least"]
    # The shed has no number: what is on no floor is at least the rest.
    assert by_id[None]["watts"] == pytest.approx(10.0)
    assert by_id[None]["at_least"]


def test_a_floor_with_no_number_is_not_known() -> None:
    """Test a floor whose rooms have no number: null, not 0, and last."""
    floors = energy_floors(
        _model(),
        [_room("bedroom", None, at_least=True), _room("kitchen", 4.0)],
        WATTS_FLOORS,
        HOME,
    )

    assert [floor["id"] for floor in floors] == ["ground", "up"]
    assert floors[1]["watts"] is None
    assert floors[1]["at_least"]
    assert floors[1]["share"] is None


@pytest.mark.parametrize("home", [None, 0.0])
def test_no_share_without_a_home(home: float | None) -> None:
    """Test the share of a home that is not known, or uses nothing."""
    floors = energy_floors(_model(), [_room("kitchen", 4.0)], WATTS_FLOORS, home)

    assert floors[0]["share"] is None


def test_a_share_is_never_above_the_whole() -> None:
    """Test a floor measured above the home, a moment apart: all of it."""
    floors = energy_floors(_model(), [_room("kitchen", 1200.0)], WATTS_FLOORS, HOME)

    assert floors[0]["share"] == 1.0


def test_energy_today_rounds_like_its_rooms() -> None:
    """Test kWh today: three digits, the way the rooms are."""
    floors = energy_floors(
        _model(),
        [_room("kitchen", 0.1), _room("hall", 0.2)],
        KWH_FLOORS,
        HOME,
    )

    assert floors[0]["kwh"] == KITCHEN_AND_HALL_KWH


def test_always_on_floors() -> None:
    """Test always on: a part missing, never at least."""
    rooms = [
        {"area": "kitchen", "watts": 20.0, "part_missing": False},
        {"area": "hall", "watts": None, "part_missing": False},
        {"area": "bedroom", "watts": 5.0, "part_missing": True},
    ]

    floors = energy_floors(_model(), rooms, ALWAYS_ON_FLOORS, 100.0)

    assert [
        (floor["name"], floor["watts"], floor["part_missing"]) for floor in floors
    ] == [("Ground floor", 20.0, True), ("Upstairs", 5.0, True)]
    assert "at_least" not in floors[0]


def test_a_room_removed_while_the_answer_was_asked() -> None:
    """Test a room gone since the answer counts on no floor, without a name.

    Today waits for the recorder, and the model is read after: a room can be
    removed in between. The rooms of the tool then say no name for it too.
    """
    rooms = [_room("kitchen", 400.0), _room("removed", 7.0)]

    floors = energy_floors(_model(), rooms, WATTS_FLOORS, HOME)

    assert floors[-1] == {
        "id": None,
        "name": None,
        "watts": 7.0,
        "at_least": False,
        "share": 0.007,
        "rooms": [None],
    }


def test_always_on_with_nothing_but_a_part_missing() -> None:
    """Test 0 W with a part missing is no number, the way the panel reads it.

    What can tell is off, the rest cannot tell yet: the room cannot tell
    either. A floor of only such rooms has no number and no share, never 0.
    """
    rooms = [
        {"area": "bedroom", "watts": 0.0, "part_missing": True},
        {"area": "kitchen", "watts": 0.0, "part_missing": True},
        {"area": "hall", "watts": HALL_ALWAYS_ON, "part_missing": False},
    ]

    floors = energy_floors(_model(), rooms, ALWAYS_ON_FLOORS, 100.0)

    by_name = {floor["name"]: floor for floor in floors}
    assert by_name["Upstairs"]["watts"] is None
    assert by_name["Upstairs"]["share"] is None
    assert by_name["Upstairs"]["part_missing"] is True
    assert by_name["Ground floor"]["watts"] == HALL_ALWAYS_ON
    assert by_name["Ground floor"]["part_missing"] is True


def test_what_was_not_read_is_said_as_me() -> None:
    """Test what was not read is said the way Spook speaks: as "I", never "X-ray"."""
    not_read = {
        "unsure": [
            {
                "name": "Every light",
                "kind": "automation",
                "unsure": [UNSURE_GOES_THROUGH_MANY],
            }
        ],
        "dashboards_not_loaded": [],
        "dashboards_drawn_by_home_assistant": [],
        "disabled": {},
    }

    said = not_read_says(not_read)

    assert said[1] == (
        "Places I could not read all of, so they may use it too: Every light "
        "(automation: goes through many entities at once)."
    )
    assert not any("X-ray" in sentence for sentence in said)


async def test_a_device_not_in_the_model_yet_is_said_as_me(
    hass: HomeAssistant,
) -> None:
    """Test a device the registry has and the model not yet is said as "I"."""
    entry = MockConfigEntry(domain="test")
    entry.add_to_hass(hass)
    dr.async_get(hass).async_get_or_create(
        config_entry_id=entry.entry_id, identifiers={("test", "new")}, name="New lamp"
    )
    model = cast("Model", SimpleNamespace(devices={}))

    assert async_find_device(hass, model, "New lamp") == (
        "I do not know the device 'New lamp' yet. Ask again."
    )
