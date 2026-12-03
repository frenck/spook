"""Spook - Your homie."""

from __future__ import annotations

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
from ....llm_tools import READ_ONLY, AbstractSpookTool

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext

    from ....house_ideas import Idea, Match

_DEFAULT_LIMIT = 10
_MAX_LIMIT = 50

# Enough to say what it is about. spook__start_idea has the rest.
_EXAMPLES = 3
_AREAS = 5


def _row(
    hass: HomeAssistant, match: Match, fallback: dict[str, str] | None
) -> dict[str, Any]:
    """Return one idea, with what in this house it fits on."""
    idea = match.idea
    row: dict[str, Any] = {
        "id": idea.id,
        "title": idea.title,
        "kind": idea.kind,
        "fit": match.fit,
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


async def _async_match_all(hass: HomeAssistant, ideas: tuple[Idea, ...]) -> list[Match]:
    """Return what this house has of every idea, the full fits first."""
    also_called = await async_energy_names(hass)
    everything = [
        match
        for idea in ideas
        if (match := match_idea(hass, idea, also_called)) is not None
    ]
    return sorted(everything, key=lambda match: match.fit != "full")


def _partial_note(fit: str, everything: list[Match]) -> str:
    """Return how many ideas fit in part, when they were left out.

    Partial fits are only listed on request, so they are counted instead: a
    model that never hears of them never asks.
    """
    partial = sum(match.fit == "partial" for match in everything)
    if fit != "full" or not partial:
        return ""
    return f" {partial} more fit in part: ask with fit partial to see what they miss."


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """List what this house could do with what it has."""

    domain = DOMAIN
    name = "spook__list_ideas"
    title = "List ideas for this house"
    description = (
        "List ideas for automations and helpers this house could use, from "
        "a fixed list, matched against the entities and areas it has. Each "
        "idea says how well it fits (full, or partial with what is missing; "
        "only full fits unless asked for partial or all), "
        "what it fits on (found: per role, a count and a few examples with "
        "device and area; areas: the areas that have it), and which of "
        "Spook's features it uses. Home Assistant cannot tell what a plug "
        "powers: an idea that depends on that has assumes, like 'your "
        "washing machine', and named lists the entities whose name, device, "
        "icon or name on the energy dashboard says so. With none named, it "
        "only fits if one of the "
        "examples is that. Ideas that need nothing this house has are left "
        "out. Turn one into a draft with spook__start_idea."
    )
    annotations = READ_ONLY
    # What fits names the people of the house.
    about_people = True
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "fit",
                description=(
                    "Which ideas: those that fit fully, those that fit in "
                    "part, or all of them (default: full)."
                ),
                default="full",
            ): probatio.In(("full", "partial", "all")),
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
        """Match every idea against the house, the full fits first."""
        ideas = await async_ideas(hass)
        everything = await _async_match_all(hass, ideas)
        matches = [
            match
            for match in everything
            if args["fit"] == "all" or match.fit == args["fit"]
        ]

        offset, limit = args["offset"], args["limit"]
        shown = matches[offset : offset + limit]
        fallback = notify_fallback(hass)
        data: dict[str, Any] = {
            "total": len(matches),
            "ideas_known": len(ideas),
            "ideas": [_row(hass, match, fallback) for match in shown],
        }

        also = _partial_note(args["fit"], everything)
        if not matches:
            data["hint"] = (
                "None of Spook's ideas fits anything this house has yet."
                if not everything
                else f"No idea fits this way.{also}"
            )
        elif not shown:
            data["hint"] = (
                f"Offset {offset} is past the end: there are {len(matches)}. "
                f"Ask again with an offset below that.{also}"
            )
        elif (left := len(matches) - offset - len(shown)) > 0:
            data["next"] = (
                f"{left} more. Ask again with offset {offset + len(shown)}, "
                f"or turn one into a draft with spook__start_idea.{also}"
            )
        else:
            data["next"] = f"Turn one into a draft with spook__start_idea.{also}"

        return ToolResult(data=data)
