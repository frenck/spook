"""Spook - Your homie."""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.helpers.llm import ToolResult

from ....house_ideas import (
    async_energy_names,
    async_ideas,
    match_idea,
    notify_fallback,
)
from ....house_matching import describe
from ....idea_catalogue import (
    CATEGORIES,
    CREDIT,
    FITS,
    HouseLook,
    async_catalogue,
    ranked,
)
from ....llm_tools import READ_ONLY, AbstractSpookTool, error
from ....word_matching import words

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant, State
    from homeassistant.helpers.llm import LLMContext

    from ....house_ideas import Match
    from ....idea_catalogue import CatalogueIdea, CatalogueMatch, Fit

_DEFAULT_LIMIT = 10
_MAX_LIMIT = 50

# Enough to say what it is about. spook__start_idea has the rest.
_EXAMPLES = 3
_AREAS = 5
_CATALOGUE_EXAMPLES = 2

# Which fits each choice of `fit` shows. `all` is every idea this house has
# something for; `any` is every idea, for inspiration.
_SHOWN: dict[str, frozenset[str]] = {
    "full": frozenset({"full"}),
    "check": frozenset({"check"}),
    "partial": frozenset({"partial"}),
    "all": frozenset({"full", "check", "partial", "nothing_needed"}),
    "any": frozenset(FITS),
}

_CHECK = (
    "Spook cannot tell if one of these is the right thing: ask the person "
    "before counting on it."
)


def _drafted_row(
    hass: HomeAssistant, match: Match, fallback: dict[str, str] | None
) -> dict[str, Any]:
    """Return one drafted idea, with what in this house it fits on."""
    idea = match.idea
    row: dict[str, Any] = {
        "id": idea.id,
        "title": idea.title,
        "kind": idea.kind,
        "fit": match.fit,
        "draft": True,
        "spook": list(idea.spook),
    }

    if match.found:
        row["found"] = {
            role: {
                "count": len(states),
                "examples": [describe(hass, state) for state in states[:_EXAMPLES]],
            }
            for role, states in match.found.items()
        }

    if match.areas:
        row["areas_total"] = len(match.areas)
        row["areas"] = [
            {"area_id": area.area_id, "area": area.name}
            | ({"missing": area.missing} if area.missing else {})
            for area in match.areas[:_AREAS]
        ]

    if match.missing:
        row["missing"] = match.missing

    # A guess stays a guess, also when a name agrees with it.
    if guesses := {
        need.role: need.guess_as
        for need in idea.needs
        if need.guess_as and need.role in match.found
    }:
        row["assumes"] = guesses
        row["named"] = {role: match.named.get(role, []) for role in guesses}

    if fallback and idea.notifies:
        row["notify"] = fallback

    return row


def _catalogue_row(match: CatalogueMatch) -> dict[str, Any]:
    """Return one idea of the catalogue, with what in this house it fits on.

    Compact: a count and a couple of entity IDs per need. The rest, and
    where it was seen, is in spook__start_idea.
    """
    idea = match.idea
    row: dict[str, Any] = {
        "id": idea.id,
        "title": idea.title,
        "fit": match.fit,
        "draft": False,
    }
    if match.found:
        row["found"] = _counted(match.found)
    if match.set_up:
        row["set_up"] = match.set_up
    if match.check:
        row["check"] = _counted(match.check)
        row["check_note"] = _CHECK
    if match.missing:
        row["missing"] = match.missing
    if idea.spook:
        row["spook"] = list(idea.spook)
    return row


def _counted(found: dict[str, list[State]]) -> dict[str, Any]:
    """Return what a house has per need: a count and a few entity IDs."""
    return {
        what: {
            "count": len(states),
            "examples": [state.entity_id for state in states[:_CATALOGUE_EXAMPLES]],
        }
        for what, states in found.items()
    }


@dataclass(slots=True)
class _Candidate:
    """An idea, how well it fits this house, and how well it was found."""

    idea: CatalogueIdea
    fit: Fit
    drafted: Match | None = None
    catalogue: CatalogueMatch | None = None
    score: float = 0.0


