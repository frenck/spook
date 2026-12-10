"""Spook - Your homie."""

from __future__ import annotations

import re
from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.components.sensor import DOMAIN as SENSOR_DOMAIN
from homeassistant.const import ATTR_UNIT_OF_MEASUREMENT
from homeassistant.helpers import area_registry as ar
from homeassistant.helpers.llm import ToolResult

from ....house.maintenance_counters import about_maintenance, counters_in_house
from ....house.matching import describe
from ....ideas.category import ICON_NOTE, category_for
from ....ideas.finding import HouseLook, async_catalogue, fits_an_area, how_to_build
from ....ideas.naming import async_energy_names
from ....ideas.notification_scripts import (
    FALLBACK_NOTIFY,
    notification_script,
    notify_actions,
    notify_actions_of_people,
)
from ....ideas.overlap import already_covered_by, async_house_things
from ....ideas.tools import not_wanted_ids
from ....llm_tools.base import READ_ONLY, AbstractSpookTool, ToolGroup, error
from ....writing.guide import BEST_PRACTICES, async_guide

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant, State
    from homeassistant.helpers.llm import LLMContext

    from ....ideas.finding import CatalogueIdea, CatalogueMatch

# Enough entities per need to pick from, and enough sources to see where it
# comes from.
_CANDIDATES: Final = 5
_SOURCES: Final = 10

# What an idea says that tells it sends a notification.
_NOTIFIES: Final = re.compile(r"\b(notif\w*|alert\w*|remind\w*)\b", re.IGNORECASE)

# The tools to build an idea with once the person agrees, by its kind.
_BUILD_WITH: Final = {
    "automation": ["spook__check_draft", "spook__save_config"],
    "script": ["spook__check_draft", "spook__save_config"],
    "helper": ["spook__create_helper"],
    "dashboard": [
        "spook__list_dashboards",
        "spook__create_dashboard",
        "spook__save_view",
        "spook__save_card",
    ],
}

# How to write what is made, for the kinds made of triggers and conditions.
# Spook's guides for triggers and conditions say the same, at length.
PURPOSE_FIRST: Final = (
    "Build it with the triggers and conditions named after the thing, like "
    "door.opened or light.is_on, and keep the generic state and numeric_state "
    "ones for when none fits: look the names up with spook__search_catalog "
    f"rather than guess, and read {BEST_PRACTICES} for triggers and conditions."
)
_WITH_TRIGGERS: Final = frozenset({"automation", "script", "helper"})

_MAKE: Final = {
    "automation": (
        "Write the automation for this house, check it with spook__check_draft, "
        "and save it with spook__save_config once the person agrees: it checks "
        "and lints what it saves. Give it the category."
    ),
    "script": (
        "Write the script for this house, check it with spook__check_draft, and "
        "save it with spook__save_config once the person agrees: it checks and "
        "lints what it saves. Give it the category."
    ),
    "helper": (
        "Make the helper with spook__create_helper once the person agrees, and "
        "give it the category."
    ),
    "dashboard": (
        "Pick the dashboard with spook__list_dashboards, or make one with "
        "spook__create_dashboard, and add the view with spook__save_view or the "
        "cards with spook__save_card once the person agrees: both check what "
        "they save."
    ),
}


def _reading(state: State) -> str:
    """Return what a sensor says now, with its unit."""
    unit = state.attributes.get(ATTR_UNIT_OF_MEASUREMENT)
    return f"{state.state} {unit}" if unit else state.state


def _entity(hass: HomeAssistant, state: State) -> dict[str, Any]:
    """Return an entity that can play a part, with its reading for a sensor.

    What a sensor says now helps pick a level, like the power of a washing
    machine at rest.
    """
    described = dict(describe(hass, state))
    if state.domain == SENSOR_DOMAIN:
        described["reading"] = _reading(state)
    return described


def _needs(hass: HomeAssistant, match: CatalogueMatch) -> list[dict[str, Any]]:
    """Return each need of an idea, with what this house has for it."""
    needs = []
    for need in match.idea.needs:
        row: dict[str, Any] = {"what": need.what}
        if need.optional:
            row["optional"] = True

        if states := match.found.get(need.what):
            row["count"] = len(states)
            row["entities"] = [_entity(hass, state) for state in states[:_CANDIDATES]]
            if named := match.named.get(need.what):
                row["named"] = named
        elif need.what in match.set_up:
            row["set_up"] = True
        elif states := match.check.get(need.what):
            row["count"] = len(states)
            row["entities"] = [_entity(hass, state) for state in states[:_CANDIDATES]]
            row["check"] = (
                f"Spook cannot tell if one of these is {need.what}: ask the person."
            )
        else:
            row["missing"] = True
        needs.append(row)
    return needs


def _sources(idea: CatalogueIdea) -> dict[str, Any]:
    """Return where an idea was seen, the first ones when there are many."""
    data: dict[str, Any] = {
        "sources": [
            {"url": source.url, "kind": source.kind}
            for source in idea.sources[:_SOURCES]
        ]
    }
    if len(idea.sources) > _SOURCES:
        data["sources_total"] = len(idea.sources)
    return data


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
    return (
        "This idea comes from Spook's idea catalogue, gathered from the Home "
        f"Assistant community: seen in {seen} {places}, {listed}."
    )


