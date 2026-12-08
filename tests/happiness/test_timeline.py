"""Tests for what moved Spook's happiness, and why.

A move is the number, the model version, or a scored check going somewhere
else. A restart is none. What is kept is bounded, by count and by age.
"""

from __future__ import annotations

from datetime import timedelta
from fractions import Fraction
import json
from pathlib import Path
import re
from typing import TYPE_CHECKING, Any

import pytest

from homeassistant.const import EVENT_HOMEASSISTANT_FINAL_WRITE
from homeassistant.helpers.dispatcher import async_dispatcher_connect

from custom_components.spook.happiness.catalogue import (
    CAP_NOT_OKAY,
    CHECKS,
    HOME_ASSISTANT_AGE,
    MODEL_VERSION,
)
from custom_components.spook.happiness.gathering import (
    QUIET_FOR,
    SIGNAL_HAPPINESS_CHANGED,
    async_get_happiness,
    async_setup_happiness,
)
from custom_components.spook.happiness.model import measure_happiness
from custom_components.spook.happiness.readings import (
    CheckState,
    Reading,
    age_reading,
)
from custom_components.spook.happiness.timeline import (
    _read_standing,
    DATA_HAPPINESS_TIMELINE,
    KEPT_FOR,
    KEPT_MOVES,
    STORAGE_KEY,
    Standing,
    async_load_timeline,
    async_remove_timeline,
    what_moved,
)

from .happiness_helpers import pass_time, set_up_rules, stand_in_rule

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory

    from homeassistant.core import HomeAssistant

    from custom_components.spook.happiness.model import Happiness

# The number of a home where every check passes.
HAPPIEST = 100

AT = "2026-12-01T12:00:00+00:00"

PASSED = Reading(CheckState.PASSED)
FAILED = Reading(CheckState.FAILED)
OFF = Reading(CheckState.OFF)
IGNORED = Reading(CheckState.IGNORED)
COULD_NOT_LOOK = Reading(CheckState.COULD_NOT_LOOK)

DISK = "low_disk_space"
BACKUP = "automatic_backup_on"


def _happiness(**readings: Reading) -> Happiness:
    """Return the happiness of a home where every check passes but these."""
    home = {check.key: PASSED for check in CHECKS}
    home[HOME_ASSISTANT_AGE] = age_reading(0)

    return measure_happiness(home | readings)


async def _write_down(hass: HomeAssistant) -> None:
    """Have every store write what it is waiting to write, as on a stop."""
    hass.bus.async_fire(EVENT_HOMEASSISTANT_FINAL_WRITE)
    await hass.async_block_till_done()


async def _restart(hass: HomeAssistant) -> Any:
    """Write down, forget what is in memory, and load from disk again."""
    await _write_down(hass)
    del hass.data[DATA_HAPPINESS_TIMELINE]
    return await async_load_timeline(hass)


def test_the_first_move_starts_the_timeline() -> None:
    """Test without a standing to hold it against, it starts keeping track."""
    move = what_moved(None, _happiness(), AT)

    assert move == {
        "at": AT,
        "started": True,
        "number": HAPPIEST,
        "previous": None,
        "model_version": MODEL_VERSION,
        "previous_model_version": None,
        "checks": [],
    }


def test_the_same_home_is_no_move() -> None:
    """Test a happiness that stands where the last one did moves nothing."""
    assert what_moved(Standing.of(_happiness()), _happiness(), AT) is None


def test_a_check_that_fails_is_a_move() -> None:
    """Test the number before and after, and the check that did it."""
    before = Standing.of(_happiness())

    move = what_moved(before, _happiness(low_disk_space=FAILED), AT)

    assert move is not None
    assert move["started"] is False
    assert move["previous"] == HAPPIEST
    assert move["number"] == CAP_NOT_OKAY
    assert move["checks"] == [{"check": DISK, "from": "passed", "to": "failed"}]


