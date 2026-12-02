"""Tests for the arithmetic of Spook's happiness."""

# The numbers are the worked examples of the model, worked out by hand. A
# constant for each would only hide what the test promises.
# ruff: noqa: PLR2004
from __future__ import annotations

from dataclasses import astuple
from fractions import Fraction

import pytest

from custom_components.spook.happiness.catalogue import (
    CHECKS,
    HOME_ASSISTANT_AGE,
    MODEL_VERSION,
    Lens,
    Part,
)
from custom_components.spook.happiness.model import (
    Cap,
    Counts,
    Mood,
    measure_happiness,
    mood_for,
)
from custom_components.spook.happiness.readings import (
    CheckState,
    Reading,
    age_credit,
    age_reading,
    share_reading,
)

PASSED = Reading(CheckState.PASSED)
FAILED = Reading(CheckState.FAILED)
NOTHING = Reading(CheckState.NOTHING_TO_LOOK_AT)

SCORED_CHECKS = len([check for check in CHECKS if not check.noticed])


def _home(**readings: Reading) -> dict[str, Reading]:
    """Return a home where every check passes, except the ones given."""
    everything = {check.key: PASSED for check in CHECKS}
    everything[HOME_ASSISTANT_AGE] = age_reading(0)

    return everything | readings


@pytest.mark.parametrize(
    ("months_behind", "percent"),
    [
        (0, 100),
        (1, 100),
        (2, 90),
        (3, 70),
        (4, 50),
        (5, 34),
        (6, 23),
        (7, 15),
        (8, 10),
        (9, 7),
        (10, 5),
        (11, 3),
        (12, 2),
        (13, 1),
        (14, 1),
        (15, 1),
        # 0.52 percent, which rounds up to a whole one.
        (16, 1),
        (17, 0),
        (24, 0),
        (120, 0),
    ],
)
def test_age_credit(months_behind: int, percent: int) -> None:
    """Test the age curve keeps exactly the published share of its weight."""
    assert age_credit(months_behind) == Fraction(percent, 100)


@pytest.mark.parametrize(
    ("months_behind", "expected"),
    [
        (0, Reading(CheckState.PASSED, months_behind=0)),
        (1, Reading(CheckState.PASSED, months_behind=1)),
        (
            4,
            Reading(CheckState.FAILED, credit=Fraction(1, 2), months_behind=4),
        ),
        (17, Reading(CheckState.FAILED, months_behind=17)),
    ],
)
def test_age_reading(months_behind: int, expected: Reading) -> None:
    """Test a full credit passes and anything less fails, 0 percent plainly."""
    assert age_reading(months_behind) == expected


@pytest.mark.parametrize(
    ("healthy", "total", "expected"),
    [
        (0, 0, NOTHING),
        (3, 3, PASSED),
        (2, 3, PASSED),
        (1, 3, FAILED),
        (0, 1, PASSED),
        (5, 5, PASSED),
        (4, 5, Reading(CheckState.FAILED, credit=Fraction(4, 5))),
        (9, 10, Reading(CheckState.FAILED, credit=Fraction(9, 10))),
        (0, 5, FAILED),
    ],
)
def test_share_reading(healthy: int, total: int, expected: Reading) -> None:
    """Test a share is plain from 5 things on, and more than one below."""
    assert share_reading(healthy, total) == expected


@pytest.mark.parametrize(("healthy", "total"), [(4, 3), (-1, 3)])
def test_share_reading_refuses_what_is_not_a_share(healthy: int, total: int) -> None:
    """Test a share of more than all, or less than none, is refused."""
    with pytest.raises(ValueError, match="is not a share"):
        share_reading(healthy, total)


@pytest.mark.parametrize(
    ("reading", "error"),
    [
        ({"state": CheckState.FAILED, "credit": Fraction(1)}, ValueError),
        ({"state": CheckState.FAILED, "credit": Fraction(-1, 2)}, ValueError),
        ({"state": CheckState.FAILED, "credit": 0.5}, TypeError),
        ({"state": CheckState.PASSED, "credit": Fraction(1, 2)}, ValueError),
        ({"state": CheckState.FAILED, "findings_ignored": -1}, ValueError),
        ({"state": CheckState.FAILED, "months_behind": -1}, ValueError),
    ],
)
def test_reading_refuses_nonsense(
    reading: dict[str, object], error: type[Exception]
) -> None:
    """Test a reading the model cannot make sense of is refused at once."""
    with pytest.raises(error):
        Reading(**reading)  # type: ignore[arg-type]


