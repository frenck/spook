"""Tests for the spook__list_categories and spook__set_category tools."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.helpers import entity_registry as er
import pytest

if TYPE_CHECKING:
    from homeassistant.helpers import category_registry as cr
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from .conftest import CallTool

_LIST = "spook__list_categories"
_SET = "spook__set_category"

_WAKE_UP = "automation.wake_up"
_GOOD_NIGHT = "automation.good_night"
_GUESTS = "input_boolean.guests"
_FEELS_LIKE = "sensor.feels_like"
_KITCHEN_LAMP = "light.kitchen"

# Lighting and Holidays.
_AUTOMATION_CATEGORIES = 2
# The toggle and the template sensor.
_ON_HELPERS_PAGE = 2


@pytest.fixture
def house(
    entity_registry: er.EntityRegistry, category_registry: cr.CategoryRegistry
) -> cr.CategoryEntry:
    """Return the Lighting category of automations, in a small house.

    Two automations, a toggle, a template sensor, which the helpers page
    lists as its integration is a helper, and a lamp, which it does not.
    """
    for domain, platform, object_id in (
        ("automation", "automation", "wake_up"),
        ("automation", "automation", "good_night"),
        ("input_boolean", "input_boolean", "guests"),
        ("sensor", "template", "feels_like"),
        ("light", "hue", "kitchen"),
    ):
        entity_registry.async_get_or_create(
            domain, platform, object_id, suggested_object_id=object_id
        )

    lighting = category_registry.async_create(
        scope="automation", name="Lighting", icon="mdi:lightbulb"
    )
    category_registry.async_create(scope="automation", name="Holidays")
    entity_registry.async_update_entity(
        _WAKE_UP, categories={"automation": lighting.category_id}
    )
    return lighting


async def test_lists_categories_per_scope(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    call: CallTool,
    house: cr.CategoryEntry,
) -> None:
    """Test each scope lists its categories, the empty ones, and the rest."""
    hass.states.async_set(_WAKE_UP, "on", {"friendly_name": "Wake up"})

    result = await call(_LIST, hass_admin_user)

    assert not result.error
    scopes = {scope["scope"]: scope for scope in result.data["scopes"]}
    assert list(scopes) == ["automation", "helpers", "scene", "script"]

    automations = scopes["automation"]
    assert [category["name"] for category in automations["categories"]] == [
        "Holidays",
        "Lighting",
    ]
    lighting = automations["categories"][1]
    assert lighting["category_id"] == house.category_id
    assert lighting["icon"] == "mdi:lightbulb"
    assert lighting["entities"] == [{"entity_id": _WAKE_UP, "name": "Wake up"}]
    assert automations["empty_categories"] == ["Holidays"]
    assert automations["uncategorized"]["total"] == 1
    assert automations["uncategorized"]["entities"][0]["entity_id"] == _GOOD_NIGHT

    # The helpers page lists the toggle and the template sensor, not the lamp.
    helpers = scopes["helpers"]["uncategorized"]
    assert {row["entity_id"] for row in helpers["entities"]} == {
        _GUESTS,
        _FEELS_LIKE,
    }


@pytest.mark.usefixtures("house")
async def test_lists_one_scope_capped(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a scope filter, and a long list saying how many more there are."""
    result = await call(_LIST, hass_admin_user, scope="helpers", limit=1)

    assert not result.error
    [helpers] = result.data["scopes"]
    assert helpers["scope"] == "helpers"
    assert helpers["categories"] == []
    assert helpers["uncategorized"]["total"] == _ON_HELPERS_PAGE
    assert len(helpers["uncategorized"]["entities"]) == 1
    assert helpers["uncategorized"]["more"] == 1


@pytest.mark.usefixtures("house")
async def test_disabled_ones_in_no_category_are_counted_apart(
    hass_admin_user: MockUser,
    call: CallTool,
    entity_registry: er.EntityRegistry,
) -> None:
    """Test a disabled entity is no work to sort: not listed as uncategorized.

    One in a category stays listed in it, disabled or not.
    """
    entity_registry.async_update_entity(
        _GOOD_NIGHT, disabled_by=er.RegistryEntryDisabler.USER
    )
    entity_registry.async_update_entity(
        _WAKE_UP, disabled_by=er.RegistryEntryDisabler.USER
    )

    result = await call(_LIST, hass_admin_user, scope="automation")

    [automations] = result.data["scopes"]
    assert automations["uncategorized"] == {"total": 0, "entities": []}
    assert automations["uncategorized_disabled"] == 1
    lighting = automations["categories"][1]
    assert lighting["entities"] == [
        {"entity_id": _WAKE_UP, "name": _WAKE_UP, "disabled": True}
    ]