def test_every_kind_of_move_says_where_it_went() -> None:
    """Test switched off, ignored and could not look are moves of their own.

    Each is a reason the number can go up without anything getting fixed,
    and the timeline is where that gets said.
    """
    before = Standing.of(_happiness(low_disk_space=FAILED, automatic_backup_on=FAILED))

    move = what_moved(
        before,
        _happiness(
            low_disk_space=OFF,
            automatic_backup_on=IGNORED,
            restart_waiting=COULD_NOT_LOOK,
        ),
        AT,
    )

    assert move is not None
    assert {
        (check["check"], check["from"], check["to"]) for check in move["checks"]
    } == {
        (DISK, "failed", "off"),
        (BACKUP, "failed", "ignored"),
        ("restart_waiting", "passed", "could_not_look"),
    }


def test_the_checks_come_in_catalogue_order() -> None:
    """Test a frontend can show them as they come."""
    before = Standing.of(_happiness())

    move = what_moved(
        before, _happiness(low_disk_space=FAILED, automatic_backup_on=FAILED), AT
    )

    assert move is not None
    order = [check.key for check in CHECKS]
    keys = [check["check"] for check in move["checks"]]
    assert keys == sorted(keys, key=order.index)


def test_failing_by_more_is_a_move() -> None:
    """Test Home Assistant falling another month behind is a move, and worse."""
    before = Standing.of(_happiness(**{HOME_ASSISTANT_AGE: age_reading(3)}))

    worse = what_moved(before, _happiness(**{HOME_ASSISTANT_AGE: age_reading(4)}), AT)
    assert worse is not None
    assert worse["checks"] == [
        {"check": HOME_ASSISTANT_AGE, "from": "failed", "to": "failed", "worse": True}
    ]

    better = what_moved(
        Standing.of(_happiness(**{HOME_ASSISTANT_AGE: age_reading(4)})),
        _happiness(**{HOME_ASSISTANT_AGE: age_reading(3)}),
        AT,
    )
    assert better is not None
    assert better["checks"][0]["worse"] is False


def test_a_new_model_version_is_a_move() -> None:
    """Test a model version that changed says so, with what it added and removed.

    Held against a standing from an older model, with a check this model
    no longer has and without one it added.
    """
    now = Standing.of(_happiness())
    states = dict(now.states)
    del states[DISK]
    states["a_check_that_is_gone"] = CheckState.FAILED
    before = Standing(
        model_version=MODEL_VERSION - 1,
        number=now.number,
        states=states,
        credits={},
    )

    move = what_moved(before, _happiness(), AT)

    assert move is not None
    assert move["previous_model_version"] == MODEL_VERSION - 1
    assert move["model_version"] == MODEL_VERSION
    assert move["checks"] == [
        {"check": DISK, "from": None, "to": "passed"},
        {"check": "a_check_that_is_gone", "from": "failed", "to": None},
    ]


def test_a_noticed_check_moves_nothing() -> None:
    """Test a check that never counts is no reason for a move."""
    noticed = next(check.key for check in CHECKS if check.noticed)

    assert (
        what_moved(Standing.of(_happiness()), _happiness(**{noticed: FAILED}), AT)
        is None
    )