def _row(
    hass: HomeAssistant, candidate: _Candidate, fallback: dict[str, str] | None
) -> dict[str, Any]:
    """Return one idea, with its category and how often it was seen."""
    idea = candidate.idea
    if candidate.drafted:
        row = _drafted_row(hass, candidate.drafted, fallback)
    elif candidate.catalogue:
        row = _catalogue_row(candidate.catalogue)
    else:
        # A drafted idea this house has nothing for: found by a search.
        row = {"id": idea.id, "title": idea.title, "fit": "none", "draft": True}

    row["category"] = idea.category
    if idea.sources:
        # One place to name when sharing it; the rest are in
        # spook__start_idea.
        row["source"] = idea.sources[0].url
        row["seen_in"] = len(idea.sources)
        row["popularity"] = idea.popularity_level
    return row


def _partial_note(fit: str | None, candidates: list[_Candidate]) -> str:
    """Return how many ideas fit in part or need a check, when left out.

    Those are only listed on request, so they are counted instead: a model
    that never hears of them never asks.
    """
    if fit != "full":
        return ""

    note = ""
    if check := sum(candidate.fit == "check" for candidate in candidates):
        note += (
            f" {check} more might fit, but only the person can tell: ask with "
            "fit check."
        )
    if partial := sum(candidate.fit == "partial" for candidate in candidates):
        note += (
            f" {partial} more fit in part: ask with fit partial to see what they miss."
        )
    return note


def _nothing_found(queries: list[str], candidates: list[_Candidate], also: str) -> str:
    """Return why an answer holds no ideas, and what to ask instead."""
    if queries:
        return "No idea matches that. Ask again with other words, or fewer."
    if not any(
        candidate.fit in ("full", "check", "partial") for candidate in candidates
    ):
        return (
            "None of Spook's ideas fits anything this house has yet. Ask with "
            "a query to find ideas for inspiration."
        )
    return f"No idea fits this way.{also}"


def _next(offset: int, total: int, shown: int, also: str) -> str:
    """Return what to do with an answer that holds ideas."""
    then = (
        "Show the person the ones that speak to them, and get one in full "
        "with spook__start_idea: a draft, for those with draft true."
    )
    if (left := total - offset - shown) > 0:
        return f"{left} more. Ask again with offset {offset + shown}, or: {then}{also}"
    return f"{then}{also}"