async def test_finds_a_category_by_name_in_any_case(
    hass_admin_user: MockUser,
    call: CallTool,
    entity_registry: er.EntityRegistry,
    category_registry: cr.CategoryRegistry,
    house: cr.CategoryEntry,
) -> None:
    """Test a name finds the category, and nothing new is made."""
    result = await call(
        _SET, hass_admin_user, entity_ids=[_GOOD_NIGHT], category="lighting"
    )

    assert not result.error
    assert result.data["changed"] == [
        {
            "entity_id": _GOOD_NIGHT,
            "scope": "automation",
            "category": "Lighting",
            "was": None,
        }
    ]
    assert result.data["categories"][0]["created"] is False
    entry = entity_registry.async_get(_GOOD_NIGHT)
    assert entry is not None
    assert entry.categories == {"automation": house.category_id}
    assert len(list(category_registry.async_list_categories(scope="automation"))) == (
        _AUTOMATION_CATEGORIES
    )

    # Asked again, it already is.
    result = await call(
        _SET, hass_admin_user, entity_ids=[_GOOD_NIGHT], category=house.category_id
    )
    assert result.data["changed"] == []
    assert result.data["already_that_way"][0]["entity_id"] == _GOOD_NIGHT


@pytest.mark.usefixtures("house")
async def test_makes_a_missing_category_in_each_scope(
    hass_admin_user: MockUser,
    call: CallTool,
    entity_registry: er.EntityRegistry,
    category_registry: cr.CategoryRegistry,
) -> None:
    """Test an automation and a helper land in a category of their own page."""
    result = await call(
        _SET,
        hass_admin_user,
        entity_ids=[_GOOD_NIGHT, _GUESTS],
        category="Presence",
        icon="spook:pendant-lights",
        create=True,
    )

    assert not result.error
    made = {row["scope"]: row for row in result.data["categories"]}
    assert set(made) == {"automation", "helpers"}
    assert all(row["created"] for row in made.values())
    assert made["helpers"]["icon"] == "spook:pendant-lights"
    assert made["automation"]["category_id"] != made["helpers"]["category_id"]

    helpers_category = category_registry.async_get_category(
        scope="helpers", category_id=made["helpers"]["category_id"]
    )
    assert helpers_category is not None
    assert helpers_category.name == "Presence"

    good_night = entity_registry.async_get(_GOOD_NIGHT)
    guests = entity_registry.async_get(_GUESTS)
    assert good_night is not None
    assert guests is not None
    assert good_night.categories == {"automation": made["automation"]["category_id"]}
    assert guests.categories == {"helpers": made["helpers"]["category_id"]}


@pytest.mark.usefixtures("house")
async def test_an_unknown_category_is_made_only_when_asked(
    hass_admin_user: MockUser,
    call: CallTool,
    entity_registry: er.EntityRegistry,
    category_registry: cr.CategoryRegistry,
) -> None:
    """Test a name the page does not have is refused, with what it has.

    A typo in a name would otherwise be a new category nobody asked for.
    """
    result = await call(
        _SET, hass_admin_user, entity_ids=[_GOOD_NIGHT], category="Lightning"
    )

    assert not result.error
    assert result.data["changed"] == []
    [refused] = result.data["refused"]
    assert refused["entity_id"] == _GOOD_NIGHT
    assert "no category 'Lightning'" in refused["reason"]
    assert "Holidays, Lighting" in refused["reason"]
    assert "create: true" in refused["reason"]
    assert len(list(category_registry.async_list_categories(scope="automation"))) == (
        _AUTOMATION_CATEGORIES
    )
    entry = entity_registry.async_get(_GOOD_NIGHT)
    assert entry is not None
    assert entry.categories == {}


