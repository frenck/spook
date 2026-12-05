"""Tests for the ideas of the catalogue in spook__list_ideas and spook__start_idea.

The drafted ideas are tested in `test_ideas`. These are the hundreds of
ideas gathered from the Home Assistant community: found by what people ask,
ranked by how well they fit the house, and told in full with where they
were seen.
"""

# pylint: disable=redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.setup import async_setup_component

import pytest

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import area_registry as ar, entity_registry as er

    from tests.ectoplasms.homeassistant.tools.conftest import CallTool

_LIST = "spook__list_ideas"
_START = "spook__start_idea"

# A robot vacuum idea of the catalogue, not one Spook drafts.
_VACUUM_IDEA = "vacuum_stuck_or_in_error"

# An idea about the whole house: nothing it needs is in a room.
_WHOLE_HOUSE_IDEA = "update_available"

# An idea that takes the weather, which is in no area.
_RAIN_IDEA = "rain_alert"

# An idea whose sensor Home Assistant cannot tell from any other.
_GLUCOSE_IDEA = "glucose_or_insulin_pump_readings_with_alerts"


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
    assert row["draft"] is False
    assert row["category"] == "security"
    assert row["fit"] == "none"
    assert row["missing"]
    assert row["seen_in"] > 1
    assert row["popularity"] in ("low", "medium", "high")
    # Where it was seen is for the details, not for every row.
    assert "sources" not in row
    assert result.data["credit"]


async def test_a_query_takes_one_phrasing_as_text(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a single phrasing does not have to be a list."""
    result = await call(_LIST, hass_admin_user, query="wasmachine klaar")

    assert _ids(result)[0] == "appliance_done"
    assert result.data["ideas"][0]["draft"] is True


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


async def test_without_a_query_the_full_fits_come_by_popularity(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a house hears what fits it in full, drafted ideas first."""
    hass.states.async_set("vacuum.robot", "docked", {"friendly_name": "Robot"})

    result = await call(_LIST, hass_admin_user, limit=50)

    rows = result.data["ideas"]
    assert {row["fit"] for row in rows} == {"full"}
    assert rows[0]["id"] == "vacuum_maintenance"
    assert rows[0]["draft"] is True
    assert _VACUUM_IDEA in _ids(result)

    inspiration = [row for row in rows if not row["draft"]]
    order = {"high": 0, "medium": 1, "low": 2}
    levels = [order[row["popularity"]] for row in inspiration]
    assert levels == sorted(levels)


async def test_draft_lists_only_what_spook_drafts(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test draft leaves out the ideas that are inspiration only."""
    hass.states.async_set("vacuum.robot", "docked", {"friendly_name": "Robot"})

    result = await call(_LIST, hass_admin_user, query="vacuum", draft=True)

    assert result.data["ideas"]
    assert {row["draft"] for row in result.data["ideas"]} == {True}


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
    assert data["draft"] is False
    assert data["what"]
    assert data["why"]
    assert data["fit"] == "full"
    assert data["needs"][0]["entities"][0]["entity_id"] == "vacuum.robot"
    assert data["sources"][0]["url"].startswith("https://")
    assert "catalogue" in data["credit"]
    assert "spook__save_config" in data["next"]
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


async def test_start_idea_gives_a_drafted_idea_its_sources(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a drafted idea says where else it was seen, next to its draft."""
    hass.states.async_set("vacuum.robot", "docked", {"friendly_name": "Robot"})

    result = await call(_START, hass_admin_user, idea="vacuum_maintenance")

    assert not result.error, result.data
    assert result.data["options"]
    assert result.data["sources"]
    assert "drafted by Spook" in result.data["credit"]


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