def _notify_advice(hass: HomeAssistant, idea: CatalogueIdea) -> str | None:
    """Return how this house sends a notification, for an idea that sends one.

    Its own script first: it knows where the person's notifications go.
    """
    if idea.kind not in ("automation", "script") or not _NOTIFIES.search(
        f"{idea.title} {idea.what}"
    ):
        return None

    if (script := notification_script(hass)) is not None:
        takes = ", ".join(sorted(script.fields))
        return (
            f"This house sends its notifications through its own script, "
            f"{script.name} ({script.entity_id}), which takes {takes}: call it, "
            "so this one goes where the person's other notifications go. Only "
            "a notification that is taken back once all is well needs a phone "
            "directly: a script only sends."
        )

    phones = notify_actions(hass)
    if phones == [FALLBACK_NOTIFY]:
        return (
            "No phone has the Home Assistant companion app, so a notification "
            "goes to Home Assistant's own notifications in the sidebar, with "
            f"{FALLBACK_NOTIFY}. A phone would hear about it sooner: say so."
        )

    # Said only of a phone a person is linked to: the companion app runs on
    # a wall tablet too, and that one goes nowhere.
    follows = (
        "the first follows a person"
        if phones[0] in notify_actions_of_people(hass)
        else "none is linked to a person, so one may be a tablet on the wall"
    )
    return (
        f"This house notifies phones with {', '.join(phones[:3])}; {follows}. "
        "Ask which phones should hear about it."
    )


def _counter_advice(hass: HomeAssistant, idea: CatalogueIdea) -> list[State]:
    """Return the counters of the house that keep their own maintenance, when that matters.

    A vacuum that counts the hours its filter has left knows better than a
    reminder every 30 days.
    """
    if not about_maintenance(" ".join((idea.title, idea.what, *idea.keywords))):
        return []
    return counters_in_house(hass)


def _advice(
    hass: HomeAssistant, idea: CatalogueIdea, counters: list[State]
) -> list[str]:
    """Return what Spook knows about this house that matters for building the idea."""
    advice = []
    if counters:
        advice.append(
            "This house has devices that count their own maintenance, see "
            "own_counters: build on those before a fixed interval. A fixed "
            "interval nags while a part is fine, and is quiet while it is "
            "worn. Raise a repair with repairs.create while one is due, and "
            "remove it with repairs.remove once its counter is reset, instead "
            "of a helper."
        )
    if notify := _notify_advice(hass, idea):
        advice.append(notify)
    return advice


def _next(
    idea: CatalogueIdea,
    match: CatalogueMatch,
    data: dict[str, Any],
) -> str:
    """Return what to do with the idea, in the order it matters."""
    verb = "show" if idea.kind == "dashboard" else "do"
    return (
        (
            "The person said they do not want this idea: ask before going on. "
            if data.get("not_wanted")
            else ""
        )
        + ("Tell the person the caution first. " if idea.caution else "")
        + (
            "This house may have it already, see already_covered_by: ask the "
            "person whether they want another one. "
            if data["already_covered_by"]
            else ""
        )
        + (
            "Ask the person which of their entities are the ones under check: "
            "Spook cannot tell. "
            if match.check
            else ""
        )
        + (
            "It names cards from HACS, see hacs_note: tell the person, and ask "
            "before installing anything with spook__marketplace_install. "
            if data.get("hacs_note")
            else ""
        )
        + (
            "Before writing those cards, read their guide: "
            f"{BEST_PRACTICES} with card set to each of card_guides. "
            if data.get("card_guides")
            else ""
        )
        + "Work it out with the person: which of their entities play which "
        f"part, and what they would like it to {verb}. Tell them Spook brought "
        f"the idea up, and where it was seen. {_MAKE[idea.kind]}"
        + (f" {PURPOSE_FIRST}" if idea.kind in _WITH_TRIGGERS else "")
    )


def _about(idea: CatalogueIdea) -> dict[str, Any]:
    """Return what an idea is, whatever the house."""
    data: dict[str, Any] = {
        "idea": idea.id,
        "title": idea.title,
        "kind": idea.kind,
        "idea_category": idea.category,
        "what": idea.what,
        "why": idea.why,
    }
    if idea.caution:
        data["caution"] = idea.caution
    if idea.rooms:
        data["rooms"] = list(idea.rooms)
    return data


def _how(idea: CatalogueIdea) -> dict[str, Any]:
    """Return what an idea is made of, and how to build it today."""
    data: dict[str, Any] = {}
    if idea.building_blocks:
        data["building_blocks"] = list(idea.building_blocks)
    if idea.spook:
        data["spook"] = list(idea.spook)
    if idea.why_spook:
        data["why_spook"] = idea.why_spook
    return data | how_to_build(idea)


