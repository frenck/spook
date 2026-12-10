"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.helpers.llm import ToolResult

from ....house.next_steps import GROUPS, GROW, MAINTAIN, async_next_steps
from ....ideas.finding import CREDIT
from ....llm_tools.base import (
    READ_ONLY,
    AbstractSpookTool,
    ToolGroup,
    async_get_spook_tools,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext

# A short queue: three per group, nine in all, is what a person takes in at
# once. The rest is a next page away.
_DEFAULT_LIMIT: Final = 3
_MAX_LIMIT: Final = 20

# What no source here reads, per group, with the tool that does. Said, so a
# short maintain or grow is not taken for a house with nothing left to do.
_WHAT_ELSE: Final = {
    MAINTAIN: (
        "spook__organizing_audit",
        (
            "For how areas, floors, labels and names are sorted, call "
            "spook__organizing_audit."
        ),
    ),
    GROW: (
        "spook__network_devices",
        (
            "For devices on the network that are not in Home Assistant yet, "
            "call spook__network_devices."
        ),
    ),
}


def _add_what_else(
    hass: HomeAssistant, groups: tuple[str, ...], data: dict[str, Any]
) -> None:
    """Say where the rest is, for what these groups do not rank."""
    # A tool about an integration that is not loaded is not on offer, nor
    # one switched off for agents in Spook's settings.
    offered = {tool.name for tool in async_get_spook_tools(hass)}

    if what_else := [
        says
        for group, (tool, says) in _WHAT_ELSE.items()
        if group in groups and tool in offered
    ]:
        data["what_else"] = " ".join(what_else)


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Tell what to do next in this house: fix, maintain, grow."""

    domain = DOMAIN
    name = "spook__next_steps"
    group = ToolGroup.REPAIRS_AND_IDEAS
    icon = "mdi:format-list-checks"
    title = "Next steps for this house"
    description = (
        "A short, ranked queue of what to do next in this house, in three "
        "groups: fix (something is broken), maintain (something needs upkeep) "
        "and grow (something the house could do). Use it when someone asks "
        "what to do next, what needs attention or fixing, what to clean up or "
        "improve, or for a to-do list for the house: start here. Gathered "
        "from Spook's other tools: repairs, failed integrations, unavailable "
        "entities, broken statistics, the energy dashboard, the Marketplace, "
        "saved configuration, assistants, updates, backups, low batteries, "
        "ideas, energy gaps and helper candidates. Each step is one fact, how "
        "many it covers, and next: the tool to call, with its arguments, for "
        "the details or to act. Worst first within a group, then the biggest. "
        "could_not_read lists the sources that could not be looked at, "
        "skipped those with nothing to look at in this house, so an empty "
        "group is not taken as all clear. left_out says what was left out "
        "because the person said no to it, like ideas they do not want. Grow "
        "names only a few ideas: more_ideas points to spook__list_ideas for "
        "more that fit this house."
    )
    prompt_hint = (
        "Use spook__next_steps for what to do next in a house: what to fix, "
        "maintain or add."
    )
    annotations = READ_ONLY
    # Repair titles, integration names and the names of devices can name
    # the people of the house, and where they are.
    about_people = True
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "group",
                description="Only this group. Leave it out for all three.",
            ): probatio.In(GROUPS),
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of steps per group "
                    f"(default: {_DEFAULT_LIMIT}, max: {_MAX_LIMIT})."
                ),
                default=_DEFAULT_LIMIT,
            ): probatio.All(
                probatio.Coerce(int), probatio.Range(min=1, max=_MAX_LIMIT)
            ),
            probatio.Optional(
                "offset",
                description=(
                    "Skip this many steps of each group first, to read on "
                    "where the last answer stopped (default: 0)."
                ),
                default=0,
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=0)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Read every source at once, and hand out the top of each group."""
        groups = (args["group"],) if "group" in args else GROUPS
        offset, limit = args["offset"], args["limit"]
        found = await async_next_steps(hass, llm_context, groups)

        shown = []
        totals: dict[str, int] = {}
        more: list[str] = []
        for group in groups:
            in_group = [step for step in found.steps if step.group == group]
            totals[group] = len(in_group)
            shown.extend(in_group[offset : offset + limit])
            if (left := len(in_group) - offset - limit) > 0:
                more.append(f"{left} more in {group}")

        data: dict[str, Any] = {
            "steps": [step.as_dict() for step in shown],
            "totals": totals,
        }

        if more:
            data["next"] = (
                f"{', '.join(more)}. Ask again with that group and offset "
                f"{offset + limit}."
            )
        if found.could_not_read:
            data["could_not_read"] = found.could_not_read
        if found.skipped:
            data["skipped"] = found.skipped
        if found.left_out:
            data["left_out"] = found.left_out
        if any(step.tool == "spook__list_ideas" for step in shown):
            data["credit"] = CREDIT

        # Grow shows only the top few ideas. Without a pointer, an agent
        # takes those as all there is, and never finds the catalogue. Only
        # while that tool is on offer: a pointer to a missing tool misleads.
        if GROW in groups and all(
            row["tool"] != "spook__list_ideas" for row in found.skipped
        ):
            data["more_ideas"] = (
                "For more ideas that fit this house, call spook__list_ideas."
            )

        _add_what_else(hass, groups, data)

        if not shown:
            data["hint"] = (
                f"Offset {offset} is past the end of every group. Ask again "
                "with a lower offset."
                if any(totals.values())
                else "Nothing to do from what Spook could read"
                + (
                    ", but some sources could not be read."
                    if found.could_not_read
                    else "."
                )
            )
        return ToolResult(data=data)
