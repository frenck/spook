"""Tests for the ideas of the catalogue in spook__list_ideas and spook__start_idea.

The hundreds of ideas gathered from the Home Assistant community: found by
what people ask, scored by how well they fit the house, and told in full
with where they were seen. What Spook knows about the house is tested in
`test_ideas`.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import itertools
from typing import TYPE_CHECKING, Any

from homeassistant.setup import async_setup_component

from custom_components.spook.ideas.finding import async_catalogue
import pytest

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import area_registry as ar, entity_registry as er

    from tests.ectoplasms.homeassistant.tools.conftest import CallTool

_LIST = "spook__list_ideas"
_START = "spook__start_idea"

# A robot vacuum idea that needs nothing but the vacuum.
_VACUUM_IDEA = "vacuum_stuck_or_in_error"

# An idea about the whole house: nothing it needs is in a room.
_WHOLE_HOUSE_IDEA = "update_available"

# An idea that takes the weather, which is in no area.
_RAIN_IDEA = "rain_alert"

# An idea whose sensor Home Assistant cannot tell from any other.
_GLUCOSE_IDEA = "glucose_insulin_pump_readings"

# A dashboard idea made with cards from HACS.
_POPUPS = "room_pop_ups_phone_dashboard"


@pytest.fixture(autouse=True)
async def notifications(hass: HomeAssistant) -> None:
    """Set up what every house has: the notifications in the sidebar."""
    assert await async_setup_component(hass, "persistent_notification", {})


def _ids(result: Any) -> list[str]:
    """Return the IDs of the ideas of a list, in order."""
    assert not result.error, result.data
    return [row["id"] for row in result.data["ideas"]]


async def test_a_query_finds_ideas_of_the_catalogue(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a question finds the idea people mean, said as an idea of the catalogue."""
    result = await call(
        _LIST, hass_admin_user, query=["I forgot to close the garage", "garage open"]
    )

    row = result.data["ideas"][0]
    assert row["id"] == "garage_door_left_open"
    assert row["category"] == "security"
    assert row["fit"] == "none"
    assert row["missing"]
    assert row["seen_in"] > 1
    assert 0 <= row["popularity"] <= 100  # noqa: PLR2004
    assert row["score_why"].startswith("match 100, fit none (0), popularity ")
    # Where it was seen is for the details, not for every row.
    assert "sources" not in row
    assert result.data["credit"]


