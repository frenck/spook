"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.helpers.llm import ToolResult

from ....ideas.finding import (
    CATEGORIES,
    CREDIT,
    FITS,
    KINDS,
    ROOMS,
    Narrow,
    async_catalogue,
)
from ....ideas.tools import IdeaCandidate, async_idea_candidates
from ....llm_tools.base import READ_ONLY, AbstractSpookTool, ToolGroup, error
from ....search.word_matching import words

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant, State
    from homeassistant.helpers.llm import LLMContext

    from ....ideas.tools import Candidates

_DEFAULT_LIMIT = 10
_MAX_LIMIT = 50

# Enough to say what it is about. spook__start_idea has the rest.
_EXAMPLES = 2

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


def _counted(found: dict[str, list[State]]) -> dict[str, Any]:
    """Return what a house has per need: a count and a few entity IDs."""
    return {
        what: {
            "count": len(states),
            "examples": [state.entity_id for state in states[:_EXAMPLES]],
        }
        for what, states in found.items()
    }


def _row(candidate: IdeaCandidate) -> dict[str, Any]:
    """Return one idea, compact: what it is, how good, and what the house has.

    A count and a couple of entity IDs per need. How to build it, and where
    it was seen, is in spook__start_idea.
    """
    idea, match = candidate.idea, candidate.match
    row: dict[str, Any] = {
        "id": idea.id,
        "title": idea.title,
        "kind": idea.kind,
        "category": idea.category,
        "score": candidate.score.value,
        "score_why": candidate.score.made_of,
        "fit": match.fit,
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
    if candidate.covered:
        row["already_covered_by"] = [covered.as_dict() for covered in candidate.covered]
    if idea.custom:
        row["from_hacs"] = list(idea.custom)
    if candidate.not_wanted:
        row["not_wanted"] = True

    # One place to name when sharing it; the rest are in spook__start_idea.
    row["source"] = idea.sources[0].url
    row["seen_in"] = len(idea.sources)
    row["popularity"] = idea.popularity
    return row


def _partial_note(fit: str | None, found: Candidates) -> str:
    """Return how many ideas fit in part or need a check, when left out.

    Those are only listed on request, so they are counted instead: a model
    that never hears of them never asks.
    """
    if fit != "full":
        return ""

    note = ""
    if check := sum(candidate.fit == "check" for candidate in found.ideas):
        note += (
            f" {check} more might fit, but only the person can tell: ask with "
            "fit check."
        )
    if partial := sum(candidate.fit == "partial" for candidate in found.ideas):
        note += (
            f" {partial} more fit in part: ask with fit partial to see what they miss."
        )
    return note


def _not_wanted_note(found: Candidates) -> str:
    """Return how many ideas were left out because the person does not want them."""
    if not found.not_wanted:
        return ""
    ideas = "idea" if found.not_wanted == 1 else "ideas"
    return (
        f" {found.not_wanted} {ideas} left out: the person said they do not want "
        "them. Ask with not_wanted true and fit any to see them too: one "
        "may fit this house only in part, or not at all."
    )


def _nothing_found(queries: list[str], found: Candidates, also: str) -> str:
    """Return why an answer holds no ideas, and what to ask instead."""
    if queries:
        return f"No idea matches that. Ask again with other words, or fewer.{also}"
    if not any(
        candidate.fit in ("full", "check", "partial") for candidate in found.ideas
    ):
        return (
            "None of Spook's ideas fits anything this house has yet. Ask with "
            f"a query to find ideas for inspiration.{also}"
        )
    return f"No idea fits this way.{also}"


def _next(offset: int, total: int, shown: int, also: str) -> str:
    """Return what to do with an answer that holds ideas."""
    then = (
        "Show the person the ones that speak to them, and get one in full "
        "with spook__start_idea. When they say one is not for them, "
        "spook__ignore_idea stops Spook suggesting it."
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
    group = ToolGroup.REPAIRS_AND_IDEAS
    icon = "mdi:lightbulb-group-outline"
    title = "List ideas for this house"
    description = (
        "Use it when someone asks what they could automate, what to do next "
        "with their house, for ideas, suggestions or inspiration, how to make "
        "their home smarter, what their sensors and devices could do, or what "
        "to put on a dashboard, a view, a card or the tablet on the wall. Find "
        "ideas for this house in Spook's idea catalogue: over a thousand "
        "gathered from the Home Assistant community (blogs, forum, shared "
        "configurations, blueprints). Search with query, in a few phrasings "
        "at once, like ['save on electricity', 'stroom besparen'], and "
        "narrow by category, by kind (automation, dashboard, script or "
        "helper) and by room. Best first, by score: 0 to 100, from how "
        "popular the idea is in the community, how well it fits this house, "
        "how well it matches the query, and a small cut when the house seems "
        "to have it already; score_why says what made it. fit is full, "
        "partial with what is missing, nothing_needed, none, or check: the "
        "house has something for every need, but for those in check only "
        "the person can tell if it is the right thing, like a sensor that "
        "may or may not be a glucose monitor. Ask before counting on those. "
        "found has a count and a few examples per need, set_up the "
        "integrations it needs that are set up. already_covered_by lists "
        "automations, scripts, helpers or dashboard views of the house that "
        "may do it already, with how sure (low, medium, high) and why: a "
        "judgement, so ask the person before suggesting one that is listed. "
        "from_hacs lists what it needs from HACS: say so, and ask before "
        "installing anything. Ideas the person said they do not want are "
        "left out and counted, unless not_wanted is true. Without a query, "
        "the ideas that fit fully. When you share an idea, tell the person "
        "Spook brought it up, and name its source."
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
                "kind",
                description=(
                    "Only ideas that make this: an automation, a dashboard "
                    "(or a view or card on one), a script or a helper."
                ),
            ): probatio.In(KINDS),
            probatio.Optional(
                "room",
                description=(
                    "Only ideas the research tagged for this room. Not every "
                    "idea has rooms, so leave it out to see them all."
                ),
            ): probatio.In(ROOMS),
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
                "not_wanted",
                description=(
                    "Also the ideas the person said they do not want, marked "
                    "not_wanted. Default: left out."
                ),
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

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Find the ideas asked for, and score them for the house."""
        queries = _queries(args.get("query"))
        if args.get("query") is not None and not queries:
            return error(
                "The query holds no words to search for. Send a word or two, "
                "or leave it out for what fits this house best."
            )

        fit = args.get("fit") or ("any" if queries else "full")
        narrow = Narrow(args.get("category"), args.get("kind"), args.get("room"))
        # Without a query, the ones that fit in part are counted too, to say
        # how many there are.
        counted = _SHOWN["any"] if queries else _SHOWN[fit] | _SHOWN["all"]
        found = await async_idea_candidates(
            hass, queries, narrow, fits=counted, with_not_wanted=args["not_wanted"]
        )
        matches = [
            candidate for candidate in found.ideas if candidate.fit in _SHOWN[fit]
        ]

        offset, limit = args["offset"], args["limit"]
        shown = matches[offset : offset + limit]
        data: dict[str, Any] = {
            "total": len(matches),
            "ideas_known": len((await async_catalogue(hass)).ideas),
            "ideas": [_row(candidate) for candidate in shown],
        }
        if found.not_wanted:
            data["not_wanted_left_out"] = found.not_wanted
        data["credit"] = CREDIT

        also = _partial_note(None if queries else fit, found) + _not_wanted_note(found)
        if not matches:
            data["hint"] = _nothing_found(queries, found, also)
        elif not shown:
            data["hint"] = (
                f"Offset {offset} is past the end: there are {len(matches)}. "
                f"Ask again with an offset below that.{also}"
            )
        else:
            data["next"] = _next(offset, len(matches), len(shown), also)
        return ToolResult(data=data)
