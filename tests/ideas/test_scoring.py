"""Tests for the score of an idea: one number from 0 to 100, and what made it.

The cut for an idea the house seems to have already is a judgement, and
can be wrong: it is mild, scaled by how sure, and never sends an idea to
the bottom.
"""

# The numbers are the point of these tests.
# ruff: noqa: PLR2004

from __future__ import annotations

from types import SimpleNamespace
from typing import TYPE_CHECKING, cast

from custom_components.spook.ideas.scoring import COVERED_KEEPS, fit_points, score

if TYPE_CHECKING:
    from custom_components.spook.ideas.finding import CatalogueMatch


def _partial(needed: int, missing: int) -> CatalogueMatch:
    """Return a partial fit of so many needs, so many of them missing."""
    return cast(
        "CatalogueMatch", SimpleNamespace(needed=needed, missing=["x"] * missing)
    )


def test_without_a_question_the_fit_counts_most() -> None:
    """Test a full fit of an idea of middling popularity beats a half fit of the most popular."""
    full = score(popularity=50, fit="full", fit_worth=fit_points("full"))
    half = score(
        popularity=100, fit="partial", fit_worth=fit_points("partial", _partial(2, 1))
    )

    assert full.value == 80
    assert half.value == 70
    assert full.made_of == "fit full (100), popularity 50"


def test_with_a_question_the_match_counts_most() -> None:
    """Test the best match of a question beats a popular idea that fits but is not asked."""
    asked = score(popularity=30, fit="none", fit_worth=0, strength=100)
    popular = score(popularity=100, fit="full", fit_worth=100, strength=40)

    assert asked.value == 70
    assert popular.value == 61
    assert asked.made_of == "match 100, fit none (0), popularity 30"


def test_a_partial_fit_counts_by_how_much_is_there() -> None:
    """Test a partial fit is worth from a quarter to three quarters."""
    assert fit_points("partial", _partial(4, 4)) == 25
    assert fit_points("partial", _partial(2, 1)) == 50
    assert fit_points("partial", _partial(4, 1)) == 62
    assert fit_points("full") == 100
    assert fit_points("check") == 80
    assert fit_points("nothing_needed") == 70
    assert fit_points("none") == 0


def test_seeming_there_already_is_a_mild_cut_by_how_sure() -> None:
    """Test the cut is clear for a strong judgement, and barely there for a weak one."""
    fresh = score(popularity=80, fit="full", fit_worth=100)
    assert fresh.value == 92

    cuts = {
        sure: score(popularity=80, fit="full", fit_worth=100, covered=sure)
        for sure in COVERED_KEEPS
    }
    assert {sure: cut.value for sure, cut in cuts.items()} == {
        "high": 75,
        "medium": 81,
        "low": 88,
    }
    assert cuts["high"].made_of == (
        "fit full (100), popularity 80, seems there already (high): -18%"
    )
    assert cuts["low"].made_of.endswith("seems there already (low): -4%")


def test_a_covered_idea_drops_below_a_fresh_one_not_to_the_bottom() -> None:
    """Test a covered idea falls below fresh ideas as good, but stays above weak ones.

    Two full fits about as popular: the one the house seems to have comes
    after the fresh one. It still comes before a fresh idea that fits only
    in part.
    """
    covered = score(popularity=90, fit="full", fit_worth=100, covered="high")
    fresh = score(popularity=85, fit="full", fit_worth=100)
    weak = score(
        popularity=90, fit="partial", fit_worth=fit_points("partial", _partial(2, 1))
    )

    assert weak.value < covered.value < fresh.value


def test_the_most_popular_ideas_do_not_tie() -> None:
    """Test a decimal of popularity tells ideas of the same score apart.

    Rounded, both are 100. The exact score keeps the more popular first,
    and says so in what made it.
    """
    more = score(popularity=99.4, fit="full", fit_worth=100)
    less = score(popularity=99.1, fit="full", fit_worth=100)

    assert more.value == less.value == 100
    assert more.exact > less.exact
    assert more.made_of == "fit full (100), popularity 99.4"