def test_everything_passes() -> None:
    """Test a tidy home is over the moon, and nothing holds it down."""
    happiness = measure_happiness(_home())

    assert happiness.model_version == MODEL_VERSION
    assert happiness.total == 100
    assert happiness.number == 100
    assert happiness.mood is Mood.OVER_THE_MOON
    assert happiness.cap is None
    assert {
        lens: result.score for lens, result in happiness.lenses.items()
    } == dict.fromkeys(Lens, 100)
    assert happiness.lenses[Lens.CONFIGURATION].part_scores == dict.fromkeys(Part, 100)


def test_the_backup_failed() -> None:
    """Test a failed backup costs little in the sum, and is held at 74."""
    happiness = measure_happiness(_home(automatic_backup_works=FAILED))

    # 7 of 12 points.
    assert happiness.lenses[Lens.RECOVERABLE].score == 58
    assert happiness.lenses[Lens.RECOVERABLE].failing == ("automatic_backup_works",)
    assert happiness.total == 93
    assert happiness.number == 74
    assert happiness.mood is Mood.UNEASY
    assert happiness.cap == Cap(74, "automatic_backup_works")


@pytest.mark.parametrize(
    ("months_behind", "also", "total", "number"),
    [
        (2, {}, 99, 99),
        (4, {}, 96, 94),
        (6, {}, 95, 84),
        (7, {}, 94, 74),
        (25, {"unsupported_versions": FAILED}, 89, 59),
    ],
)
def test_home_assistant_age(
    months_behind: int, also: dict[str, Reading], total: int, number: int
) -> None:
    """Test the age costs a little in the sum and climbs down the cap ladder."""
    happiness = measure_happiness(
        _home(home_assistant_age=age_reading(months_behind), **also)
    )

    assert happiness.total == total
    assert happiness.number == number


def test_age_cap_names_its_check() -> None:
    """Test a cap from the ladder says it came from Home Assistant's age."""
    happiness = measure_happiness(_home(home_assistant_age=age_reading(4)))

    assert happiness.cap == Cap(94, HOME_ASSISTANT_AGE)
    assert happiness.mood is Mood.HAPPY


def test_age_needs_its_months_behind() -> None:
    """Test the age check cannot find its cap without the months behind."""
    with pytest.raises(ValueError, match="months behind"):
        measure_happiness(_home(home_assistant_age=FAILED))


def test_no_automatic_backup() -> None:
    """Test no backup at all: the checks that hang on it do not fail along.

    The lens is 0 on 3 points, so it counts for half.
    """
    happiness = measure_happiness(
        _home(
            automatic_backup_on=FAILED,
            automatic_backup_works=NOTHING,
            backup_reached_every_location=NOTHING,
            backup_leaves_machine=NOTHING,
        )
    )

    assert happiness.lenses[Lens.RECOVERABLE].score == 0
    assert happiness.total == 90
    assert happiness.number == 90
    assert happiness.mood is Mood.HAPPY
    assert happiness.cap is None


def test_a_small_lens_counts_in_proportion() -> None:
    """Test a lens with only one point of checks counts for a sixth.

    Round one's third example: with the plain mean a restart waiting would
    take seventeen points off a home that is otherwise fine.
    """
    happiness = measure_happiness(
        _home(
            restart_waiting=FAILED,
            home_assistant_age=NOTHING,
            unsupported_versions=NOTHING,
            firmware_rejected=NOTHING,
            reboot_waiting=NOTHING,
        )
    )

    assert happiness.lenses[Lens.UP_TO_DATE].score == 0
    assert happiness.total == 96
    assert happiness.number == 96


@pytest.mark.parametrize(
    "state",
    [
        CheckState.OFF,
        CheckState.IGNORED,
        CheckState.COULD_NOT_LOOK,
        CheckState.NOTHING_TO_LOOK_AT,
    ],
)
def test_a_check_that_does_not_count(state: CheckState) -> None:
    """Test a check that does not count leaves no trace, and never caps.

    The backup check is the one with the most weight and a cap, so if it
    leaks into the sum anywhere, it shows here.
    """
    absent = _home()
    del absent["automatic_backup_works"]

    with_state = measure_happiness(
        _home(automatic_backup_works=Reading(state, findings_ignored=2))
    )
    without = measure_happiness(absent)

    assert with_state.total == without.total == 100
    assert with_state.number == without.number == 100
    assert with_state.cap is None
    assert {lens: result.score for lens, result in with_state.lenses.items()} == {
        lens: result.score for lens, result in without.lenses.items()
    }


