"""Spook - Your homie. What a check found when it looked at the home."""

from __future__ import annotations

from dataclasses import dataclass, field, replace
from enum import StrEnum
from fractions import Fraction
import math
from typing import TYPE_CHECKING, Final

if TYPE_CHECKING:
    from datetime import datetime, timedelta


class CheckState(StrEnum):
    """Where a check stands. Only passed and failed count in a sum."""

    PASSED = "passed"
    FAILED = "failed"
    OFF = "off"
    IGNORED = "ignored"
    COULD_NOT_LOOK = "could_not_look"
    NOTHING_TO_LOOK_AT = "nothing_to_look_at"


COUNTING_STATES: Final = frozenset({CheckState.PASSED, CheckState.FAILED})


class FoundKind(StrEnum):
    """What kind of thing a check found, named as Spook's list of exclusions does."""

    DEVICE = "device"
    CONFIG_ENTRY = "config_entry"


@dataclass(frozen=True, slots=True)
class Found:
    """One thing a check found, by its ID, so a person can be told which."""

    kind: FoundKind
    thing_id: str

    # Whether it is behind the state of the check, or still in its lasts.
    counts: bool = True

    # When Spook first saw it, which can be later than when it happened.
    # None for a check that does not keep it.
    first_seen: datetime | None = None


@dataclass(frozen=True, slots=True)
class Reading:
    """What one check found.

    A failed check can keep part of its weight when it is a matter of degree,
    so the credit runs from 0 up to, never including, 1. Passing is the only
    way to a full 1.
    """

    state: CheckState
    credit: Fraction = field(default_factory=Fraction)
    findings_ignored: int = 0

    # Only Home Assistant's age has one: the cap it holds the number at
    # depends on how far behind it is, not on the credit left.
    months_behind: int | None = None

    # When each finding that is still in its lasts starts to count, earliest
    # first. Shown right away, so a battery at 3 percent is not a secret for
    # a day. None for one that never counts on its own, like the one low
    # battery of a home with three. It never moves the number: the state and
    # credit already leave these findings out. So two readings that count
    # the same are the same.
    waiting: tuple[datetime | None, ...] = field(default=(), compare=False)

    # The things it found, for the checks that can name them. The ones that
    # wait are in here too. Like those, it never moves the number.
    found: tuple[Found, ...] = field(default=(), compare=False)

    def __post_init__(self) -> None:
        """Refuse a reading the model cannot make sense of."""
        # A float would carry its rounding into every sum it is part of.
        if not isinstance(self.credit, Fraction | int):
            msg = f"A credit is a fraction, not {type(self.credit).__name__}"
            raise TypeError(msg)

        if not 0 <= self.credit < 1:
            msg = f"A credit runs from 0 up to 1, not {self.credit}"
            raise ValueError(msg)

        if self.credit and self.state is not CheckState.FAILED:
            msg = f"Only a failed check earns part of its weight, not {self.state}"
            raise ValueError(msg)

        if self.findings_ignored < 0:
            msg = f"Ignored findings cannot be {self.findings_ignored}"
            raise ValueError(msg)

        if self.months_behind is not None and self.months_behind < 0:
            msg = f"Home Assistant cannot be {self.months_behind} months behind"
            raise ValueError(msg)


# The curve for Home Assistant's age runs through two named points, the way
# Lighthouse scores a page. "Fine" is measured: three in four installs are at
# most 2 months behind (745,000 installs, 28 November 2026, stable since 2022).
# "Half" is Spook's own judgement: two thirds of the way to the 6 months the
# documentation calls the minimum.
AGE_FINE_MONTHS: Final = 2
AGE_FINE_CREDIT: Final = Fraction(90, 100)
AGE_HALF_MONTHS: Final = 4

# One release behind is every install on release day, so that costs nothing.
AGE_NORMAL_MONTHS: Final = 1

# The inverse error function of 2 * AGE_FINE_CREDIT - 1, which is what puts
# the fine point at exactly its credit. The standard library has no inverse.
_ERF_INVERSE_AT_FINE: Final = 0.9061938024368232

# A share of fewer things than this is a pass or a fail on "more than one",
# so one of three door sensors is not a third of a home.
SHARE_SMALLEST_DENOMINATOR: Final = 5


def age_credit(months_behind: int) -> Fraction:
    """Return the credit Home Assistant's age keeps, a whole percent."""
    if months_behind <= AGE_NORMAL_MONTHS:
        return Fraction(1)

    # Log-normal: every month behind costs something, and the curve never
    # needs a cut-off.
    position = (
        math.log(months_behind / AGE_HALF_MONTHS)
        * _ERF_INVERSE_AT_FINE
        / math.log(AGE_HALF_MONTHS / AGE_FINE_MONTHS)
    )

    # The one float in the model, gone again at once, so the published table
    # is exactly what the code gives.
    return Fraction(round(100 * (1 - math.erf(position)) / 2), 100)


def age_reading(months_behind: int) -> Reading:
    """Return the reading of Home Assistant's age, from the months behind."""
    credit = age_credit(months_behind)
    if credit == 1:
        return Reading(CheckState.PASSED, months_behind=months_behind)

    return Reading(CheckState.FAILED, credit=credit, months_behind=months_behind)


def share_reading(healthy: int, total: int) -> Reading:
    """Return the reading of a check that is a share of healthy things."""
    if not 0 <= healthy <= total:
        msg = f"{healthy} healthy of {total} is not a share"
        raise ValueError(msg)

    if total == 0:
        return Reading(CheckState.NOTHING_TO_LOOK_AT)

    unhealthy = total - healthy
    if total < SHARE_SMALLEST_DENOMINATOR:
        if unhealthy > 1:
            return Reading(CheckState.FAILED)
        return Reading(CheckState.PASSED)

    if unhealthy == 0:
        return Reading(CheckState.PASSED)

    return Reading(CheckState.FAILED, credit=Fraction(healthy, total))


def share_waiting(
    total: int, found: list[datetime], now: datetime
) -> tuple[datetime | None, ...]:
    """Return when each finding of a share that does not count yet will.

    `found` says when each unhealthy thing counts, or counted. Of fewer
    than five, the check fails once two have lasted, and then all of them
    count at once: until the second one's hours are up, each waits for it.
    The one unhealthy thing of fewer than five never counts, so it never
    gets a time, and it stays shown once its hours are up.
    """
    if total < SHARE_SMALLEST_DENOMINATOR:
        if len(found) == 1:
            return (None,)
        if len(found) > 1 and (fails_at := sorted(found)[1]) > now:
            return (fails_at,) * len(found)
        return ()

    return tuple(sorted(counts_at for counts_at in found if counts_at > now))


def found_reading(
    total: int, found: list[Found], counts_after: timedelta, now: datetime
) -> Reading:
    """Return the reading of a share, with the unhealthy things it found.

    `found` says of each thing whether it lasted. Of fewer than five, that
    is not up to each on its own: none of them counts until two have lasted,
    and then all of them do. The same rule as `share_waiting`.
    """
    lasted = sum(thing.counts for thing in found)
    if total < SHARE_SMALLEST_DENOMINATOR:
        found = [replace(thing, counts=lasted > 1) for thing in found]

    counts_at = [
        thing.first_seen + counts_after
        for thing in found
        if thing.first_seen is not None
    ]
    return replace(
        share_reading(total - lasted, total),
        waiting=share_waiting(total, counts_at, now),
        found=tuple(found),
    )