async def test_moves_are_kept_over_a_restart(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """Test the moves are on disk, and the same happiness after it is no move."""
    timeline = await async_load_timeline(hass)
    timeline.async_note(_happiness())
    timeline.async_note(_happiness(low_disk_space=FAILED))
    before = timeline.async_moves()
    assert [move["number"] for move in before] == [HAPPIEST, CAP_NOT_OKAY]

    restarted = await _restart(hass)
    assert STORAGE_KEY in hass_storage
    assert restarted.async_moves() == before

    # The first happiness after the start is where it was before.
    restarted.async_note(_happiness(low_disk_space=FAILED))
    assert restarted.async_moves() == before

    # What changed while Home Assistant was down is a move all the same.
    restarted.async_note(_happiness())
    *kept, moved = restarted.async_moves()
    assert kept == before
    assert moved["checks"] == [{"check": DISK, "from": "failed", "to": "passed"}]


async def test_at_most_this_many_moves_are_kept(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test the oldest go first once there are too many."""
    timeline = await async_load_timeline(hass)
    for number in range(KEPT_MOVES + 2):
        freezer.tick(timedelta(minutes=1))
        timeline.async_note(_happiness(low_disk_space=FAILED if number % 2 else PASSED))

    moves = timeline.async_moves()
    assert len(moves) == KEPT_MOVES
    assert all(move["started"] is False for move in moves)


async def test_moves_older_than_kept_are_dropped(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a move older than it is kept for goes, also without a new one."""
    timeline = await async_load_timeline(hass)
    timeline.async_note(_happiness())
    freezer.tick(timedelta(days=30))
    timeline.async_note(_happiness(low_disk_space=FAILED))

    freezer.tick(KEPT_FOR - timedelta(days=29))

    moves = timeline.async_moves()
    assert len(moves) == 1
    assert moves[0]["number"] == CAP_NOT_OKAY


async def test_moves_older_than_kept_go_at_the_start(
    hass: HomeAssistant, hass_storage: dict[str, Any], freezer: FrozenDateTimeFactory
) -> None:
    """Test a quiet home drops what is past its year when it loads, disk too.

    Nothing moves and nobody asks, so only the start can do it.
    """
    timeline = await async_load_timeline(hass)
    timeline.async_note(_happiness())
    freezer.tick(timedelta(days=30))
    timeline.async_note(_happiness(low_disk_space=FAILED))
    await _write_down(hass)

    freezer.tick(KEPT_FOR - timedelta(days=29))
    await _restart(hass)
    await _write_down(hass)

    stored = hass_storage[STORAGE_KEY]["data"]["moves"]
    assert [move["number"] for move in stored] == [CAP_NOT_OKAY]


async def test_a_file_that_makes_no_sense_starts_over(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """Test a file edited by hand or from an old backup still sets up.

    A move that does not look like one is left out. Without a standing to
    hold the next happiness against, the moves before it say nothing, and
    the timeline starts over.
    """
    hass_storage[STORAGE_KEY] = {"version": 1, "key": STORAGE_KEY, "data": ["no"]}
    timeline = await async_load_timeline(hass)
    assert timeline.async_moves() == []

    del hass.data[DATA_HAPPINESS_TIMELINE]
    good = what_moved(None, _happiness(), AT)
    hass_storage[STORAGE_KEY] = {
        "version": 1,
        "key": STORAGE_KEY,
        "data": {
            "standing": Standing.of(_happiness()).as_dict(),
            "moves": [
                good,
                {"at": "not a time", "checks": []},
                {**good, "at": "2026-02-30T12:00:00+00:00"},
                {**good, "number": "a hundred"},
                {**good, "number": 150},
                {**good, "number": True},
                {**good, "model_version": True},
                {**good, "checks": [{"check": DISK, "from": [], "to": "failed"}]},
                {**good, "checks": [{"check": DISK, "from": "dozing", "to": None}]},
                {**good, "checks": [{"check": DISK, "to": "failed"}]},
                {
                    **good,
                    "checks": [
                        {"check": DISK, "from": "failed", "to": "failed", "worse": 1}
                    ],
                },
                {key: value for key, value in good.items() if key != "previous"},
                {**good, "checks": [{"no": "check"}]},
            ],
        },
    }
    timeline = await async_load_timeline(hass)
    assert timeline.async_moves() == [good]

    # A state that cannot even be looked up leaves that one check out.
    del hass.data[DATA_HAPPINESS_TIMELINE]
    hass_storage[STORAGE_KEY]["data"]["standing"]["states"][DISK] = []
    timeline = await async_load_timeline(hass)
    assert timeline.async_moves() == [good]

    # A standing with a number no score can be is no standing either: the
    # next happiness would make a move from it that no restart keeps.
    del hass.data[DATA_HAPPINESS_TIMELINE]
    hass_storage[STORAGE_KEY]["data"]["standing"]["number"] = 150
    timeline = await async_load_timeline(hass)
    assert timeline.async_moves() == []

    del hass.data[DATA_HAPPINESS_TIMELINE]
    hass_storage[STORAGE_KEY]["data"]["standing"] = {"model_version": "one"}
    timeline = await async_load_timeline(hass)
    assert timeline.async_moves() == []
    timeline.async_note(_happiness())
    assert timeline.async_moves()[0]["started"] is True


async def test_the_timeline_is_removed_for_good(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """Test removing Spook takes the file, also with a write still waiting."""
    timeline = await async_load_timeline(hass)
    timeline.async_note(_happiness())

    await async_remove_timeline(hass)
    await _write_down(hass)

    assert STORAGE_KEY not in hass_storage
    assert DATA_HAPPINESS_TIMELINE not in hass.data


async def test_the_gathering_notes_a_move_before_it_tells(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test whoever hears of a new happiness finds the move already there.

    The panel asks what moved when it hears of a new happiness.
    """
    seen: list[int] = []

    def _count_moves(_: Happiness) -> None:
        seen.append(len(hass.data[DATA_HAPPINESS_TIMELINE].async_moves()))

    async_dispatcher_connect(hass, SIGNAL_HAPPINESS_CHANGED, _count_moves)

    manager = await set_up_rules(
        hass, freezer, stand_in_rule("unknown_icons", "homeassistant")
    )
    stop = await async_setup_happiness(hass, manager)
    await pass_time(hass, freezer, QUIET_FOR + timedelta(seconds=10))

    assert async_get_happiness(hass) is not None
    assert seen == [1]

    stop()
    await manager.async_on_unload()


@pytest.mark.parametrize("credit", ["1", "0", "3/2", "-1/2", 0.5, "half"])
def test_a_credit_no_failing_check_keeps_is_left_out(credit: object) -> None:
    """Test a stored credit outside what a failing check keeps reads as none.

    Kept, it would make the next look say "worse" or "better" for nothing.
    """
    stored = Standing.of(_happiness()).as_dict()
    stored["credits"] = {HOME_ASSISTANT_AGE: credit}

    standing = _read_standing(stored)

    assert standing is not None
    assert standing.credits == {}


def test_a_credit_survives_the_disk() -> None:
    """Test the credit of a failing check reads back as the same fraction."""
    standing = Standing.of(_happiness(**{HOME_ASSISTANT_AGE: age_reading(3)}))

    stored = standing.as_dict()

    assert isinstance(stored["credits"][HOME_ASSISTANT_AGE], str)
    assert (
        Fraction(stored["credits"][HOME_ASSISTANT_AGE])
        == (standing.credits[HOME_ASSISTANT_AGE])
    )


def test_every_model_version_has_its_line() -> None:
    """Test each version up to this one has its line, in the panel and the docs.

    The timeline shows a new model version with its line. One without would
    show a move with no word on what changed.
    """
    root = Path(__file__).parents[2]
    strings = json.loads(
        (root / "custom_components/spook/translations/en.json").read_text(
            encoding="utf-8"
        )
    )["config_panel"]["happiness"]["timeline"]["model_versions"]
    documentation = (
        root / "documentation/content/02.features/03.happiness.md"
    ).read_text(encoding="utf-8")
    table = re.split(r"(?m)^#{2,3} Model versions$", documentation, maxsplit=1)[1]
    table = table.split("\n## ", 1)[0]
    rows = re.findall(r"^\|\s*(\d+)\s*\|\s*(.+?)\s*\|$", table, re.MULTILINE)

    versions = [str(version) for version in range(1, MODEL_VERSION + 1)]
    assert sorted(strings, key=int) == versions
    assert [version for version, _ in rows] == versions
    assert dict(rows) == strings
