"""Spook - Your homie."""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.const import ATTR_UNIT_OF_MEASUREMENT
from homeassistant.helpers.llm import ToolResult

from ....house_ideas import (
    Filling,
    async_energy_names,
    async_ideas,
    every_one_of,
    fill,
    match_idea,
    notify_actions,
    notify_fallback,
    placeholders,
)
from ....house_matching import area_id_of
from ....llm_tools import READ_ONLY, AbstractSpookTool, error

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant, State
    from homeassistant.helpers.llm import LLMContext

    from ....house_ideas import AreaMatch, Idea, Match, Need

# Enough to offer another one, not the whole house.
_OTHERS = 10


def _role(
    idea: Idea, role: str, given: str | list[str], in_draft: set[str]
) -> Need | str:
    """Return what a role needs, or why it cannot be picked for like this."""
    if (need := idea.need(role)) is None:
        roles = ", ".join(need.role for need in idea.needs)
        return f"{idea.id} has no role {role!r}, only: {roles}."
    if role not in in_draft:
        return (
            f"{idea.id} does not name entities for {role}: it goes by "
            "what the house has, so there is nothing to pick."
        )

    count = 1 if isinstance(given, str) else len(given)
    if not count:
        return f"{role} needs at least one entity; leave it out to have Spook pick."
    if not need.pick_all and count != 1:
        return f"{role} takes one entity, not {count}."
    return need


def _chosen(
    hass: HomeAssistant,
    idea: Idea,
    area: AreaMatch | None,
    available: dict[str, list[State]],
    entities: dict[str, Any],
) -> dict[str, list[State]] | str:
    """Return the entities the caller picked per role, or why they cannot be.

    Only from what the idea found for that role: the same rules hold for a
    picked entity as for one Spook would pick. Only for a role the draft
    names entities for: one that picks by area or device class would take
    the pick and quietly do something else.
    """
    in_draft = {role for role, _part in placeholders(idea.template)}
    picks: dict[str, list[State]] = {}
    for role, given in entities.items():
        need = _role(idea, role, given, in_draft)
        if isinstance(need, str):
            return need

        entity_ids = [given] if isinstance(given, str) else list(given)
        states = []
        for entity_id in entity_ids:
            state = hass.states.get(str(entity_id).strip().lower())
            if state is None or not need.wanted.matches(state):
                return f"{entity_id} is not {need.what}."
            if need.same_area and area_id_of(hass, state.entity_id) != (
                area.area_id if area else None
            ):
                return f"{entity_id} is not in {area.name if area else 'that area'}."
            if state not in available.get(role, []):
                return f"{entity_id} does not count as {need.what}."
            states.append(state)
        picks[role] = states

    return picks


def _area(match: Match, area_id: str | None) -> AreaMatch | str | None:
    """Return the area to fill an idea about an area in, or why there is none."""
    if not match.idea.about_an_area:
        return None

    full = match.full_areas
    if area_id is None:
        if not full:
            return (
                "No area has everything this idea needs. See missing per "
                "area in spook__list_ideas."
            )
        return full[0]

    area = next((area for area in match.areas if area.area_id == area_id), None)
    if area is None:
        return f"{area_id} has nothing this idea needs."
    if area.missing:
        return f"{area.name} still needs {', '.join(area.missing)}."
    return area


def _reading(state: State) -> str:
    """Return what a sensor says now, with its unit."""
    unit = state.attributes.get(ATTR_UNIT_OF_MEASUREMENT)
    return f"{state.state} {unit}" if unit else state.state


@dataclass(frozen=True, slots=True)
class _Place:
    """Where in the house an idea is filled in, and with what."""

    area: AreaMatch | None
    available: dict[str, list[State]]
    picks: dict[str, list[State]]
    named: dict[str, list[str]]
    chosen: frozenset[str]


def _place(
    hass: HomeAssistant,
    idea: Idea,
    args: dict[str, Any],
    also_called: dict[str, list[str]],
) -> _Place | str:
    """Return what to fill the idea in with, or why this house cannot."""
    match = match_idea(hass, idea, also_called)
    if match is None:
        needs = "; ".join(need.what for need in idea.needs)
        return f"This house has nothing this idea needs: {needs}."
    if match.missing:
        return f"This house still needs {', '.join(match.missing)}."

    area = _area(match, args.get("area"))
    if isinstance(area, str):
        return area

    available = {**match.found, **(area.found if area else {})}
    chosen = _chosen(hass, idea, area, available, args["entities"])
    if isinstance(chosen, str):
        return chosen

    area_id = area.area_id if area else None
    picks = {
        need.role: chosen.get(need.role)
        or (
            every_one_of(hass, need, area_id)
            if need.pick_all
            else available[need.role][:1]
        )
        for need in idea.needs
    }
    return _Place(area, available, picks, match.named, frozenset(chosen))


