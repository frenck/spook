"""Spook - Your homie."""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.const import ATTR_UNIT_OF_MEASUREMENT
from homeassistant.helpers import area_registry as ar
from homeassistant.helpers.llm import ToolResult

from ....house.maintenance_counters import (
    about_maintenance,
    counters_draft,
    counters_in_house,
    counters_of_device,
)
from ....house.matching import area_id_of, describe, plain_name
from ....ideas.finding import HouseLook, async_catalogue, fits_an_area
from ....ideas.house_ideas import (
    LEFT_OUT,
    Filling,
    async_energy_names,
    async_ideas,
    clears_notifications,
    every_one_of,
    fill,
    left_out_of,
    match_idea,
    notify_actions,
    notify_fallback,
    placeholders,
)
from ....ideas.looks import looks
from ....ideas.notification_scripts import notification_script
from ....ideas.overlap import already_covered_by
from ....llm_tools.base import READ_ONLY, AbstractSpookTool, error
from ....writing.draft_checking import async_review_draft

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant, State
    from homeassistant.helpers.llm import LLMContext

    from ....ideas.finding import CatalogueIdea, CatalogueMatch
    from ....ideas.house_ideas import AreaMatch, Idea, Match, Need

# Enough to offer another one, not the whole house.
_OTHERS = 10

# Enough entities per need of an idea of the catalogue to pick from, and
# enough sources to see where it comes from.
_CANDIDATES = 5
_SOURCES = 10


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
    # What a draft leaves out is no pick: a role named only for that picks
    # by area or device class all the same.
    in_draft = {role for role, part in placeholders(idea.template) if part != LEFT_OUT}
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
    if args.get("area") is not None and not idea.about_an_area:
        return f"{idea.id} is about the whole house, not one area: leave area out."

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


async def _async_add_what_the_check_finds(
    hass: HomeAssistant, kind: str, data: dict[str, Any]
) -> None:
    """Add what spook__check_draft would find in a started draft.

    A draft is written to pass the check. Some of it goes by what this
    house has, though, like the actions that answer, or the entities it
    names: what the check finds there is told here, the way
    spook__check_draft tells it, so it gets fixed before it is saved.
    """
    review = await async_review_draft(hass, kind, data["draft"])
    if invalid := review.get("invalid"):
        data["invalid"] = invalid
        data["next"] += (
            " Home Assistant does not take the draft as it is, see invalid: "
            "fix it before saving."
        )
    if review["unknown"]:
        data["unknown"] = review["unknown"]
        data["next"] += (
            " The draft names what this house does not have, see unknown: "
            "fix it before saving."
        )
    if review["lint"]:
        data["lint"] = review["lint"]
        data["rules"] = review["rules"]
        data["next"] += (
            f" The draft breaks a rule in this house, see lint. {review['next']}"
        )


def _add_what_the_house_has_already(
    hass: HomeAssistant, data: dict[str, Any], idea: Idea, place: _Place
) -> None:
    """Add the automations of the house that already do what the draft does.

    Always there, also when empty: none found is an answer too. Judged by
    the idea as written, so a notification counts as one whatever the house
    sends it with.
    """
    about = {state.entity_id for states in place.picks.values() for state in states}
    data["already_covered_by"] = already_covered_by(
        hass, idea.template, about, idea.covered_when_watching
    )
    if data["already_covered_by"]:
        data["next"] += (
            " This house has an automation that may do this already, see "
            "already_covered_by: ask the person whether they want both."
        )


@dataclass(frozen=True, slots=True)
class _Notify:
    """What a draft notifies with, and what the answer says about it."""

    action: str
    #: The fields of the person's own script, when it goes through that.
    fields: frozenset[str] | None
    said: dict[str, Any]
    choices: list[str]