async def test_clears_the_category(
    hass_admin_user: MockUser,
    call: CallTool,
    entity_registry: er.EntityRegistry,
    house: cr.CategoryEntry,
) -> None:
    """Test no category takes an entity out, and says what it was in."""
    entity_registry.async_update_entity(
        _WAKE_UP, categories={"automation": house.category_id, "helpers": "other"}
    )

    result = await call(_SET, hass_admin_user, entity_ids=[_WAKE_UP, _GOOD_NIGHT])

    assert not result.error
    assert result.data["changed"] == [
        {
            "entity_id": _WAKE_UP,
            "scope": "automation",
            "category": None,
            "was": "Lighting",
        }
    ]
    assert [row["entity_id"] for row in result.data["already_that_way"]] == [
        _GOOD_NIGHT
    ]
    entry = entity_registry.async_get(_WAKE_UP)
    assert entry is not None
    # Only the category of its own page goes.
    assert entry.categories == {"helpers": "other"}


@pytest.mark.usefixtures("house")
async def test_a_mixed_batch_refuses_only_what_cannot(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    call: CallTool,
    entity_registry: er.EntityRegistry,
) -> None:
    """Test unknown entities and ones no page sorts are refused, the rest lands."""
    hass.states.async_set("sensor.from_yaml", "12")

    result = await call(
        _SET,
        hass_admin_user,
        entity_ids=[_FEELS_LIKE, "sensor.nope", "sensor.from_yaml", _KITCHEN_LAMP],
        category="Comfort",
        create=True,
    )

    assert not result.error
    assert [row["entity_id"] for row in result.data["changed"]] == [_FEELS_LIKE]
    refused = {row["entity_id"]: row["reason"] for row in result.data["refused"]}
    assert set(refused) == {"sensor.nope", "sensor.from_yaml", _KITCHEN_LAMP}
    assert "no such entity" in refused["sensor.nope"]
    assert "unique ID" in refused["sensor.from_yaml"]
    assert "label" in refused[_KITCHEN_LAMP]

    lamp = entity_registry.async_get(_KITCHEN_LAMP)
    assert lamp is not None
    assert lamp.categories == {}


async def test_an_id_of_another_scope_makes_nothing(
    hass_admin_user: MockUser,
    call: CallTool,
    category_registry: cr.CategoryRegistry,
    house: cr.CategoryEntry,
) -> None:
    """Test an automation category's ID for a helper is refused, not made a name."""
    result = await call(
        _SET, hass_admin_user, entity_ids=[_GUESTS], category=house.category_id
    )

    assert not result.error
    assert result.data["changed"] == []
    assert "automation page" in result.data["refused"][0]["reason"]
    assert not list(category_registry.async_list_categories(scope="helpers"))


@pytest.mark.usefixtures("house")
@pytest.mark.parametrize(
    ("args", "message"),
    [
        ({"category": " "}, "empty"),
        ({"category": "Lights", "icon": "lightbulb"}, "is not an icon"),
        ({"icon": "mdi:lightbulb"}, "no category to make"),
    ],
)
async def test_refuses_and_changes_nothing(
    hass_admin_user: MockUser,
    call: CallTool,
    category_registry: cr.CategoryRegistry,
    args: dict[str, str],
    message: str,
) -> None:
    """Test a call that cannot be done at all changes nothing."""
    result = await call(_SET, hass_admin_user, entity_ids=[_GOOD_NIGHT], **args)

    assert result.error
    assert message in result.data["error"]
    assert not list(category_registry.async_list_categories(scope="helpers"))
    assert len(list(category_registry.async_list_categories(scope="automation"))) == (
        _AUTOMATION_CATEGORIES
    )


@pytest.mark.usefixtures("house")
async def test_only_an_administrator_sorts(
    call: CallTool, hass_read_only_user: MockUser
) -> None:
    """Test a user who is not an administrator changes nothing."""
    result = await call(
        _SET, hass_read_only_user, entity_ids=[_GOOD_NIGHT], category="X"
    )

    assert result.error
    assert "administrators" in result.data["error"]


async def test_the_guide_sends_an_assistant_here(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test the organizing topic is served, and names both tools."""
    result = await call("spook__best_practices", hass_admin_user, topic="organizing")

    assert not result.error
    assert result.data["topic"] == "organizing"
    assert {_LIST, _SET, "spook__search_icons"} <= set(result.data["tools"])
    assert "naming" in result.data["see_also"]
