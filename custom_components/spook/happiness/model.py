"""Spook - Your homie. The arithmetic of Spook's happiness."""

from __future__ import annotations

from dataclasses import dataclass, field, replace
from enum import StrEnum
from fractions import Fraction
import math
from types import MappingProxyType
from typing import TYPE_CHECKING, Final

from .catalogue import (
    CHECKS,
    CHECKS_BY_KEY,
    HOME_ASSISTANT_AGE,
    HOME_ASSISTANT_AGE_CAPS,
    MODEL_VERSION,
    Check,
    Lens,
    Part,
)
from .readings import COUNTING_STATES, CheckState, Reading

if TYPE_CHECKING:
    from collections.abc import Iterable, Mapping
    from datetime import datetime

    from .readings import Found

# A lens with fewer points than this counts in proportion, so one small
# check failing in a nearly empty lens cannot take a sixth of the home.
# Six is two full checks of weight 3.
FULL_EVIDENCE: Final = 6

_NOT_LOOKED: Final = Reading(CheckState.COULD_NOT_LOOK)
_PASSED: Final = Reading(CheckState.PASSED)


class Mood(StrEnum):
    """How Spook feels about the number."""

    OVER_THE_MOON = "over_the_moon"
    HAPPY = "happy"
    OKAY = "okay"
    UNEASY = "uneasy"
    SPOOKED = "spooked"


# The lowest number each mood starts at, from the top down.
_MOODS: Final = (
    (95, Mood.OVER_THE_MOON),
    (85, Mood.HAPPY),
    (75, Mood.OKAY),
    (60, Mood.UNEASY),
)


def mood_for(number: int) -> Mood:
    """Return the mood a number puts Spook in."""
    for lowest, mood in _MOODS:
        if number >= lowest:
            return mood

    return Mood.SPOOKED


@dataclass(frozen=True, slots=True)
class CheckResult:
    """Where one check of the catalogue stands."""

    check: Check
    state: CheckState
    findings_ignored: int

    # 1 for a pass, what it kept for a fail, and nothing when it does not count.
    credit: Fraction | None

    # How much the number goes up when this check alone passes, its cap
    # lifted with it. Only for a check that fails and counts. It can be 0: a
    # small check in a full lens moves the sum less than one shown point, and
    # one under another check's cap moves nothing until that one passes.
    gain: int | None = None

    # When each finding that does not count yet will, earliest first, None
    # for one that never does on its own. Shown, never summed.
    waiting: tuple[datetime | None, ...] = ()

    # The things it found, for a check that can name them. Shown, never
    # summed. One that takes the place of another is a change to show, so
    # this one does take part in comparing.
    found: tuple[Found, ...] = ()

    @property
    def key(self) -> str:
        """Return the key of the check."""
        return self.check.key

    @property
    def weight(self) -> int:
        """Return the weight of the check."""
        return self.check.weight

    @property
    def counts(self) -> bool:
        """Return if the check counts in a sum."""
        return not self.check.noticed and self.state in COUNTING_STATES


@dataclass(frozen=True, slots=True)
class Counts:
    """How many scored checks are in each state, plus the findings ignored.

    Noticed checks are never in here, so a check that carries no points can
    never pass for one that passed.
    """

    checks_passed: int = 0
    checks_failed: int = 0
    checks_off: int = 0
    checks_ignored: int = 0
    checks_could_not_look: int = 0
    checks_nothing_to_look_at: int = 0
    findings_ignored: int = 0

    @classmethod
    def of(cls, results: Iterable[CheckResult]) -> Counts:
        """Return the counts of the scored checks among some results."""
        scored = [result for result in results if not result.check.noticed]
        states = [result.state for result in scored]

        return cls(
            checks_passed=states.count(CheckState.PASSED),
            checks_failed=states.count(CheckState.FAILED),
            checks_off=states.count(CheckState.OFF),
            checks_ignored=states.count(CheckState.IGNORED),
            checks_could_not_look=states.count(CheckState.COULD_NOT_LOOK),
            checks_nothing_to_look_at=states.count(CheckState.NOTHING_TO_LOOK_AT),
            findings_ignored=sum(result.findings_ignored for result in scored),
        )

    @property
    def checks(self) -> int:
        """Return how many scored checks there are, in any state."""
        return (
            self.checks_passed
            + self.checks_failed
            + self.checks_off
            + self.checks_ignored
            + self.checks_could_not_look
            + self.checks_nothing_to_look_at
        )


