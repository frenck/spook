"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.helpers.llm import ToolResult

from ....issue_tools import IssueStrings
from ....llm_tools import MAX_LIMIT, READ_ONLY, AbstractSpookTool, error
from ....thing_tools import (
    THING_KINDS,
    ThingNotFoundError,
    async_describe_area,
    async_describe_device,
    async_describe_entity,
    async_describe_floor,
    async_describe_label,
    async_find_thing,
    async_issues_about,
)
from ....usage_finding import async_find_device_usages, async_find_usages

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

    from ....thing_tools import Thing
    from ....usage_finding import Usage

# One thing, so the lists around it stay short. The tools that list are the
# ones to ask for more.
_DEFAULT_LIMIT = 20


async def _async_usages(hass: HomeAssistant, thing: Thing) -> list[Usage]:
    """Return where the thing is used, read the way the repairs read it."""
    if thing.kind == "device":
        return await async_find_device_usages(hass, thing.id)

    return await async_find_usages(hass, thing.id, (thing.kind,))


def _next(thing: Thing, shown: int, total: int, issues: int) -> str:
    """Return what to call now, for what this answer left out or found.

    spook__find_usages knows no devices, so for one of those it is this
    tool again, with a limit that holds them all.
    """
    steps = []
    if total > shown and thing.kind == "device":
        steps.append(
            f"spook__describe with a limit of {min(total, MAX_LIMIT)} for the "
            f"{total} places it is used"
        )
    elif total > shown:
        steps.append(f"spook__find_usages for all {total} places it is used")
    if issues:
        steps.append("spook__explain_ghost with an issue ID for what Spook found")
    steps.append("spook__rename_impact before renaming it")
    return "; ".join(steps) + "."


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Describe one thing with everything around it."""

    domain = DOMAIN
    name = "spook__describe"
    title = "Describe one thing"
    description = (
        "Everything around one thing in the house, in one answer: an entity "
        "(automations, scripts, scenes and helpers are entities too), a "
        "device, an area, a floor or a label. Its state, device, area and "
        "floor, labels, integration and config entry; for a device its "
        "entities, for an area what is in it, for a label what carries it. "
        "Where it is used, read the way Spook's repairs read it, and Spook's "
        "open issues about it or naming it. Takes an ID, or the name of a "
        "device, area, floor or label."
    )
    prompt_hint = (
        "Use spook__describe for everything about one entity, device, area, "
        "floor or label."
    )
    annotations = READ_ONLY
    # People and their phones are entities too, with where they are as
    # their state. Leaving those out without a user would be a second rule
    # to keep right, for every place a state shows up in an answer.
    about_people = True
    parameters = probatio.Schema(
        {
            probatio.Required(
                "reference",
                description=(
                    "The thing: an entity ID like 'light.kitchen', a device "
                    "ID, the ID of an area, floor or label, or the name of a "
                    "device, area, floor or label."
                ),
            ): probatio.All(str, probatio.Length(min=1)),
            probatio.Optional(
                "kind",
                description=(
                    "What the thing is, if known. Needed when an area and a "
                    "label share an ID."
                ),
            ): probatio.In(THING_KINDS),
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of rows in each list "
                    f"(default: {_DEFAULT_LIMIT}, max: {MAX_LIMIT})."
                ),
                default=_DEFAULT_LIMIT,
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=1, max=MAX_LIMIT)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Find the thing, and tell what is around it."""
        reference = args["reference"].strip()
        if not reference:
            return error("Say which thing to describe.")

        try:
            thing = async_find_thing(hass, reference, args.get("kind"))
        except ThingNotFoundError as err:
            return error(str(err))

        limit: int = args["limit"]
        described: JsonObjectType
        if thing.kind == "entity":
            described = async_describe_entity(hass, thing.id)
        elif thing.kind == "device":
            described = async_describe_device(hass, thing.id, limit)
        elif thing.kind == "area":
            described = async_describe_area(hass, thing.id, limit)
        elif thing.kind == "floor":
            described = async_describe_floor(hass, thing.id, limit)
        else:
            described = async_describe_label(hass, thing.id, limit)

        usages = await _async_usages(hass, thing)
        described["used_in"] = {
            "total": len(usages),
            "usages": [usage.as_dict() for usage in usages[:limit]],
        }

        strings = await IssueStrings.async_load(hass, llm_context)
        issues = async_issues_about(hass, thing, strings)
        described["spook_issues"] = issues[:limit]
        if len(issues) > limit:
            described["spook_issues_total"] = len(issues)

        described["next"] = _next(
            thing, min(len(usages), limit), len(usages), len(issues)
        )
        return ToolResult(data=described)
