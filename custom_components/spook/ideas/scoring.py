"""Spook - Your homie. How good an idea is for this house, from 0 to 100.

One number to sort by, and a few words on what made it, so an AI agent can
say "popular, fits your house, but you seem to have it already".

What goes in:

- How popular it is in the community, from 0 to 100, to one decimal: how
  it ranks among every idea of the catalogue, worked out when the
  catalogue is built.
- How well it fits this house: everything it needs is here, something is
  to check with the person, or a part is missing, by how much.
- How well it matches what was asked, when something was asked: the best
  match of the answer is 100, the others by how close they come.

Asked for something, the match counts most: a popular idea that is not what
was asked is no answer. Without a question, the fit counts most.

An idea the house seems to have already loses a little: that is a
judgement, and it can be wrong. A strong one takes a clear but modest cut,
a weak one barely moves it. It drops below fresh ideas that are as good,
never to the bottom.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Final

if TYPE_CHECKING:
    from .finding import CatalogueMatch, Fit
    from .overlap import Sure

# How much each part counts, asked for something or not.
_WITH_A_QUESTION: Final = {"match": 0.65, "fit": 0.2, "popularity": 0.15}
_WITHOUT: Final = {"fit": 0.6, "popularity": 0.4}

# What a fit is worth. A partial fit by how much of it the house has: from
# a quarter for one need of many, to three quarters for all but one of many.
_FIT_POINTS: Final[dict[Fit, int]] = {
    "full": 100,
    "check": 80,
    "nothing_needed": 70,
    "none": 0,
}
_PARTIAL_LEAST: Final = 25
_PARTIAL_MOST: Final = 75

# What is left of the score of an idea the house seems to have already, by
# how sure that is. Tuned on the houses of the tests: a strong one falls
# below the fresh ideas that fit as well, a weak one barely moves.
COVERED_KEEPS: Final[dict[Sure, float]] = {"high": 0.82, "medium": 0.88, "low": 0.96}


@dataclass(frozen=True, slots=True)
class Score:
    """How good an idea is for this house, and what made it."""

    value: int
    made_of: str
    #: The value before it was rounded, to sort ideas of the same value by.
    exact: float = 0.0


def fit_points(fit: Fit, match: CatalogueMatch | None = None) -> int:
    """Return what a fit is worth, from 0 to 100."""
    if fit != "partial" or match is None:
        return _FIT_POINTS.get(fit, _PARTIAL_LEAST)

    needed = max(match.needed, 1)
    has = (needed - len(match.missing)) / needed
    return round(_PARTIAL_LEAST + (_PARTIAL_MOST - _PARTIAL_LEAST) * has)


def score(
    *,
    popularity: float,
    fit: Fit,
    fit_worth: int,
    strength: int | None = None,
    covered: Sure | None = None,
) -> Score:
    """Return the score of an idea, and in a few words what made it.

    `strength` is how well it matches what was asked, from 0 to 100, or
    None when nothing was asked. `covered` is how sure it is the house has
    it already, or None when nothing says so.
    """
    if strength is None:
        value = _WITHOUT["fit"] * fit_worth + _WITHOUT["popularity"] * popularity
        made_of = [f"fit {fit} ({fit_worth})", f"popularity {popularity:g}"]
    else:
        value = (
            _WITH_A_QUESTION["match"] * strength
            + _WITH_A_QUESTION["fit"] * fit_worth
            + _WITH_A_QUESTION["popularity"] * popularity
        )
        made_of = [
            f"match {strength}",
            f"fit {fit} ({fit_worth})",
            f"popularity {popularity:g}",
        ]

    if covered is not None:
        keeps = COVERED_KEEPS[covered]
        value *= keeps
        made_of.append(f"seems there already ({covered}): -{round((1 - keeps) * 100)}%")

    return Score(round(value), ", ".join(made_of), value)