def _notify(hass: HomeAssistant, idea: Idea) -> _Notify:
    """Return what a draft notifies with: the person's own script, or notify.

    Their own script first: it knows where their notifications go. Not for a
    draft that takes its notification back once all is well: a script only
    sends.
    """
    phones = notify_actions(hass)
    fallback = notify_fallback(hass)
    script = notification_script(hass) if idea.notifies else None

    if script is not None and not clears_notifications(idea.template):
        takes = ", ".join(sorted(script.fields))
        return _Notify(
            script.entity_id,
            script.fields,
            {
                "via": script.entity_id,
                "why": (
                    f"This house has its own notification script, {script.name}, "
                    f"so the draft calls it with what it takes ({takes}), and "
                    "the notification goes where the person's other ones go."
                ),
            },
            [script.entity_id, *([] if fallback else phones)],
        )

    said: dict[str, Any] = dict(fallback) if fallback else {"via": phones[0]}
    if script is not None:
        why = (
            f"{script.name} is not used: this draft takes its notification "
            "back once all is well, and a script can only send one."
        )
        said["why"] = f"{said['why']} {why}" if "why" in said else why
    choices = phones if not fallback and len(phones) > 1 else []
    return _Notify(phones[0], None, said, choices)


def _own_counters(
    hass: HomeAssistant, idea: Idea, place: _Place
) -> tuple[State, list[State]] | None:
    """Return the device a helper idea is about, and its own counters, if it has any."""
    if idea.helper is None or idea.own_counters is None:
        return None
    device = place.picks[idea.own_counters][0]
    if counters := counters_of_device(hass, device.entity_id):
        return device, counters
    return None


async def _async_counters_answer(
    hass: HomeAssistant,
    idea: Idea,
    about: dict[str, Any],
    device: State,
    counters: list[State],
) -> ToolResult:
    """Return an automation on a device's own counters, in place of a fixed interval.

    A vacuum that counts the hours its filter has left knows better than a
    reminder every 30 days. A repair is upkeep, so it sorts with the rest of
    the upkeep of the house, whatever the idea's own category.
    """
    name = plain_name(device) or device.name
    draft = counters_draft(name, counters)
    data = looks(hass, "maintenance", idea.icon) | about
    data |= {
        "kind": "automation",
        "spook": ["repairs.create", "repairs.remove"],
        "why_spook": (
            "Spook's repairs.create puts a part that is due in Home "
            "Assistant's repairs, where it stays until it is done, and "
            "repairs.remove takes it away once the counter is reset."
        ),
        "own_counters": [describe(hass, state) for state in counters],
        "instead_of": {
            "helper": idea.helper,
            "why": (
                f"{name} counts its own maintenance, see own_counters. A "
                "fixed interval nags while a part is fine, and is quiet "
                "while it is worn."
            ),
        },
        "draft": draft,
        "next": (
            "Show the draft to the person. Save it with spook__save_config "
            "as kind automation once they agree, and read what it reports "
            "back: it checks and lints what it saves. Only when they want "
            f"a fixed interval after all, make the {idea.helper} helper "
            "instead."
        ),
    }
    await _async_add_what_the_check_finds(hass, "automation", data)
    return ToolResult(data=data)


def _credit(idea: CatalogueIdea) -> str:
    """Return where an idea comes from, for the person to hear.

    It only points at what the answer holds: with many sources, the first
    ones.
    """
    seen = len(idea.sources)
    places = "place" if seen == 1 else "places"
    listed = (
        "see sources" if seen <= _SOURCES else f"the first {_SOURCES} are in sources"
    )
    if idea.drafted:
        if not seen:
            return "This idea is drafted by Spook."
        return (
            f"This idea is drafted by Spook, and was seen in {seen} {places} "
            f"in the Home Assistant community: {listed}."
        )
    return (
        "This idea comes from Spook's idea catalogue, gathered from the Home "
        f"Assistant community: seen in {seen} {places}, {listed}."
    )