async def _async_card_guides(hass: HomeAssistant, idea: CatalogueIdea) -> list[str]:
    """Return the cards from HACS an idea needs that have a guide, by its ID.

    Told apart by their repository: the idea names piitaya/lovelace-mushroom,
    the guide of Mushroom links it.
    """
    if not idea.custom:
        return []

    needed = {repository.casefold() for repository in idea.custom}
    guide = await async_guide(hass)
    return sorted(
        card.id
        for card in guide.cards.values()
        if any(
            repository["url"].casefold().removeprefix("https://github.com/") in needed
            for repository in card.config["repositories"]
        )
    )


async def _async_in_full(
    hass: HomeAssistant, idea: CatalogueIdea, area_id: str | None
) -> dict[str, Any]:
    """Return all there is about an idea, with this house, or one area of it."""
    catalogue = await async_catalogue(hass)
    look = HouseLook(hass, area_id, also_called=await async_energy_names(hass))
    match = look.match(idea)

    data = _about(idea)
    if area_id is not None:
        data["area"] = area_id
    if idea.id in not_wanted_ids(hass, catalogue):
        data["not_wanted"] = True

    if guides := await _async_card_guides(hass, idea):
        data["card_guides"] = guides

    data["fit"] = match.fit
    data["needs"] = _needs(hass, match)
    if match.missing:
        data["missing"] = match.missing
    data |= _how(idea)

    counters = _counter_advice(hass, idea)
    if counters:
        data["own_counters"] = [_entity(hass, state) for state in counters]
    if advice := _advice(hass, idea, counters):
        data["advice"] = advice

    if category := category_for(hass, idea.category, idea.kind):
        data["category"] = category
        data["icon"] = ICON_NOTE

    house = await async_house_things(hass)
    data["already_covered_by"] = [
        covered.as_dict() for covered in already_covered_by(house, match)
    ]

    data["popularity"] = idea.popularity
    data["seen_in"] = len(idea.sources)
    data |= _sources(idea)
    data["credit"] = _credit(idea)
    data["build_with"] = _BUILD_WITH[idea.kind]
    data["next"] = _next(idea, match, data)
    return data


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Tell one idea in full, for this house."""

    domain = DOMAIN
    name = "spook__start_idea"
    group = ToolGroup.REPAIRS_AND_IDEAS
    icon = "mdi:lightbulb-on-outline"
    title = "Start from an idea"
    description = (
        "Get one idea from spook__list_ideas in full, for this house. Use it "
        "when someone picks an idea and wants to build it, set it up, or turn "
        "it into an automation, script, helper, dashboard, view or card; to "
        "find ideas, use spook__list_ideas. It saves nothing, and writes no "
        "automation: you write it, for this house. It says what the idea does "
        "and why, how_to_build it today, its building blocks and the Spook "
        "features it uses with why_spook, and per need the entities of this "
        "house that could play the part, with a reading for a sensor. named "
        "lists those whose name says they are the one, like a plug called "
        "washing machine. A need with check has entities of the right kind, "
        "but only the person can tell if one is the right thing: ask. "
        "missing is what the house lacks. advice is what Spook knows about "
        "this house that matters, like the script it sends notifications "
        "with, or devices that count their own maintenance (own_counters): "
        "then a repair beats a reminder. category is the one to give what is "
        "made, and whether the house has it; icon says how to find one. "
        "already_covered_by lists what in the house may do it already, with "
        "how sure: ask before making a second one. A dashboard idea names "
        "its cards; stock false means it needs what from_hacs lists: say so, "
        "and ask before installing anything. hacs_cards are cards from HACS "
        "it names next to Home Assistant's own, see hacs_note. card_guides names those cards "
        "that spook__best_practices has a guide of: read it before writing "
        "them. With area, only what is in that "
        "area counts. build_with lists the tools to build it with. Tell the "
        "person Spook brought the idea up, and where it was seen."
    )
    annotations = READ_ONLY
    # What fits names the people of the house, and where they are.
    about_people = True
    parameters = probatio.Schema(
        {
            probatio.Required(
                "idea", description="The ID of the idea, from spook__list_ideas."
            ): probatio.All(str, probatio.Length(min=1)),
            probatio.Optional(
                "area",
                description=(
                    "An area ID: only what is in that area counts. Leave it "
                    "out for the whole house. An idea about the whole house "
                    "refuses one."
                ),
            ): str,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Tell the idea in full, matched against the house."""
        catalogue = await async_catalogue(hass)
        if (idea := catalogue.find(args["idea"])) is None:
            return error(
                f"There is no idea {args['idea']!r}. Find one with spook__list_ideas."
            )

        area_id = args.get("area")
        if area_id is not None and ar.async_get(hass).async_get_area(area_id) is None:
            return error(
                f"There is no area {area_id!r}. Leave area out for the whole house."
            )
        if area_id is not None and not fits_an_area(idea):
            return error(
                f"{idea.id} is about the whole house, not one area: leave area out."
            )

        return ToolResult(data=await _async_in_full(hass, idea, area_id))
