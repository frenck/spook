"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.helpers.llm import ToolResult

from ....house.note_tools import (
    async_note_row,
    async_user_names,
    note_target_of_thing,
    notes_on_target,
)
from ....house.notes import async_get_notes
from ....house.things import (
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
from ....issues.tools import IssueStrings
from ....llm_tools.base import MAX_LIMIT, READ_ONLY, AbstractSpookTool, ToolGroup, error
from ....usage.finding import (
    DEVICE_USAGES_NOT_READ,
    async_find_device_usages,
    async_find_usages,
    dashboards_not_read,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

    from ....house.things import Thing
    from ....usage.finding import Usage

# Below the shared default on purpose: one answer holds up to seven lists,
# each cut at this limit, where a listing tool has one. The tools that list
# are the ones to ask for more.
_DEFAULT_LIMIT = 20


async def _async_usages(
    hass: HomeAssistant, thing: Thing
) -> tuple[list[Usage], tuple[str, ...]]:
    """Return where the thing is used, and where Spook did not look.

    Read the way the repairs read it. For a device, that is automations and
    scripts only.
    """
    if thing.kind == "device":
        return await async_find_device_usages(hass, thing.id), DEVICE_USAGES_NOT_READ

    unreadable: set[str] = set()
    usages = await async_find_usages(
        hass, thing.id, (thing.kind,), unreadable_dashboards=unreadable
    )
    return usages, dashboards_not_read(unreadable)


async def _async_notes(hass: HomeAssistant, thing: Thing, limit: int) -> JsonObjectType:
    """Return the notes on why the thing is the way it is.

    Only where somebody wrote one: an empty list on every answer says
    nothing.
    """
    # The key after the notes loaded: an entity can get registered while
    # that is under way.
    house_notes = await async_get_notes(hass)
    target = note_target_of_thing(hass, thing)
    if not (notes := notes_on_target(house_notes, target)):
        return {}

    user_names = await async_user_names(hass)
    found: JsonObjectType = {
        "notes": [async_note_row(hass, note, user_names) for note in notes[:limit]]
    }
    if len(notes) > limit:
        found["notes_total"] = len(notes)
    return found


def _next(thing: Thing, shown: int, total: int, issues: int) -> str:
    """Return what to call now, for what this answer left out or found.

    spook__find_usages knows no devices, so for one of those it is this
    tool again, with a bigger limit. That has a maximum, and past it the
    rest is out of reach: said so, rather than promising all of them.
    """
    steps = []
    if total > shown and thing.kind == "device" and total > MAX_LIMIT:
        steps.append(
            f"spook__describe with a limit of {MAX_LIMIT} for the first "
            f"{MAX_LIMIT} of the {total} places it is used; no tool lists "
            "the rest"
        )
    elif total > shown and thing.kind == "device":
        steps.append(
            f"spook__describe with a limit of {total} for all {total} places it is used"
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
    group = ToolGroup.HOME_AT_A_GLANCE
    icon = "mdi:information-outline"
    title = "Describe one thing"
    description = (
        "Everything around one thing in the house, in one answer: an entity "
        "(automations, scripts, scenes and helpers are entities too), a "
        "device, an area, a floor or a label. Use it when someone asks about "
        "one of those: what it is, where it is, what it belongs to, where "
        "it is used, or what is wrong with it. To list many devices or "
        "entities, use spook__list_devices_and_entities instead. Its state, "
        "device, area and "
        "floor, labels, integration and config entry; for a device its "
        "entities, for an area what is in it, for a label what carries it. "
        "A floor or area says whether it is outside, like a garden or "
        "porch; an area's outside_from says if it was marked itself (area) "
        "or is outside by its floor (floor). "
        "Where it is used, read the way Spook's repairs read it, and Spook's "
        "open issues about it or naming it. The notes people wrote on why it "
        "is the way it is. Takes an ID, or the name of a device, area, floor "
        "or label."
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
                    "Maximum number of rows in each list: where it is used, "
                    "Spook's issues, a device's entities, an area's devices "
                    "and entities, a floor's areas and what carries a label "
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

        usages, not_looked_at = await _async_usages(hass, thing)
        described["used_in"] = {
            "total": len(usages),
            "usages": [usage.as_dict() for usage in usages[:limit]],
        }
        if not_looked_at:
            described["used_in"]["not_looked_at"] = list(not_looked_at)

        strings = await IssueStrings.async_load(hass, llm_context)
        issues = async_issues_about(hass, thing, strings)
        described["spook_issues"] = issues[:limit]
        if len(issues) > limit:
            described["spook_issues_total"] = len(issues)

        described.update(await _async_notes(hass, thing, limit))

        described["next"] = _next(
            thing, min(len(usages), limit), len(usages), len(issues)
        )
        return ToolResult(data=described)