def test_the_lowest_cap_wins() -> None:
    """Test two caps at once: the lower one holds the number."""
    happiness = measure_happiness(
        _home(
            automatic_backup_works=FAILED,
            home_assistant_age=age_reading(25),
        )
    )

    assert happiness.cap == Cap(59, HOME_ASSISTANT_AGE)
    assert happiness.number == 59
    assert happiness.mood is Mood.SPOOKED


def test_equal_caps_name_the_first_in_the_catalogue() -> None:
    """Test a tie between caps names the check listed first."""
    happiness = measure_happiness(
        _home(low_disk_space=FAILED, automatic_backup_works=FAILED)
    )

    assert happiness.cap == Cap(74, "automatic_backup_works")


def test_a_graded_fail_still_caps() -> None:
    """Test a cap applies to a failed check whatever credit it kept."""
    happiness = measure_happiness(
        _home(low_disk_space=Reading(CheckState.FAILED, credit=Fraction(99, 100)))
    )

    assert happiness.cap == Cap(74, "low_disk_space")


def test_a_cap_above_the_total_does_not_bite() -> None:
    """Test a cap the total is already under is not named as holding it."""
    happiness = measure_happiness(
        _home(
            **{
                check.key: FAILED
                for check in CHECKS
                if check.lens in {Lens.RELIABLE, Lens.RECOVERABLE, Lens.SECURE}
            }
        )
    )

    assert happiness.total == 50
    assert happiness.number == 50
    assert happiness.cap is None
    assert happiness.mood is Mood.SPOOKED


def test_a_graded_check_keeps_part_of_its_weight() -> None:
    """Test a share earns what it is worth: 4 of 5 batteries fine."""
    happiness = measure_happiness(_home(low_batteries=share_reading(4, 5)))

    assert happiness.checks["low_batteries"].credit == Fraction(4, 5)
    # 17.8 of 18 points.
    assert happiness.lenses[Lens.RELIABLE].score == 98
    assert happiness.total == 99


def test_no_reading_at_all() -> None:
    """Test a home nothing could look at has no number and no mood."""
    happiness = measure_happiness({})

    assert happiness.total is None
    assert happiness.number is None
    assert happiness.mood is None
    assert happiness.cap is None
    assert {
        lens: result.score for lens, result in happiness.lenses.items()
    } == dict.fromkeys(Lens)
    assert happiness.lenses[Lens.CONFIGURATION].part_scores == dict.fromkeys(Part)
    assert happiness.counts == Counts(checks_could_not_look=SCORED_CHECKS)
    assert {result.state for result in happiness.checks.values()} == {
        CheckState.COULD_NOT_LOOK
    }


def test_an_unknown_check_is_refused() -> None:
    """Test a reading for a check the catalogue does not have is a mistake."""
    with pytest.raises(ValueError, match="no_such_check"):
        measure_happiness(_home(no_such_check=PASSED))


def test_the_counts_add_up() -> None:
    """Test every scored check is counted once, overall and per lens."""
    happiness = measure_happiness(
        {
            "automation_unknown_entity_references": Reading(
                CheckState.FAILED, findings_ignored=1
            ),
            "lovelace_unknown_icons": Reading(CheckState.IGNORED, findings_ignored=3),
            "low_batteries": share_reading(4, 5),
            "restart_waiting": Reading(CheckState.OFF),
            "database": NOTHING,
            "leaked_password": PASSED,
            "empty_areas": Reading(CheckState.FAILED, findings_ignored=5),
        }
    )
    per_lens = [astuple(lens.counts) for lens in happiness.lenses.values()]

    assert happiness.counts == Counts(
        checks_passed=1,
        checks_failed=2,
        checks_off=1,
        checks_ignored=1,
        checks_could_not_look=SCORED_CHECKS - 6,
        checks_nothing_to_look_at=1,
        findings_ignored=4,
    )
    assert happiness.counts.checks == SCORED_CHECKS
    assert tuple(map(sum, zip(*per_lens, strict=True))) == astuple(happiness.counts)
    assert happiness.lenses[Lens.CONFIGURATION].failing == (
        "automation_unknown_entity_references",
    )
    assert happiness.lenses[Lens.RELIABLE].failing == ("low_batteries",)


