"""A benchmark of how Spook finds an idea for a home, by what people ask.

People do not ask for an idea by its title. They say what bothers them:
"I keep coming home to a cold house", "we missed the garbage truck again",
"wasmachine klaar". Each question below is one a person asks, in English,
Dutch or German, with at most two ideas that answer it. One of those has to
come in the first five, in a house that has none of what they need, so only
the words and the popularity count.

No question is a title, or lifted from one: a test that asks for an idea by
its own name proves nothing about how people ask. When a question fails,
the search or the words of the catalogue get better, never the question.
"""

from __future__ import annotations

from dataclasses import dataclass
from functools import cache

import pytest

from custom_components.spook.ideas.finding import (
    Catalogue,
    CatalogueIdea,
    CatalogueMatch,
    load_catalogue,
)
from custom_components.spook.ideas.overlap import HouseThings
from custom_components.spook.ideas.tools import _best_first, _candidate, _strengths

_WITHIN = 5


@dataclass(frozen=True, slots=True)
class Case:
    """A question, in a few phrasings, and the ideas that answer it."""

    queries: tuple[str, ...]
    expected: tuple[str, ...]


def _case(queries: str | list[str], *expected: str) -> Case:
    """Return a question of the benchmark."""
    return Case(
        (queries,) if isinstance(queries, str) else tuple(queries), tuple(expected)
    )


CASES = (
    # Energy.
    _case(
        ["my power bill keeps going up", "lower my energy bill"],
        "run_in_cheap_hours",
        "standby_killer",
    ),
    _case("use cheap power for the dishwasher", "run_in_cheap_hours"),
    _case(
        "the car should only charge when the sun is shining",
        "ev_charging_on_solar",
        "run_on_solar_surplus",
    ),
    _case(
        "my phone battery wears out from charging all night",
        "stop_charging_when_full",
    ),
    # Appliances.
    _case("know when the laundry is done", "appliance_done"),
    _case(
        "I always forget the wet clothes in the washer",
        "appliance_done",
        "laundry_not_emptied",
    ),
    _case("wasmachine klaar", "appliance_done"),
    _case("Waschmaschine fertig", "appliance_done"),
    _case("robot vacuum when I am away", "vacuum_when_away"),
    _case("somebody left the fridge open again", "fridge_door_open"),
    _case(
        "the ice cream melted because the freezer broke",
        "fridge_temperature_alarm",
    ),
    _case("coffee ready when I wake up", "coffee_ready_in_the_morning"),
    # Kids and pets.
    _case("the kids never go to bed on time", "kids_bedtime"),
    _case("children going to bed", "kids_bedtime"),
    _case("bedtijd kinderen", "kids_bedtime"),
    _case("keep the dog safe", "pets_home_alone_mode", "pet_at_the_door"),
    _case("the dog is barking at the back door to come in", "pet_at_the_door"),
    _case("feed the cat", "pet_feeding_reminder"),
    _case("the cat box stinks", "litter_box_cleaning"),
    # Garden and water.
    _case("garden watering", "irrigation_by_weather"),
    _case("water the lawn only when it does not rain", "irrigation_by_weather"),
    _case("tuin besproeien", "irrigation_by_weather"),
    _case("my houseplants keep dying", "plants_need_water"),
    _case("cover the plants before it freezes tonight", "frost_warning"),
    _case(
        "water under the washing machine",
        "leak_alert",
        "shut_off_water_on_leak",
    ),
    _case("lekkage", "leak_alert", "shut_off_water_on_leak"),
    # Security.
    _case("I forgot to close the garage", "garage_door_left_open"),
    _case("the garage was open all night", "garage_door_left_open"),
    _case("Garagentor offen vergessen", "garage_door_left_open"),
    _case(
        "I never hear somebody at the door when I am in the garden",
        "doorbell_notification",
    ),
    _case("I keep missing the courier with my parcels", "package_delivered"),
    _case("mail in the mailbox", "mail_delivered"),
    _case("what should the house do when there is a fire", "smoke_co_response"),
    _case(
        "we always forget to set the alarm when we go out",
        "arm_when_everyone_leaves",
    ),
    _case("did I lock the front door before bed", "nightly_lockdown", "auto_lock"),
    _case("fake presence while on vacation", "presence_simulation"),
    # Lighting and presence.
    _case("turn off the lights when nobody is home", "everyone_left"),
    _case(
        "the kids leave the lights on in every room",
        "lights_off_when_empty",
        "everyone_left",
    ),
    _case(
        "I fumble for the switch in the dark hallway",
        "motion_light",
        "night_path_light",
    ),
    _case("waking up in the dark winter mornings is hard", "sunrise_wake_up_light"),
    _case("christmas lights", "christmas_tree_plug", "holiday_light_colours"),
    _case(
        "the carport light stays on all night",
        "light_left_on_too_long",
        "outdoor_lights_at_dusk",
    ),
    # Climate.
    _case(
        "I keep coming home to a cold house",
        "preheat_on_the_way_home",
        "away_heating",
    ),
    _case("heating the street through an open window", "window_open_heating"),
    _case(
        "the radiator runs while the bedroom window is open",
        "window_open_heating",
    ),
    _case("mould in the bathroom", "mould_risk_warning", "humid_room_fan"),
    _case("bathroom fan after a shower", "humid_room_fan", "shower_mode"),
    _case("close the blinds when it is sunny", "shade_against_the_sun"),
    _case("rolluiken zon", "shade_against_the_sun"),
    # Routines, notifications and health.
    _case(
        "start the day with the lights, the news and coffee",
        "good_morning_routine",
    ),
    _case("we missed the garbage truck again", "bin_day_reminder"),
    _case("afval ophalen", "bin_day_reminder"),
    _case("grandma forgets her pills", "medication_reminder"),
    _case("elderly parent living alone", "no_activity_check_in"),
    # Maintenance.
    _case("a sensor died because its battery ran out", "low_battery_digest"),
    _case("my temperature sensor quietly stopped updating", "sensor_fell_silent"),
    _case("a smart plug drops off the network", "device_offline"),
    _case("I lost my whole configuration when the SD card died", "nightly_backup"),
    _case("I never know when there is a new version", "update_available"),
    _case("the wifi stopped working and nobody noticed", "internet_down"),
    # Vehicles.
    _case("is the electric car full yet", "car_charging_done"),
)


