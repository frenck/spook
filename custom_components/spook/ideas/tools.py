"""Spook - Your homie. Which ideas fit this house, and how good each one is.

The catalogue of the community's ideas, matched against the house, judged
on whether the house has one already, scored, and without the ideas the
person said they do not want. Read by the tool that lists ideas, and by the
queue of next steps. Kept here rather than in one of the tools, so none of
them imports another.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import TYPE_CHECKING

from ..base.settings import async_get_settings
from .finding import HouseLook, Narrow, async_catalogue
from .naming import async_energy_names
from .overlap import already_covered_by, async_house_things
from .scoring import fit_points, score

if TYPE_CHECKING:
    from collections.abc import Collection

    from homeassistant.core import HomeAssistant

    from .finding import Catalogue, CatalogueIdea, CatalogueMatch, Fit
    from .overlap import Covered, HouseThings
    from .scoring import Score


@dataclass(slots=True)
class IdeaCandidate:
    """An idea, how well it fits this house, and how good it is for it."""

    idea: CatalogueIdea
    match: CatalogueMatch
    score: Score
    #: What in the house may do this already, surest first.
    covered: list[Covered] = field(default_factory=list)
    #: How well it matches what was asked, from 0 to 100, or None.
    strength: int | None = None
    not_wanted: bool = False

    @property
    def fit(self) -> Fit:
        """Return how well the idea fits this house."""
        return self.match.fit


@dataclass(slots=True)
class Candidates:
    """The ideas asked for, best first, and how many were left out as not wanted."""

    ideas: list[IdeaCandidate]
    not_wanted: int = 0


def not_wanted_ids(hass: HomeAssistant, catalogue: Catalogue) -> set[str]:
    """Return the ideas the person does not want, by the ID each has now.

    One said by an ID the idea had before it was merged into another counts
    for the idea it is part of now.
    """
    return {
        idea_id
        for said in async_get_settings(hass).ideas_not_wanted
        if (idea_id := catalogue.current_id(said)) is not None
    }


def _candidate(
    idea: CatalogueIdea,
    match: CatalogueMatch,
    house: HouseThings,
    strength: int | None,
    *,
    not_wanted: bool,
) -> IdeaCandidate:
    """Return an idea with how good it is for this house."""
    covered = already_covered_by(house, match)
    return IdeaCandidate(
        idea=idea,
        match=match,
        score=score(
            popularity=idea.popularity,
            fit=match.fit,
            fit_worth=fit_points(match.fit, match),
            strength=strength,
            covered=covered[0].sure if covered else None,
        ),
        covered=covered,
        strength=strength,
        not_wanted=not_wanted,
    )


def _strengths(
    found: list[tuple[CatalogueIdea, float]], *, asked: bool
) -> list[tuple[CatalogueIdea, int | None]]:
    """Return how well each idea matches what was asked, from 0 to 100.

    The best match of the answer is 100, the others by how close they come.
    None for every idea, when nothing was asked.
    """
    if not asked:
        return [(idea, None) for idea, _ in found]

    best = max((hit for _, hit in found), default=0.0) or 1.0
    return [(idea, round(100 * hit / best)) for idea, hit in found]


async def async_idea_candidates(
    hass: HomeAssistant,
    queries: list[str],
    narrow: Narrow | None = None,
    *,
    fits: Collection[Fit] | None = None,
    with_not_wanted: bool = False,
) -> Candidates:
    """Return the ideas asked for, each with how good it is for this house.

    Only those of the fits asked for, when asked. The ideas the person does
    not want are left out and counted, unless they are asked for too.
    """
    catalogue = await async_catalogue(hass)
    narrow = narrow or Narrow()

    if queries:
        found = await hass.async_add_executor_job(catalogue.search, queries, narrow)
    else:
        found = [(idea, 0.0) for idea in catalogue.ideas.values() if narrow.takes(idea)]

    unwanted = not_wanted_ids(hass, catalogue)
    look = HouseLook(hass, also_called=await async_energy_names(hass))
    house = await async_house_things(hass)

    candidates = []
    left_out = 0
    for idea, strength in _strengths(found, asked=bool(queries)):
        match = look.match(idea)
        if fits is not None and match.fit not in fits:
            continue
        if idea.id in unwanted and not with_not_wanted:
            left_out += 1
            continue

        candidates.append(
            _candidate(idea, match, house, strength, not_wanted=idea.id in unwanted)
        )

    candidates.sort(key=_best_first)
    return Candidates(candidates, left_out)


def _best_first(candidate: IdeaCandidate) -> tuple[float, int, int, str]:
    """Return how an idea sorts among others: the best for this house first.

    By score, before it was rounded: the popularity has a decimal that
    tells the most popular ideas apart. On a tie, the idea seen in more
    places, then the one that uses more of what the house has, and only
    then the title, so the order is the same every time.
    """
    return (
        -candidate.score.exact,
        -len(candidate.idea.sources),
        -len(candidate.match.found),
        candidate.idea.title,
    )