def test_noticed_checks_stay_apart() -> None:
    """Test a noticed check is listed, never counted, never scored."""
    happiness = measure_happiness(
        _home(empty_areas=FAILED, orphaned_statistics=FAILED, unused_blueprints=PASSED)
    )

    assert happiness.total == 100
    assert happiness.lenses[Lens.CONFIGURATION].part_scores[Part.HELPERS] == 100
    assert happiness.lenses[Lens.CONFIGURATION].failing == ()
    assert happiness.lenses[Lens.CONFIGURATION].noticed == (
        "empty_areas",
        "orphaned_statistics",
    )
    assert happiness.noticed == ("empty_areas", "orphaned_statistics")
    assert happiness.counts.checks_failed == 0
    assert happiness.counts.checks_passed == SCORED_CHECKS
    assert not happiness.checks["empty_areas"].counts


def test_configuration_averages_its_parts() -> None:
    """Test the configuration lens is the mean of its parts, not one sum.

    One broken dashboard card costs its part 3 of 31 points, and the lens a
    third of that.
    """
    happiness = measure_happiness(_home(lovelace_unknown_entity_references=FAILED))
    configuration = happiness.lenses[Lens.CONFIGURATION]

    assert configuration.part_scores == {
        Part.AUTOMATIONS: 100,
        Part.DASHBOARDS: 90,
        Part.HELPERS: 100,
    }
    assert configuration.score == 96


@pytest.mark.parametrize(
    ("number", "mood"),
    [
        (100, Mood.OVER_THE_MOON),
        (95, Mood.OVER_THE_MOON),
        (94, Mood.HAPPY),
        (85, Mood.HAPPY),
        (84, Mood.OKAY),
        (75, Mood.OKAY),
        (74, Mood.UNEASY),
        (60, Mood.UNEASY),
        (59, Mood.SPOOKED),
        (0, Mood.SPOOKED),
    ],
)
def test_mood_thresholds(number: int, mood: Mood) -> None:
    """Test where each mood starts."""
    assert mood_for(number) is mood


def test_gain_of_a_tidy_home() -> None:
    """Test nothing gains anything when everything passes."""
    happiness = measure_happiness(_home())

    assert {result.gain for result in happiness.checks.values()} == {None}


def test_gain_lifts_the_cap() -> None:
    """Test a capped check gains what its cap held back, not only its points.

    The sum is 93 and the number 74. Passing the backup gives 100.
    """
    happiness = measure_happiness(_home(automatic_backup_works=FAILED))

    assert happiness.checks["automatic_backup_works"].gain == 26


def test_gain_under_a_cap() -> None:
    """Test a check under somebody else's cap gains nothing yet.

    Passing the integration lifts the sum from 92 to 93, and the number
    stays at the 74 the backup holds it at. Passing the backup lifts it to
    97, the sum with the integration still failing.
    """
    happiness = measure_happiness(
        _home(automatic_backup_works=FAILED, integration_setup_failed=FAILED)
    )

    assert happiness.number == 74
    assert happiness.checks["integration_setup_failed"].gain == 0
    assert happiness.checks["automatic_backup_works"].gain == 97 - 74


def test_gain_of_a_graded_check() -> None:
    """Test a graded check gains the credit it lost, through the lens mean.

    Three months behind keeps 70 percent of 5 points. Up to date is 88 of
    100, the sum 98, and passing makes it 100.
    """
    happiness = measure_happiness(_home(home_assistant_age=age_reading(3)))

    assert happiness.number == 98
    assert happiness.checks[HOME_ASSISTANT_AGE].gain == 2


@pytest.mark.parametrize(
    "reading",
    [
        Reading(CheckState.OFF),
        Reading(CheckState.IGNORED, findings_ignored=1),
        Reading(CheckState.COULD_NOT_LOOK),
        NOTHING,
    ],
)
def test_no_gain_for_what_does_not_count(reading: Reading) -> None:
    """Test a check that does not count has nothing to gain."""
    happiness = measure_happiness(_home(automatic_backup_works=reading))

    assert happiness.checks["automatic_backup_works"].gain is None


def test_no_gain_for_a_noticed_check() -> None:
    """Test a noticed check that found something gains nothing: it never costs."""
    happiness = measure_happiness(_home(unused_blueprints=FAILED))

    assert happiness.checks["unused_blueprints"].gain is None