def _queries(given: str | list[str] | None) -> list[str]:
    """Return the phrasings asked for, as a list, the empty ones left out."""
    if given is None:
        return []
    phrasings = [given] if isinstance(given, str) else given
    return [phrasing for phrasing in phrasings if words(phrasing)]


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """List what this house could do with what it has."""

    domain = DOMAIN
    name = "spook__list_ideas"
    title = "List ideas for this house"
    description = (
        "Find ideas for automating this house: hundreds gathered from the "
        "Home Assistant community (blogs, forum, shared configurations) in "
        "Spook's idea catalogue, and a few Spook drafts itself. Search with "
        "query, in a few phrasings at once, like ['save on electricity', "
        "'stroom besparen'], and narrow by category. Each idea says how "
        "well it fits this house: full, partial with what is missing, "
        "nothing_needed, or none, or check: the house has something for "
        "every need, but for those in check only the person can tell if it "
        "is the right thing, like a sensor that may or may not be a glucose "
        "monitor. Ask before counting on those. found has a count and a few "
        "examples per need, set_up the integrations it needs that are set "
        "up. draft true means spook__start_idea drafts it for this house; "
        "the others are inspiration, with their details and all source "
        "links in spook__start_idea. source is one place it was seen. A "
        "drafted idea has assumes when it depends on what a plug powers, "
        "like 'your washing machine', and named lists the entities whose "
        "name says so. Without a query, the full fits: the drafted ones "
        "first, then the most popular. When you share an idea, tell the "
        "person Spook brought it up, and name its source when it has one."
    )
    prompt_hint = (
        "When you share an idea from spook__list_ideas, tell the person "
        "Spook brought it up, and name its source when it has one."
    )
    annotations = READ_ONLY
    # What fits names the people of the house.
    about_people = True
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "query",
                description=(
                    "One to five phrasings of the same wish, like ['kids "
                    "bedtime', 'children going to bed'], in the person's own "
                    "words and in English. Leave it out for what fits this "
                    "house best."
                ),
            ): probatio.Any(
                probatio.All(str, probatio.Length(min=1)),
                probatio.All([str], probatio.Length(min=1, max=5)),
            ),
            probatio.Optional(
                "category", description="Only ideas of this category."
            ): probatio.In(CATEGORIES),
            probatio.Optional(
                "fit",
                description=(
                    "Which ideas: those that fit fully, those to check with "
                    "the person, those that fit in part, all this house has "
                    "something for, or any at all. Default: full without a "
                    "query, any with one."
                ),
            ): probatio.In(tuple(_SHOWN)),
            probatio.Optional(
                "draft",
                description=("Only the ideas spook__start_idea drafts for this house."),
                default=False,
                # Pylint reads the validator factory as the validator itself.
                # pylint: disable-next=no-value-for-parameter
            ): probatio.All(probatio.Boolean(), bool),
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of ideas to return "
                    f"(default: {_DEFAULT_LIMIT}, max: {_MAX_LIMIT})."
                ),
                default=_DEFAULT_LIMIT,
            ): probatio.All(
                probatio.Coerce(int), probatio.Range(min=1, max=_MAX_LIMIT)
            ),
            probatio.Optional(
                "offset",
                description=(
                    "Skip this many ideas first, to read on where the last "
                    "answer stopped (default: 0)."
                ),
                default=0,
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=0)),
        }
    )

    async def _async_candidates(
        self, hass: HomeAssistant, queries: list[str], args: dict[str, Any]
    ) -> list[_Candidate]:
        """Return the ideas asked for, each with how well it fits this house."""
        catalogue = await async_catalogue(hass)
        drafted = {idea.id: idea for idea in await async_ideas(hass)}

        category = args.get("category")
        if queries:
            found = await hass.async_add_executor_job(
                catalogue.search, queries, category
            )
        else:
            found = [
                (idea, 0.0)
                for idea in catalogue.ideas.values()
                if category is None or idea.category == category
            ]
        if args["draft"]:
            found = [(idea, score) for idea, score in found if idea.drafted]

        also_called = await async_energy_names(hass)
        look = HouseLook(hass)
        candidates = []
        for idea, score in found:
            if idea.drafted:
                match = match_idea(hass, drafted[idea.id], also_called)
                candidates.append(
                    _Candidate(idea, match.fit if match else "none", drafted=match)
                )
            else:
                house = look.match(idea)
                candidates.append(_Candidate(idea, house.fit, catalogue=house))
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

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Find the ideas asked for, and match them against the house."""
        queries = _queries(args.get("query"))
        if args.get("query") is not None and not queries:
            return error(
                "The query holds no words to search for. Send a word or two, "
                "or leave it out for what fits this house best."
            )

        fit = args.get("fit") or ("any" if queries else "full")
        candidates = await self._async_candidates(hass, queries, args)
        matches = [
            candidate for candidate in candidates if candidate.fit in _SHOWN[fit]
        ]

        offset, limit = args["offset"], args["limit"]
        shown = matches[offset : offset + limit]
        fallback = notify_fallback(hass)
        data: dict[str, Any] = {
            "total": len(matches),
            "ideas_known": len((await async_catalogue(hass)).ideas),
            "ideas": [_row(hass, candidate, fallback) for candidate in shown],
            "credit": CREDIT,
        }

        also = _partial_note(None if queries else fit, candidates)
        if not matches:
            data["hint"] = _nothing_found(queries, candidates, also)
        elif not shown:
            data["hint"] = (
                f"Offset {offset} is past the end: there are {len(matches)}. "
                f"Ask again with an offset below that.{also}"
            )
        else:
            data["next"] = _next(offset, len(matches), len(shown), also)
        return ToolResult(data=data)