async def test_a_query_takes_one_phrasing_as_text(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a single phrasing does not have to be a list."""
    result = await call(_LIST, hass_admin_user, query="wasmachine klaar")

    assert _ids(result)[0] == "appliance_done"


async def test_a_query_without_words_is_refused(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a query of nothing but punctuation is told, not searched."""
    result = await call(_LIST, hass_admin_user, query="?!")

    assert result.error
    assert "no words" in result.data["error"]


async def test_a_query_that_finds_nothing_says_so(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a question nothing answers gets a hint, not an empty list alone."""
    result = await call(_LIST, hass_admin_user, query="zxqv wbrtk")

    assert result.data["ideas"] == []
    assert "other words" in result.data["hint"]
    assert result.data["credit"]


async def test_a_category_narrows_the_ideas(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test only ideas of the category asked for come back."""
    result = await call(
        _LIST, hass_admin_user, query="reminder", category="garden", limit=50
    )

    assert result.data["ideas"]
    assert {row["category"] for row in result.data["ideas"]} == {"garden"}


async def test_a_house_with_a_vacuum_ranks_vacuum_ideas_higher(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test what fits the house comes before what does not, for the same question."""
    query = ["robot vacuum", "doorbell", "garden watering"]

    without = _ids(await call(_LIST, hass_admin_user, query=query, limit=50))
    hass.states.async_set("vacuum.robot", "docked", {"friendly_name": "Robot"})
    with_vacuum = await call(_LIST, hass_admin_user, query=query, limit=50)

    rows = {row["id"]: row for row in with_vacuum.data["ideas"]}
    assert rows[_VACUUM_IDEA]["fit"] == "full"
    assert rows[_VACUUM_IDEA]["found"] == {
        "vacuum": {"count": 1, "examples": ["vacuum.robot"]}
    }
    assert _ids(with_vacuum).index(_VACUUM_IDEA) < without.index(_VACUUM_IDEA)


async def test_without_a_query_the_full_fits_come_by_score(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a house hears what fits it in full, best first.

    Without a question, the score is the fit and the popularity.
    """
    hass.states.async_set("vacuum.robot", "docked", {"friendly_name": "Robot"})

    result = await call(_LIST, hass_admin_user, limit=50)

    rows = result.data["ideas"]
    assert {row["fit"] for row in rows} == {"full"}
    assert _VACUUM_IDEA in _ids(result)
    assert "vacuum_maintenance" in _ids(result)

    scores = [row["score"] for row in rows]
    assert scores == sorted(scores, reverse=True)
    for row in rows:
        assert row["score"] == round(0.6 * 100 + 0.4 * row["popularity"])

    # The same score is no alphabetical accident: the more popular first,
    # by its decimal, then the one seen in more places.
    for before, after in itertools.pairwise(rows):
        if before["score"] == after["score"]:
            assert (before["popularity"], before["seen_in"]) >= (
                after["popularity"],
                after["seen_in"],
            )


async def test_limit_caps_the_list(hass_admin_user: MockUser, call: CallTool) -> None:
    """Test a search reads in pages, and says how to read on."""
    result = await call(_LIST, hass_admin_user, query="light", limit=3)

    assert len(result.data["ideas"]) == 3  # noqa: PLR2004
    assert result.data["total"] > 3  # noqa: PLR2004
    assert "offset 3" in result.data["next"]


async def test_start_idea_tells_an_idea_of_the_catalogue_in_full(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test the details of an idea: what, why, the house, and where it was seen."""
    hass.states.async_set("vacuum.robot", "docked", {"friendly_name": "Robot"})

    result = await call(_START, hass_admin_user, idea=_VACUUM_IDEA)

    assert not result.error, result.data
    data = result.data
    assert data["idea"] == _VACUUM_IDEA
    assert data["what"]
    assert data["why"]
    assert data["fit"] == "full"
    assert data["needs"][0]["entities"][0]["entity_id"] == "vacuum.robot"
    assert data["sources"][0]["url"].startswith("https://")
    assert "catalogue" in data["credit"]
    assert "spook__save_config" in data["next"]
    assert "Spook brought the idea up" in data["next"]


async def test_start_idea_says_what_is_missing(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an idea the house has nothing for says so, need by need."""
    result = await call(_START, hass_admin_user, idea=_VACUUM_IDEA)

    assert result.data["fit"] == "none"
    assert result.data["needs"][0]["missing"] is True
    assert result.data["missing"]


async def test_start_idea_says_the_caution_first(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an idea about gas comes with what to watch out for."""
    result = await call(_START, hass_admin_user, idea="gas_leak_alert")

    assert "certified" in result.data["caution"]
    assert result.data["next"].startswith("Tell the person the caution first.")


async def test_a_former_drafted_idea_is_an_idea_like_any_other(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an idea Spook once drafted says where it was seen, and drafts nothing."""
    hass.states.async_set("vacuum.robot", "docked", {"friendly_name": "Robot"})

    result = await call(_START, hass_admin_user, idea="vacuum_maintenance")

    assert not result.error, result.data
    assert result.data["sources"]
    assert "catalogue" in result.data["credit"]
    assert "draft" not in result.data
    assert "options" not in result.data


@pytest.mark.parametrize(
    ("tool", "args"),
    [
        (_LIST, {}),
        (_LIST, {"query": "vacuum"}),
        (_LIST, {"query": "vacuum", "offset": 400}),
        (_LIST, {"fit": "partial"}),
        (_START, {"idea": _VACUUM_IDEA}),
        (_START, {"idea": "vacuum_maintenance"}),
    ],
)
async def test_every_answer_gives_credit(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    call: CallTool,
    tool: str,
    args: dict[str, Any],
) -> None:
    """Test every answer says the ideas are brought up by Spook."""
    hass.states.async_set("vacuum.robot", "docked", {"friendly_name": "Robot"})

    result = await call(tool, hass_admin_user, **args)

    assert not result.error, result.data
    assert "Spook" in result.data["credit"]


async def test_ideas_of_the_catalogue_tell_nothing_without_a_user(
    hass: HomeAssistant, call: CallTool
) -> None:
    """Test a search or the details without a user hear nothing about the house."""
    hass.states.async_set("person.frenck", "home", {"friendly_name": "Frenck"})

    for name, args in (
        (_LIST, {"query": "who is home"}),
        (_START, {"idea": "arrival_notifications"}),
    ):
        result = await call(name, None, **args)

        assert result.error
        assert set(result.data) == {"error"}
        assert "person." not in str(result.data)


async def test_an_unrelated_sensor_is_no_glucose_monitor(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a need Home Assistant cannot tell apart is checked, never found.

    Any sensor could be a glucose monitor to Home Assistant. Spook says it
    has sensors, but only the person can tell if one of them is the one.
    """
    hass.states.async_set("sensor.outdoor", "12", {"friendly_name": "Outdoor"})

    result = await call(_LIST, hass_admin_user, query="glucose", fit="any")

    row = next(row for row in result.data["ideas"] if row["id"] == _GLUCOSE_IDEA)
    assert row["fit"] == "check"
    assert "found" not in row
    assert row["check"] == {
        "sensor, glucose level": {"count": 1, "examples": ["sensor.outdoor"]}
    }
    assert "ask the person" in row["check_note"]

    # What fits this house in full leaves it out.
    full = await call(_LIST, hass_admin_user, limit=50)
    assert _GLUCOSE_IDEA not in _ids(full)

    details = await call(_START, hass_admin_user, idea=_GLUCOSE_IDEA)
    assert details.data["fit"] == "check"
    need = details.data["needs"][0]
    assert need["entities"][0]["entity_id"] == "sensor.outdoor"
    assert "ask the person" in need["check"]
    assert "Spook cannot tell" in details.data["next"]


async def test_one_of_the_alternatives_is_enough(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a garage door sensor fits, without a garage door opener too."""
    hass.states.async_set(
        "binary_sensor.garage",
        "off",
        {"friendly_name": "Garage", "device_class": "garage_door"},
    )

    result = await call(_START, hass_admin_user, idea="garage_door_left_open")

    assert result.data["fit"] == "full"
    assert "missing" not in result.data
    entities = result.data["needs"][0]["entities"]
    assert entities[0]["entity_id"] == "binary_sensor.garage"


async def test_start_idea_looks_in_the_area_asked_for(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    call: CallTool,
    area_registry: ar.AreaRegistry,
    entity_registry: er.EntityRegistry,
) -> None:
    """Test an area narrows what counts, and fit and missing agree with it."""
    kitchen = area_registry.async_create("Kitchen")
    attic = area_registry.async_create("Attic")
    entity_registry.async_get_or_create(
        "vacuum", "test", "robot", suggested_object_id="robot"
    )
    entity_registry.async_update_entity("vacuum.robot", area_id=kitchen.id)
    hass.states.async_set("vacuum.robot", "docked", {"friendly_name": "Robot"})

    in_kitchen = await call(_START, hass_admin_user, idea=_VACUUM_IDEA, area=kitchen.id)
    in_attic = await call(_START, hass_admin_user, idea=_VACUUM_IDEA, area=attic.id)

    assert in_kitchen.data["fit"] == "full"
    entities = in_kitchen.data["needs"][0]["entities"]
    assert entities[0]["entity_id"] == "vacuum.robot"
    assert in_attic.data["fit"] == "none"
    assert in_attic.data["needs"][0]["missing"] is True
    assert in_attic.data["missing"]


async def test_start_idea_refuses_an_area_there_is_not(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an unknown area is told, not quietly read as an empty one."""
    result = await call(_START, hass_admin_user, idea=_VACUUM_IDEA, area="mars")

    assert result.error
    assert "no area 'mars'" in result.data["error"]


async def test_start_idea_refuses_an_area_for_the_whole_house(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    call: CallTool,
    area_registry: ar.AreaRegistry,
) -> None:
    """Test an idea of the catalogue that cannot be about one area refuses one.

    An update waiting is no thing of the kitchen: with an area, the answer
    would look scoped to it and be about the whole house anyway.
    """
    kitchen = area_registry.async_create("Kitchen")
    hass.states.async_set("update.router", "on", {"friendly_name": "Router"})

    result = await call(
        _START, hass_admin_user, idea=_WHOLE_HOUSE_IDEA, area=kitchen.id
    )
    whole_house = await call(_START, hass_admin_user, idea=_WHOLE_HOUSE_IDEA)

    assert result.error
    assert "about the whole house" in result.data["error"]
    assert not whole_house.error
    assert whole_house.data["fit"] != "none"


async def test_a_need_of_the_whole_house_counts_in_any_area(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    call: CallTool,
    area_registry: ar.AreaRegistry,
) -> None:
    """Test a person or the weather counts in an area, though in none of them."""
    kitchen = area_registry.async_create("Kitchen")
    hass.states.async_set("weather.home", "rainy", {"friendly_name": "Home"})

    result = await call(_START, hass_admin_user, idea=_RAIN_IDEA, area=kitchen.id)

    assert not result.error, result.data
    rain = next(
        need for need in result.data["needs"] if need["what"].startswith("rain")
    )
    assert rain["entities"][0]["entity_id"] == "weather.home"


async def test_a_row_names_one_source(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test each row has one place to name, and the details have them all."""
    result = await call(_LIST, hass_admin_user, query="garage door left open")

    row = result.data["ideas"][0]
    details = await call(_START, hass_admin_user, idea=row["id"])
    assert row["source"] == details.data["sources"][0]["url"]
    assert row["seen_in"] > 10  # noqa: PLR2004
    assert len(details.data["sources"]) == 10  # noqa: PLR2004
    assert "the first 10 are in sources" in details.data["credit"]


async def test_an_integration_without_entities_counts_once_set_up(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test MQTT is no given: it counts once it is set up."""
    before = await call(_START, hass_admin_user, idea="led_matrix_messages")
    hass.config.components.add("mqtt")
    after = await call(_START, hass_admin_user, idea="led_matrix_messages")

    assert before.data["fit"] == "none"
    assert after.data["fit"] == "full"
    assert after.data["needs"][0]["set_up"] is True


async def test_a_kind_narrows_to_dashboards(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test dashboards come back with what they need from HACS.

    How to build one, and its cards, is in spook__start_idea.
    """
    result = await call(_LIST, hass_admin_user, kind="dashboard", fit="any", limit=50)

    rows = {row["id"]: row for row in result.data["ideas"]}
    assert rows
    assert {row["kind"] for row in rows.values()} == {"dashboard"}
    assert result.data["credit"]

    tablet = await _dashboard(hass_admin_user, call, "wall tablet overview")
    tablet = tablet["home_overview_on_a_wall_tablet"]
    assert "how_to_build" not in tablet
    assert "cards" not in tablet
    assert "from_hacs" not in tablet

    popups = await _dashboard(hass_admin_user, call, "room pop-ups on the phone")
    popups = popups[_POPUPS]
    assert popups["from_hacs"] == ["Clooos/Bubble-Card"]

    data = (await call(_START, hass_admin_user, idea=_POPUPS)).data
    assert data["stock"] is False
    assert "HACS" in data["hacs_note"]
    # Spook has a guide of Bubble Card: the agent reads it before writing one.
    assert data["card_guides"] == ["bubble_card"]
    assert "spook__best_practices with card" in data["next"]
    assert (
        "tile card"
        in (
            await call(_START, hass_admin_user, idea="home_overview_on_a_wall_tablet")
        ).data["cards"]
    )


async def _dashboard(
    user: MockUser, call: CallTool, query: str
) -> dict[str, dict[str, Any]]:
    """Return the dashboard ideas a search finds, by ID."""
    result = await call(_LIST, user, query=query, kind="dashboard", fit="any")
    return {row["id"]: row for row in result.data["ideas"]}


async def test_an_automation_of_the_first_round_says_how_and_claims_no_hacs(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an idea of the first round says how to build it, and nothing on HACS.

    Its research said nothing on how: builds.yaml does, with Home
    Assistant's trigger of the door and Spook's turn on for action.
    """
    result = await call(_START, hass_admin_user, idea="air_freshener_with_use")

    assert not result.error, result.data
    assert "door opened trigger" in result.data["how_to_build"]
    assert "switch.turn_on_for" in result.data["spook"]
    assert "stock" not in result.data
    assert "from_hacs" not in result.data


async def test_a_room_narrows_to_ideas_tagged_for_it(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test only ideas the research tagged for the room come back.

    A row leaves the rooms out, to stay small: the catalogue has them.
    """
    result = await call(
        _LIST, hass_admin_user, room="hallway", fit="any", query="wall tablet", limit=50
    )

    assert {
        "home_overview_on_a_wall_tablet",
        "wall_tablet_without_sidebar",
    } <= {row["id"] for row in result.data["ideas"]}
    catalogue = await async_catalogue(hass)
    assert all(
        "hallway" in catalogue.ideas[row["id"]].rooms for row in result.data["ideas"]
    )


async def test_a_dashboard_idea_in_full(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a dashboard idea is told as one: no automation category, made with views."""
    result = await call(_START, hass_admin_user, idea="home_overview_on_a_wall_tablet")

    assert not result.error, result.data
    assert result.data["kind"] == "dashboard"
    assert result.data["how_to_build"]
    assert result.data["stock"] is True
    assert "looks" not in result.data
    assert "spook__save_view" in result.data["next"]
    assert "HACS" not in result.data["next"]
    assert result.data["credit"]

    hacs = await call(_START, hass_admin_user, idea="wall_tablet_without_sidebar")
    assert hacs.data["from_hacs"] == ["NemesisRE/kiosk-mode"]
    assert "ask before installing" in hacs.data["next"]

    # Stock, with a custom card named as the other way: said, and asked.
    rain = await call(_START, hass_admin_user, idea="rain_in_the_next_two_hours_graph")
    assert rain.data["stock"] is True
    assert rain.data["hacs_cards"] == ["neerslag-card", "apexcharts-card"]
    assert "ask before installing" in rain.data["next"]