def _sources(idea: CatalogueIdea) -> dict[str, Any]:
    """Return where an idea was seen, the first ones when there are many."""
    if not idea.sources:
        return {}

    data: dict[str, Any] = {
        "sources": [
            {"url": source.url, "kind": source.kind}
            for source in idea.sources[:_SOURCES]
        ]
    }
    if len(idea.sources) > _SOURCES:
        data["sources_total"] = len(idea.sources)
    return data


def _needs(hass: HomeAssistant, match: CatalogueMatch) -> list[dict[str, Any]]:
    """Return each need of an idea, with what this house has for it."""
    needs = []
    for need in match.idea.needs:
        row: dict[str, Any] = {"what": need.what}
        if need.optional:
            row["optional"] = True

        if states := match.found.get(need.what):
            row["count"] = len(states)
            row["entities"] = [describe(hass, state) for state in states[:_CANDIDATES]]
        elif need.what in match.set_up:
            row["set_up"] = True
        elif states := match.check.get(need.what):
            row["count"] = len(states)
            row["entities"] = [describe(hass, state) for state in states[:_CANDIDATES]]
            row["check"] = (
                f"Spook cannot tell if one of these is {need.what}: ask the person."
            )
        else:
            row["missing"] = True
        needs.append(row)
    return needs


def _inspiration(match: CatalogueMatch, hass: HomeAssistant) -> dict[str, Any]:
    """Return all there is about an idea of the catalogue, with this house.

    It has no draft: what the house has for each need, and what it lacks,
    is for the assistant to work out with the person.
    """
    idea = match.idea
    data: dict[str, Any] = looks(hass, idea.category, None) | {
        "idea": idea.id,
        "title": idea.title,
        "idea_category": idea.category,
        "draft": False,
        "what": idea.what,
        "why": idea.why,
    }
    if idea.caution:
        data["caution"] = idea.caution

    data["fit"] = match.fit
    data["needs"] = _needs(hass, match)
    if match.missing:
        data["missing"] = match.missing
    if idea.building_blocks:
        data["building_blocks"] = list(idea.building_blocks)
    if idea.spook:
        data["spook"] = list(idea.spook)

    data["popularity"] = idea.popularity_level
    data |= _sources(idea)
    data["credit"] = _credit(idea)

    # A device that counts its own maintenance knows better than a fixed
    # interval does.
    counters = (
        counters_in_house(hass)
        if about_maintenance(" ".join((idea.title, idea.what, *idea.keywords)))
        else []
    )
    if counters:
        data["own_counters"] = [describe(hass, state) for state in counters]

    data["next"] = (
        ("Tell the person the caution first. " if idea.caution else "")
        + (
            "Ask the person which of their entities are the ones under check: "
            "Spook cannot tell. "
            if match.check
            else ""
        )
        + (
            "This house has devices that count their own maintenance, see "
            "own_counters: build on those before a fixed interval, and raise "
            "a repair with repairs.create while one is due. "
            if counters
            else ""
        )
        + "Work it out with the person: which of their entities play which "
        "part, and what they would like it to do. Tell them Spook brought "
        "the idea up, and where it was seen. Then write the automation, and "
        "save it with spook__save_config once they agree: it checks and "
        "lints what it saves."
    )
    return data