def _about(idea: Idea, place: _Place) -> dict[str, Any]:
    """Return what an answer says about the idea, whatever its kind."""
    data: dict[str, Any] = {
        "idea": idea.id,
        "kind": idea.kind,
        "spook": list(idea.spook),
        "why_spook": idea.why_spook,
        "filled_in": {
            role: [state.entity_id for state in states]
            for role, states in place.picks.items()
        },
    }
    if place.area:
        data["area"] = {"area_id": place.area.area_id, "area": place.area.name}

    # What it could have picked instead, for the roles that take one.
    if others := {
        need.role: [
            state.entity_id
            for state in place.available[need.role][:_OTHERS]
            if state not in place.picks[need.role]
        ]
        for need in idea.needs
        if not need.pick_all and len(place.available[need.role]) > 1
    }:
        data["others"] = others

    if guesses := {need.role: need.guess_as for need in idea.needs if need.guess_as}:
        data["assumes"] = guesses
        data["named"] = {role: place.named.get(role, []) for role in guesses}

    # Nothing named as it, and nobody said which: the pick is the first by
    # name, which is no knowledge at all. Said, so it gets asked.
    if unsure := {
        role: guess
        for role, guess in guesses.items()
        if role not in place.chosen and not place.named.get(role)
    }:
        data["unsure"] = {
            role: (
                f"Nothing in this house is named as {guess}. "
                f"{place.picks[role][0].entity_id} was picked by name only."
            )
            for role, guess in unsure.items()
        }

    return data


def _ask_first(data: dict[str, Any]) -> str:
    """Return what to ask the person before saving, when a pick is a guess."""
    if not (unsure := data.get("unsure")):
        return ""
    roles = ", ".join(unsure)
    return (
        f" First ask the person which entity is {roles}, and start again "
        "with it in entities: the pick is a guess."
    )


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Turn an idea into a draft, filled in with this house."""

    domain = DOMAIN
    name = "spook__start_idea"
    title = "Start from an idea"
    description = (
        "Turn one idea from spook__list_ideas into a draft automation, or "
        "the options of a helper, filled in with this house's entities. It "
        "saves nothing. Show the draft to the person first. Then check an "
        "automation with spook__check_draft and save it with "
        "spook__save_config; make a helper with spook__create_helper. It "
        "picks the entities named for the role first, and the rest by name; "
        "give entities to pick others, and area for an idea about one area. "
        "assumes says what is guessed, like 'your washing machine', and "
        "named which entities say so. unsure means nothing did and the pick "
        "is by name only: ask the person which one it is, and start again "
        "with it in entities. A helper idea comes with the current readings "
        "of what it is about."
    )
    # It hands back a draft and changes nothing: saving is somebody else's.
    annotations = READ_ONLY
    # A draft about people names them, and where they are.
    about_people = True
    parameters = probatio.Schema(
        {
            probatio.Required(
                "idea", description="The ID of the idea, from spook__list_ideas."
            ): probatio.All(str, probatio.Length(min=1)),
            probatio.Optional(
                "area",
                description=(
                    "For an idea about one area: the area ID to fill it in "
                    "for (default: the first area that has everything)."
                ),
            ): str,
            probatio.Optional(
                "entities",
                description=(
                    "Entity IDs to use per role, instead of the ones Spook "
                    "picks, like {'appliance': 'sensor.dryer_power'}. A role "
                    "that takes all of them takes a list."
                ),
                default={},
            ): {str: probatio.Any(str, [str])},
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Match the idea against the house, and fill in its draft."""
        ideas = {idea.id: idea for idea in await async_ideas(hass)}
        if (idea := ideas.get(args["idea"].strip().lower())) is None:
            return error(
                f"There is no idea {args['idea']!r}. Known: {', '.join(ideas)}."
            )

        place = _place(hass, idea, args, await async_energy_names(hass))
        if isinstance(place, str):
            return error(place)

        notify = notify_actions(hass)
        filling = Filling(
            picks=place.picks,
            pick_all=frozenset(need.role for need in idea.needs if need.pick_all),
            area_id=place.area.area_id if place.area else None,
            area_name=place.area.name if place.area else None,
            notify=notify[0],
        )
        data = _about(idea, place)

        if idea.helper is not None:
            data["helper"] = idea.helper
            data["options"] = fill(idea.template, filling)
            # What it picked, then what it could pick instead.
            data["readings"] = {}
            for state in (
                *(state for states in place.picks.values() for state in states),
                *(
                    state
                    for states in place.available.values()
                    for state in states[:_OTHERS]
                ),
            ):
                data["readings"].setdefault(state.entity_id, _reading(state))
            data["next"] = (
                "Show this to the person. Make it with spook__create_helper, "
                "with this helper and these options, once they agree."
                + _ask_first(data)
            )
            return ToolResult(data=data)

        data["draft"] = fill(idea.template, filling)
        if idea.notifies:
            if fallback := notify_fallback(hass):
                data["notify"] = fallback
            else:
                data["notify"] = {"via": filling.notify}
                if len(notify) > 1:
                    data["notify_choices"] = notify
        data["next"] = (
            f"Show the draft to the person. Check it with spook__check_draft "
            f"as kind {idea.kind}, then save it with spook__save_config once "
            "they agree." + _ask_first(data)
        )
        return ToolResult(data=data)
