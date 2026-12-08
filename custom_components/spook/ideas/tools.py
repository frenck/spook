"""Spook - Your homie. Which ideas fit this house, and how well.

Spook's drafted ideas and the catalogue of the community's, matched against
the house. Read by the tool that lists ideas, and by the queue of next
steps. Kept here rather than in one of the tools, so none of them imports
another.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING

from .house_ideas import async_energy_names, async_ideas, match_idea
from .idea_catalogue import FITS, HouseLook, async_catalogue, ranked

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

    from .house_ideas import Match
    from .idea_catalogue import CatalogueIdea, CatalogueMatch, Fit


@dataclass(slots=True)
class IdeaCandidate:
    """An idea, how well it fits this house, and how well it was found."""

    idea: CatalogueIdea
    fit: Fit
    drafted: Match | None = None
    catalogue: CatalogueMatch | None = None
    score: float = 0.0


async def async_idea_candidates(
    hass: HomeAssistant,
    queries: list[str],
    category: str | None = None,
    *,
    drafted_only: bool = False,
) -> list[IdeaCandidate]:
    """Return the ideas asked for, each with how well it fits this house."""
    catalogue = await async_catalogue(hass)
    drafted = {idea.id: idea for idea in await async_ideas(hass)}

    if queries:
        found = await hass.async_add_executor_job(catalogue.search, queries, category)
    else:
        found = [
            (idea, 0.0)
            for idea in catalogue.ideas.values()
            if category is None or idea.category == category
        ]
    if drafted_only:
        found = [(idea, score) for idea, score in found if idea.drafted]

    also_called = await async_energy_names(hass)
    look = HouseLook(hass)
    candidates = []
    for idea, score in found:
        if idea.drafted:
            match = match_idea(hass, drafted[idea.id], also_called)
            candidates.append(
                IdeaCandidate(idea, match.fit if match else "none", drafted=match)
            )
        else:
            house = look.match(idea)
            candidates.append(IdeaCandidate(idea, house.fit, catalogue=house))
        candidates[-1].score = ranked(score, candidates[-1].fit, idea)

    if queries:
        return sorted(
            candidates,
            key=lambda candidate: (-candidate.score, candidate.idea.title),
        )

    # What Spook drafts for this house before what it can only inspire,
    # among the ideas that fit as well.
    return sorted(
        candidates,
        key=lambda candidate: (
            FITS.index(candidate.fit),
            not candidate.idea.drafted,
            -candidate.idea.popularity,
            candidate.idea.title,
        ),
    )