def _catalogue_answer(
    hass: HomeAssistant, idea: CatalogueIdea, area_id: str | None
) -> ToolResult:
    """Return an idea of the catalogue in full, for the house or one area."""
    if area_id is not None and ar.async_get(hass).async_get_area(area_id) is None:
        return error(
            f"There is no area {area_id!r}. Leave area out for the whole house."
        )
    if area_id is not None and not fits_an_area(idea):
        return error(
            f"{idea.id} is about the whole house, not one area: leave area out."
        )
    return ToolResult(data=_inspiration(HouseLook(hass, area_id).match(idea), hass))


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Turn an idea into a draft, filled in with this house."""

    domain = DOMAIN
    name = "spook__start_idea"
    title = "Start from an idea"
    description = (
        "Get one idea from spook__list_ideas in full. Use it when someone "
        "picks an idea and wants to build it, set it up, or turn it into an "
        "automation or helper for their house; to find ideas, use "
        "spook__list_ideas. One with draft true "
        "becomes a draft automation, or the options of a helper, filled in "
        "with this house's entities. It saves nothing. Show the draft to the "
        "person first. Then save an automation with spook__save_config, "
        "which checks and lints it; make a helper with "
        "spook__create_helper. A draft comes checked the way "
        "spook__check_draft checks one: unknown and lint say what to fix "
        "before saving. It picks the entities named for the role "
        "first, and the rest by name; give entities to pick others, and area "
        "for an idea about one area. assumes says what is guessed, like "
        "'your washing machine', and named which entities say so. unsure "
        "means nothing did and the pick is by name only: ask the person "
        "which one it is, and start again with it in entities. "
        "already_covered_by, always there on a draft, lists automations of "
        "the house that already do it, also through an area, floor or label "
        "target or by what does the same job: ask the person before adding a "
        "second one. Every answer starts with icon and category to give the "
        "automation when it is saved, and looks says whether that category "
        "exists. notify says what the draft notifies with and why: the "
        "person's own notification script when there is one, else a phone. "
        "A maintenance helper idea for a device that counts its own "
        "maintenance (filter or brush time left, a maintenance needed "
        "sensor) becomes an automation that raises a repair instead, with "
        "own_counters and instead_of saying why. A helper idea "
        "comes with the current readings of what it is about. Any other idea "
        "comes with what it does and why, its building blocks, the entities "
        "of this house that could play each part, what is missing, and its "
        "source links: work it out with the person. With area, only what is "
        "in that area counts. A need with check has entities of the right "
        "kind, but only the person can tell if one is the right thing: ask. "
        "Tell the person Spook brought the idea up, and where it was seen."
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
                    "The area ID to fill the idea in for: an idea about one "
                    "area defaults to the first area that has everything, "
                    "any other idea to the whole house. An idea about the whole "
                    "house refuses one."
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
        idea_id = args["idea"].strip().lower()
        catalogue = await async_catalogue(hass)
        if (known := catalogue.ideas.get(idea_id)) is None:
            return error(
                f"There is no idea {args['idea']!r}. Find one with spook__list_ideas."
            )
        if not known.drafted:
            return _catalogue_answer(hass, known, args.get("area"))

        idea = next(idea for idea in await async_ideas(hass) if idea.id == idea_id)
        place = _place(hass, idea, args, await async_energy_names(hass))
        if isinstance(place, str):
            return error(place)

        if (counted := _own_counters(hass, idea, place)) is not None:
            return await _async_counters_answer(
                hass,
                idea,
                _about(idea, place) | _sources(known) | {"credit": _credit(known)},
                *counted,
            )

        notify = _notify(hass, idea)
        filling = Filling(
            picks=place.picks,
            pick_all=frozenset(need.role for need in idea.needs if need.pick_all),
            left_out={
                need.role: left_out_of(hass, need)
                for need in idea.needs
                if need.not_named
            },
            area_id=place.area.area_id if place.area else None,
            area_name=place.area.name if place.area else None,
            notify=notify.action,
            notify_fields=notify.fields,
        )
        data = (
            looks(hass, known.category, idea.icon, idea.kind)
            | _about(idea, place)
            | _sources(known)
            | {"credit": _credit(known)}
        )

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
            data["notify"] = notify.said
            if notify.choices:
                data["notify_choices"] = notify.choices
        data["next"] = (
            f"Show the draft to the person. Save it with spook__save_config "
            f"as kind {idea.kind} once they agree, and read what it reports "
            "back: it checks and lints what it saves." + _ask_first(data)
        )

        _add_what_the_house_has_already(hass, data, idea, place)
        await _async_add_what_the_check_finds(hass, idea.kind, data)
        return ToolResult(data=data)