@dataclass(frozen=True, slots=True)
class LensResult:
    """The score of one lens, and what it is made of.

    A score is rounded down, so 100 means every counting check passed, never
    nearly. It is None when nothing in the lens counts.
    """

    lens: Lens
    score: int | None
    counts: Counts

    # Sorted keys of the scored checks that failed, and of the noticed ones
    # that found something.
    failing: tuple[str, ...]
    noticed: tuple[str, ...]

    # Only the configuration lens has parts.
    part_scores: Mapping[Part, int | None] = field(
        default_factory=lambda: MappingProxyType({})
    )


@dataclass(frozen=True, slots=True)
class Cap:
    """A finding that holds the number below the sum."""

    value: int
    check: str


@dataclass(frozen=True, slots=True)
class Happiness:  # pylint: disable=too-many-instance-attributes
    """Everything the model works out, so nothing has to work it out again.

    The total is the sum of the lenses before any cap, rounded down. The
    number is what a cap leaves of it. Both are None, and so is the mood,
    when no lens has anything that counts.
    """

    model_version: int
    total: int | None
    number: int | None
    mood: Mood | None

    # Only when it bites: a cap at or above the total changes nothing.
    cap: Cap | None

    lenses: Mapping[Lens, LensResult]
    checks: Mapping[str, CheckResult]
    counts: Counts

    # Sorted keys of the noticed checks that found something, in any lens.
    noticed: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class _Scored:
    """The exact score of a part or a lens, and the weight behind it."""

    score: Fraction
    weight: int

    @property
    def evidence(self) -> Fraction:
        """Return how much this counts when averaged with its peers."""
        return Fraction(min(self.weight, FULL_EVIDENCE), FULL_EVIDENCE)


def _score(results: Iterable[CheckResult]) -> _Scored | None:
    """Return the weighted score of the checks that count, if any do."""
    counting = [result for result in results if result.counts]
    if not counting:
        return None

    weight = sum(result.weight for result in counting)
    earned = sum(
        result.weight * result.credit
        for result in counting
        if result.credit is not None
    )

    return _Scored(100 * Fraction(earned) / weight, weight)


def _mean(groups: Iterable[_Scored | None]) -> _Scored | None:
    """Return the mean of scores, each counting as far as its evidence goes."""
    scored = [group for group in groups if group is not None]
    if not scored:
        return None

    evidence = sum(group.evidence for group in scored)
    score = sum(group.score * group.evidence for group in scored) / evidence

    return _Scored(score, sum(group.weight for group in scored))


def _shown(scored: _Scored | None) -> int | None:
    """Return a score the way it is shown: rounded down."""
    if scored is None:
        return None

    return math.floor(scored.score)


def _check_result(check: Check, reading: Reading) -> CheckResult:
    """Return where a check stands, from its reading."""
    credit: Fraction | None = None
    if reading.state is CheckState.PASSED:
        credit = Fraction(1)
    elif reading.state is CheckState.FAILED:
        credit = Fraction(reading.credit)

    return CheckResult(
        check=check,
        state=reading.state,
        findings_ignored=reading.findings_ignored,
        credit=credit,
        waiting=reading.waiting,
        found=reading.found,
    )


def _cap(result: CheckResult, reading: Reading) -> Cap | None:
    """Return the cap a check holds the number at, if it holds one."""
    # A check that passes holds nothing down.
    if not result.counts or result.state is not CheckState.FAILED:
        return None

    if result.key == HOME_ASSISTANT_AGE:
        if reading.months_behind is None:
            msg = "Home Assistant's age needs the months behind to find its cap"
            raise ValueError(msg)

        for months, value in HOME_ASSISTANT_AGE_CAPS:
            if reading.months_behind >= months:
                return Cap(value, result.key)
        return None

    if result.check.cap is not None:
        return Cap(result.check.cap, result.key)

    return None


def _lowest_cap(
    results: Mapping[str, CheckResult], looked: Mapping[str, Reading]
) -> Cap | None:
    """Return the lowest cap any check holds the number at.

    min() keeps the first of equals, and the results are in catalogue order,
    so a tie names the check listed first.
    """
    caps = [
        cap
        for result in results.values()
        if (cap := _cap(result, looked[result.key])) is not None
    ]

    return min(caps, key=lambda cap: cap.value, default=None)