@cache
def _catalogue() -> Catalogue:
    """Return the catalogue, read once for every question."""
    return load_catalogue()


def _empty_house(idea: CatalogueIdea) -> CatalogueMatch:
    """Return how an idea fits a house that has none of what it needs.

    An idea that needs nothing fits any house, the way the tool sees it.
    """
    needed = [need.what for need in idea.needs if not need.optional]
    return CatalogueMatch(
        idea, "none" if needed else "nothing_needed", {}, [], {}, needed
    )


def _top(queries: tuple[str, ...]) -> list[str]:
    """Return the IDs of the best ideas for the phrasings, as the tool ranks them.

    With the tool's own strength, score and order, in a house that has
    nothing they need, so the benchmark cannot drift from what the tool does.
    """
    house = HouseThings()
    candidates = [
        _candidate(idea, _empty_house(idea), house, strength, not_wanted=False)
        for idea, strength in _strengths(_catalogue().search(queries), asked=True)
    ]
    candidates.sort(key=_best_first)
    return [candidate.idea.id for candidate in candidates[:_WITHIN]]


def test_there_are_enough_questions() -> None:
    """Test the benchmark asks enough to mean something, about ideas there are.

    At most two answers a question: with more, nearly anything passes.
    """
    assert len(CASES) >= 40  # noqa: PLR2004
    for case in CASES:
        assert 1 <= len(case.expected) <= 2, case.queries  # noqa: PLR2004
        for idea_id in case.expected:
            assert idea_id in _catalogue().ideas, idea_id


@pytest.mark.parametrize("case", CASES, ids=lambda case: case.queries[0])
def test_the_idea_people_mean_comes_in_the_first_five(case: Case) -> None:
    """Test a question finds an idea that answers it, high enough to be seen."""
    top = _top(case.queries)

    assert set(case.expected) & set(top), top