def _lens_scored(
    lens: Lens, results: list[CheckResult]
) -> tuple[_Scored | None, dict[Part, int | None]]:
    """Return the exact score of a lens, and the shown score of its parts."""
    if lens is not Lens.CONFIGURATION:
        return _score(results), {}

    parts = {
        part: _score(result for result in results if result.check.part is part)
        for part in Part
    }
    return _mean(parts.values()), {part: _shown(group) for part, group in parts.items()}


def _lens_result(
    lens: Lens, results: list[CheckResult]
) -> tuple[LensResult, _Scored | None]:
    """Return the result of a lens, and its exact score for the sum."""
    scored, part_scores = _lens_scored(lens, results)

    lens_result = LensResult(
        lens=lens,
        score=_shown(scored),
        counts=Counts.of(results),
        failing=tuple(
            sorted(
                result.key
                for result in results
                if not result.check.noticed and result.state is CheckState.FAILED
            )
        ),
        noticed=tuple(
            sorted(
                result.key
                for result in results
                if result.check.noticed and result.state is CheckState.FAILED
            )
        ),
        part_scores=MappingProxyType(part_scores),
    )

    return lens_result, scored


def _capped(total: int | None, lowest: Cap | None) -> tuple[int | None, Cap | None]:
    """Return what a cap leaves of the total, and the cap if it bites."""
    if total is not None and lowest is not None and lowest.value < total:
        return lowest.value, lowest

    return total, None


def _number_if_passed(
    key: str, results: Mapping[str, CheckResult], looked: Mapping[str, Reading]
) -> int | None:
    """Return the number the home gets when one check passes, the rest as is."""
    results = {**results, key: _check_result(results[key].check, _PASSED)}
    looked = {**looked, key: _PASSED}

    lens_scores = []
    for lens in Lens:
        scored, _ = _lens_scored(
            lens, [result for result in results.values() if result.check.lens is lens]
        )
        lens_scores.append(scored)

    total = _shown(_mean(lens_scores))
    number, _ = _capped(total, _lowest_cap(results, looked))

    return number


def _with_gains(
    results: Mapping[str, CheckResult],
    looked: Mapping[str, Reading],
    number: int | None,
) -> dict[str, CheckResult]:
    """Return the results, each failing check that counts with its gain.

    Worked out by passing that one check and measuring again, so a gain is
    exactly what the screen would show: caps, evidence and rounding in.
    """
    gained = dict(results)
    if number is None:
        return gained

    for key, result in results.items():
        if not result.counts or result.state is not CheckState.FAILED:
            continue

        if (passed := _number_if_passed(key, results, looked)) is not None:
            gained[key] = replace(result, gain=passed - number)

    return gained


def measure_happiness(readings: Mapping[str, Reading]) -> Happiness:
    """Return how happy Spook is with the home, from what each check found.

    A check without a reading could not look. A reading for a check the
    catalogue does not have is a mistake in the code that gathers them.
    """
    if unknown := sorted(readings.keys() - CHECKS_BY_KEY.keys()):
        msg = f"No such checks in the catalogue: {', '.join(unknown)}"
        raise ValueError(msg)

    looked = {check.key: readings.get(check.key, _NOT_LOOKED) for check in CHECKS}
    results = {check.key: _check_result(check, looked[check.key]) for check in CHECKS}

    lenses: dict[Lens, LensResult] = {}
    lens_scores: list[_Scored | None] = []
    for lens in Lens:
        lens_result, scored = _lens_result(
            lens, [result for result in results.values() if result.check.lens is lens]
        )
        lenses[lens] = lens_result
        lens_scores.append(scored)

    total = _shown(_mean(lens_scores))
    lowest = _lowest_cap(results, looked)

    number, biting = _capped(total, lowest)
    results = _with_gains(results, looked, number)

    return Happiness(
        model_version=MODEL_VERSION,
        total=total,
        number=number,
        mood=None if number is None else mood_for(number),
        cap=biting,
        lenses=MappingProxyType(lenses),
        checks=MappingProxyType(results),
        counts=Counts.of(results.values()),
        noticed=tuple(sorted(key for lens in lenses.values() for key in lens.noticed)),
    )
