"""Tests for the tools about dashboards.

A house with Home Assistant's own dashboards: two stored ones, one drawn by
a strategy, and one from YAML, with a few resources for custom cards.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import json
from typing import TYPE_CHECKING, Any

from homeassistant.core import Context
from homeassistant.helpers.llm import LLMContext, ToolInput
from homeassistant.setup import async_setup_component

from custom_components.spook import dashboard_writing, llm as spook_llm, llm_tools
from custom_components.spook.ectoplasms.lovelace.tools import (
    dashboard_problems as dashboard_problems_tool,
)
from custom_components.spook.const import DOMAIN
from custom_components.spook.dashboard_tools import fingerprint
from custom_components.spook.ectoplasms.lovelace.repairs.unknown_entity_references import (
    SpookRepair as UnknownEntitiesRepair,
)
import probatio
import pytest

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import ToolResult

_LIST = "spook__list_dashboards"
_GET = "spook__get_dashboard"
_PROBLEMS = "spook__dashboard_problems"
_RESOURCES = "spook__list_resources"
_SAVE_CARD = "spook__save_card"
_SAVE_VIEW = "spook__save_view"

_KITCHEN = "dashboard-kitchen"

_LIGHT = {"type": "tile", "entity": "light.kitchen"}
_MARKDOWN = {
    "type": "markdown",
    "title": "{{ states('sensor.secret') }}",
    "content": "The code is {{ states('input_text.alarm_code') }}",
}
_STACK = {"type": "vertical-stack", "cards": [{"type": "tile", "entity": "light.hall"}]}
_HEADING = {"type": "heading", "heading": "Cooking"}
_SECTION = {"type": "grid", "cards": [_HEADING]}


def _kitchen() -> dict[str, Any]:
    """Return the kitchen dashboard: a masonry view and a sections view."""
    return {
        "title": "Kitchen",
        "views": [
            {
                "path": "home",
                "title": "Home",
                "icon": "mdi:home",
                "cards": [_LIGHT, _MARKDOWN, _STACK],
            },
            {
                "path": "cooking",
                "title": "Cooking",
                "type": "sections",
                "sections": [_SECTION],
            },
        ],
    }


async def _call(
    hass: HomeAssistant, name: str, user: MockUser | None, **tool_args: Any
) -> ToolResult:
    """Call one of Spook's tools the way Home Assistant would."""
    context = LLMContext(
        platform="test",
        context=None if user is None else Context(user_id=user.id),
        language="en",
        assistant="conversation",
        device_id=None,
    )
    offered = spook_llm.async_get_tools(hass, context, spook_llm.LLM_API_HOME_ASSISTANT)
    assert offered is not None
    tool = next(tool for tool in offered.tools if tool.name == name)
    return await tool.async_call(
        hass, ToolInput(tool_name=name, tool_args=tool_args), context
    )


def _stored(key: str, data: dict[str, Any]) -> dict[str, Any]:
    """Return a file in `.storage`, the way Home Assistant writes one."""
    return {"version": 1, "minor_version": 1, "key": key, "data": data}


def _dashboard_entry(name: str, title: str) -> dict[str, Any]:
    """Return a stored dashboard, the way the dashboards page makes one."""
    return {
        "id": name,
        "url_path": f"dashboard-{name}",
        "title": title,
        "mode": "storage",
        "show_in_sidebar": True,
        "require_admin": False,
    }


@pytest.fixture(autouse=True)
async def house(hass: HomeAssistant, hass_storage: dict[str, Any]) -> None:
    """Set up Lovelace with its dashboards and resources, and Spook's tools."""
    assert await async_setup_component(hass, "homeassistant", {})
    hass_storage["lovelace_dashboards"] = _stored(
        "lovelace_dashboards",
        {
            "items": [
                _dashboard_entry("kitchen", "Kitchen"),
                _dashboard_entry("map", "Map"),
            ]
        },
    )
    hass_storage["lovelace.kitchen"] = _stored(
        "lovelace.kitchen", {"config": _kitchen()}
    )
    hass_storage["lovelace.map"] = _stored(
        "lovelace.map", {"config": {"strategy": {"type": "map"}}}
    )
    hass_storage["lovelace_resources"] = _stored(
        "lovelace_resources",
        {
            "items": [
                {
                    "id": "button",
                    "type": "module",
                    "url": "/hacsfiles/button-card/button-card.js",
                },
                {"id": "old", "type": "module", "url": "/local/clock.js?v=1"},
                {"id": "new", "type": "module", "url": "/local/clock.js?v=2"},
            ]
        },
    )
    assert await async_setup_component(
        hass,
        "lovelace",
        {
            "lovelace": {
                "dashboards": {
                    "dashboard-yaml": {
                        "mode": "yaml",
                        "filename": "dashboard_yaml.yaml",
                        "title": "From YAML",
                        "show_in_sidebar": True,
                        "require_admin": False,
                    }
                }
            }
        },
    )
    await hass.async_block_till_done()

    hass.states.async_set("light.kitchen", "on")
    hass.states.async_set("light.hall", "off")

    hass.config.components.add(DOMAIN)
    await llm_tools.async_setup_spook_tools(hass)


async def _saved(hass: HomeAssistant, url_path: str = _KITCHEN) -> dict[str, Any]:
    """Return the configuration Home Assistant holds for a dashboard now."""
    config: dict[str, Any] = (
        await hass.data["lovelace"].dashboards[url_path].async_load(force=False)
    )
    return config


def test_annotations_and_schemas(hass: HomeAssistant) -> None:
    """Test what reads says so, what writes says what kind, and schemas convert."""
    offered = spook_llm.async_get_tools(
        hass,
        LLMContext(
            platform="test",
            context=None,
            language="en",
            assistant="conversation",
            device_id=None,
        ),
        spook_llm.LLM_API_HOME_ASSISTANT,
    )
    assert offered is not None
    names = {_LIST, _GET, _PROBLEMS, _RESOURCES, _SAVE_CARD, _SAVE_VIEW}
    tools = {tool.name: tool for tool in offered.tools if tool.name in names}

    assert set(tools) == names
    for name in (_LIST, _GET, _PROBLEMS, _RESOURCES):
        assert tools[name].annotations.read_only
    assert not tools[_SAVE_CARD].annotations.read_only
    assert tools[_SAVE_CARD].annotations.destructive
    assert not tools[_SAVE_VIEW].annotations.read_only
    assert not tools[_SAVE_VIEW].annotations.destructive

    for tool in tools.values():
        schema = json.dumps(probatio.to_openapi(tool.parameters))
        assert "allOf" not in schema
        assert '"format"' not in schema


async def test_list_dashboards(hass: HomeAssistant, hass_admin_user: MockUser) -> None:
    """Test every dashboard is listed, with its views, and what it is."""
    result = await _call(hass, _LIST, hass_admin_user)

    assert not result.error, result.data
    rows = {row["url_path"]: row for row in result.data["dashboards"]}
    assert set(rows) == {"lovelace", _KITCHEN, "dashboard-map", "dashboard-yaml"}

    assert rows[_KITCHEN]["title"] == "Kitchen"
    assert rows[_KITCHEN]["mode"] == "storage"
    assert rows[_KITCHEN]["views"] == [
        {"index": 0, "path": "home", "title": "Home", "type": "masonry", "cards": 3},
        {
            "index": 1,
            "path": "cooking",
            "title": "Cooking",
            "type": "sections",
            "cards": 1,
        },
    ]
    assert rows["dashboard-map"]["strategy"] == "map"
    assert "views" not in rows["dashboard-map"]
    assert rows["dashboard-yaml"]["mode"] == "yaml"
    assert rows["dashboard-yaml"]["file"] == "dashboard_yaml.yaml"
    assert rows["lovelace"]["title"] == "Overview"
    assert "No configuration" in rows["lovelace"]["note"]

    result = await _call(hass, _LIST, hass_admin_user, limit=1)
    assert result.data["total"] == len(rows)
    assert len(result.data["dashboards"]) == 1
    assert "3 more" in result.data["next"]


async def test_get_view_lists_cards_without_their_templates(
    hass: HomeAssistant,
) -> None:
    """Test a view lists its cards by position, and never hands out a template."""
    result = await _call(hass, _GET, None, dashboard=_KITCHEN, view="home")

    assert not result.error, result.data
    assert result.data["view"] == {"index": 0, "path": "home", "title": "Home"}
    assert result.data["edit_url"] == f"/{_KITCHEN}/home?edit=1"
    cards = {card["position"]: card for card in result.data["cards"]}
    assert set(cards) == {"cards.0", "cards.1", "cards.2", "cards.2.cards.0"}
    assert cards["cards.0"] == {
        "position": "cards.0",
        "type": "tile",
        "hash": fingerprint(_LIGHT),
        "label": "light.kitchen",
    }
    assert cards["cards.1"]["label"] == "(a template)"
    assert "alarm_code" not in json.dumps(result.data)
    assert "sensor.secret" not in json.dumps(result.data)

    result = await _call(hass, _GET, None, dashboard=_KITCHEN, view=1)
    assert result.data["sections"] == [
        {
            "position": "sections.0",
            "hash": fingerprint(_SECTION),
        }
    ]
    assert result.data["cards"][0]["position"] == "sections.0.cards.0"
    assert result.data["cards"][0]["label"] == "Cooking"


async def test_get_card_as_written_only_for_a_signed_in_admin(
    hass: HomeAssistant, hass_admin_user: MockUser, hass_read_only_user: MockUser
) -> None:
    """Test one card comes back whole, and only to who could edit it anyway."""
    result = await _call(
        hass, _GET, hass_admin_user, dashboard=_KITCHEN, view="home", card="cards.1"
    )

    assert not result.error, result.data
    assert result.data["config"] == _MARKDOWN
    assert result.data["hash"] == fingerprint(_MARKDOWN)

    result = await _call(
        hass, _GET, None, dashboard=_KITCHEN, view="home", card="cards.1"
    )
    assert result.error
    assert "signed-in administrator" in result.data["error"]

    result = await _call(
        hass, _GET, hass_read_only_user, dashboard=_KITCHEN, view="home", card="cards.1"
    )
    assert result.error


@pytest.mark.parametrize(
    ("args", "message"),
    [
        ({"dashboard": "dashboard-attic", "view": "home"}, "no dashboard"),
        ({"dashboard": _KITCHEN, "view": "attic"}, "Its views: 'home', 'cooking'"),
        ({"dashboard": _KITCHEN, "view": "home", "card": "cards.9"}, "no card at"),
        (
            {"dashboard": _KITCHEN, "view": "home", "card": "entities.0"},
            "not the position of a card",
        ),
        ({"dashboard": "dashboard-map", "view": "0"}, "strategy"),
        ({"dashboard": "lovelace", "view": "0"}, "no configuration of its own"),
    ],
)
async def test_get_dashboard_says_why_not(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    args: dict[str, Any],
    message: str,
) -> None:
    """Test what cannot be shown says why."""
    result = await _call(hass, _GET, hass_admin_user, **args)

    assert result.error
    assert message in result.data["error"]


async def test_change_a_card_leaves_everything_else(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a changed card replaces only itself, the rest the very same objects."""
    before = await _saved(hass)
    new_light = {"type": "tile", "entity": "light.hall", "name": "Hall"}

    result = await _call(
        hass,
        _SAVE_CARD,
        hass_admin_user,
        dashboard=_KITCHEN,
        view="home",
        card="cards.0",
        expected_hash=fingerprint(_LIGHT),
        config=new_light,
    )

    assert not result.error, result.data
    assert result.data["action"] == "changed"
    assert result.data["position"] == "cards.0"
    assert result.data["hash"] == fingerprint(new_light)
    assert "Nothing else changed" in result.data["note"]

    after = await _saved(hass)
    assert after is not before
    assert after["views"][0]["cards"] == [new_light, _MARKDOWN, _STACK]
    assert after["views"][0]["cards"][1] is before["views"][0]["cards"][1]
    assert after["views"][1] is before["views"][1]
    assert after["title"] == "Kitchen"

    # The same change again is no change, and needs no hash that matches.
    result = await _call(
        hass,
        _SAVE_CARD,
        hass_admin_user,
        dashboard=_KITCHEN,
        view="home",
        card="cards.0",
        expected_hash=fingerprint(_LIGHT),
        config=new_light,
    )
    assert result.data["action"] == "unchanged"
    assert await _saved(hass) is after


async def test_change_a_card_needs_the_hash_of_that_card(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a change without a hash, or the hash of another card, is refused."""
    before = await _saved(hass)
    new_light = {"type": "tile", "entity": "light.hall"}

    result = await _call(
        hass,
        _SAVE_CARD,
        hass_admin_user,
        dashboard=_KITCHEN,
        view="home",
        card="cards.0",
        config=new_light,
    )
    assert result.error
    assert "expected_hash" in result.data["error"]

    # The hash of the card that used to be first, before one moved up.
    result = await _call(
        hass,
        _SAVE_CARD,
        hass_admin_user,
        dashboard=_KITCHEN,
        view="home",
        card="cards.1",
        expected_hash=fingerprint(_LIGHT),
        config=new_light,
    )
    assert result.error
    assert "changed since it was read" in result.data["error"]
    assert await _saved(hass) is before


async def test_add_cards(hass: HomeAssistant, hass_admin_user: MockUser) -> None:
    """Test a card is added to a view, a section or a stack, and nowhere else."""
    hall = {"type": "tile", "entity": "light.hall"}

    result = await _call(
        hass, _SAVE_CARD, hass_admin_user, dashboard=_KITCHEN, view="home", config=hall
    )
    assert not result.error, result.data
    assert result.data["action"] == "added"
    assert result.data["position"] == "cards.3"

    result = await _call(
        hass,
        _SAVE_CARD,
        hass_admin_user,
        dashboard=_KITCHEN,
        view="home",
        into="cards.2",
        expected_hash=fingerprint(_STACK),
        index=0,
        config=hall,
    )
    assert result.data["position"] == "cards.2.cards.0"

    result = await _call(
        hass,
        _SAVE_CARD,
        hass_admin_user,
        dashboard=_KITCHEN,
        view="cooking",
        into="sections.0",
        expected_hash=fingerprint(_SECTION),
        config=hall,
    )
    assert result.data["position"] == "sections.0.cards.1"

    saved = await _saved(hass)
    assert saved["views"][0]["cards"][3] == hall
    assert saved["views"][0]["cards"][2]["cards"] == [hall, _STACK["cards"][0]]
    assert saved["views"][1]["sections"][0]["cards"] == [_HEADING, hall]


@pytest.mark.parametrize(
    ("args", "message"),
    [
        ({"view": "cooking"}, "keeps its cards in sections"),
        ({"view": "home", "into": "cards.0"}, "holds no cards"),
        ({"view": "home", "into": "cards.0", "card": "cards.0"}, "not both"),
        ({"view": "home", "into": "cards.2", "expected_hash": "abc"}, "changed since"),
        # Where a card goes, named by its position, needs its hash.
        ({"view": "home", "into": "cards.2"}, "expected_hash"),
        ({"view": "cooking", "into": "sections.0"}, "expected_hash"),
        ({"view": 0}, "expected_hash"),
    ],
)
async def test_add_a_card_says_why_not(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    args: dict[str, Any],
    message: str,
) -> None:
    """Test a card that has no place to go is not saved anywhere."""
    before = await _saved(hass)

    result = await _call(
        hass,
        _SAVE_CARD,
        hass_admin_user,
        dashboard=_KITCHEN,
        config={"type": "tile", "entity": "light.hall"},
        **args,
    )

    assert result.error
    assert message in result.data["error"]
    assert await _saved(hass) is before


async def test_a_card_naming_a_ghost_is_saved_only_when_asked(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the check runs before the save, and its findings come back."""
    ghost = {"type": "tile", "entity": "light.attic"}

    result = await _call(
        hass, _SAVE_CARD, hass_admin_user, dashboard=_KITCHEN, view="home", config=ghost
    )
    assert result.error
    assert result.data["found"]["entities"] == [{"entity_id": "light.attic"}]
    assert (await _saved(hass))["views"][0]["cards"] == [_LIGHT, _MARKDOWN, _STACK]

    result = await _call(
        hass,
        _SAVE_CARD,
        hass_admin_user,
        dashboard=_KITCHEN,
        view="home",
        config=ghost,
        save_anyway=True,
    )
    assert not result.error, result.data
    assert result.data["found"]["entities"] == [{"entity_id": "light.attic"}]
    assert "Saved anyway" in result.data["note"]
    assert (await _saved(hass))["views"][0]["cards"][3] == ghost


async def test_a_ghost_the_card_had_already_does_not_stop_a_change(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test only what the change brings in is held against it."""
    ghost = {"type": "tile", "entity": "light.attic"}
    await _call(
        hass,
        _SAVE_CARD,
        hass_admin_user,
        dashboard=_KITCHEN,
        view="home",
        config=ghost,
        save_anyway=True,
    )

    renamed = {**ghost, "name": "Attic"}
    result = await _call(
        hass,
        _SAVE_CARD,
        hass_admin_user,
        dashboard=_KITCHEN,
        view="home",
        card="cards.3",
        expected_hash=fingerprint(ghost),
        config=renamed,
    )

    assert not result.error, result.data
    assert "found" not in result.data


async def test_a_dashboard_saved_meanwhile_is_not_overwritten(
    hass: HomeAssistant, hass_admin_user: MockUser, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test a save in the UI between reading and saving wins, and is kept."""
    elsewhere = {"title": "Saved in the UI", "views": [{"path": "home", "cards": []}]}
    real_check = dashboard_writing.async_check_draft

    async def _check_while_somebody_saves(
        hass: HomeAssistant, kind: Any, config: dict[str, Any]
    ) -> dict[str, list[str]]:
        await hass.data["lovelace"].dashboards[_KITCHEN].async_save(elsewhere)
        return await real_check(hass, kind, config)

    monkeypatch.setattr(
        dashboard_writing, "async_check_draft", _check_while_somebody_saves
    )

    result = await _call(
        hass,
        _SAVE_CARD,
        hass_admin_user,
        dashboard=_KITCHEN,
        view="home",
        config={"type": "tile", "entity": "light.hall"},
    )

    assert result.error
    assert "changed since it was read" in result.data["error"]
    assert await _saved(hass) is elsewhere


async def test_a_dashboard_changed_in_place_meanwhile_is_not_overwritten(
    hass: HomeAssistant, hass_admin_user: MockUser, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test a change made in place between reading and saving is kept too.

    The configuration is then the very same object, holding something else.
    """
    real_check = dashboard_writing.async_check_draft

    async def _check_while_somebody_changes_it(
        hass: HomeAssistant, kind: Any, config: dict[str, Any]
    ) -> dict[str, list[str]]:
        (await _saved(hass))["title"] = "Changed in place"
        return await real_check(hass, kind, config)

    monkeypatch.setattr(
        dashboard_writing, "async_check_draft", _check_while_somebody_changes_it
    )

    result = await _call(
        hass,
        _SAVE_CARD,
        hass_admin_user,
        dashboard=_KITCHEN,
        view="home",
        config={"type": "tile", "entity": "light.hall"},
    )

    assert result.error
    assert "changed since it was read" in result.data["error"]
    assert (await _saved(hass))["title"] == "Changed in place"


async def test_a_section_drawn_by_a_strategy_takes_no_card(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a card added to a section a strategy draws is refused.

    The strategy makes the cards of that section as it opens, so a card
    stored in it would never show.
    """
    section = {"strategy": {"type": "custom:made-up"}, "cards": []}
    await _call(
        hass,
        _SAVE_VIEW,
        hass_admin_user,
        dashboard=_KITCHEN,
        config={"path": "made", "type": "sections", "sections": [section]},
    )

    result = await _call(
        hass,
        _SAVE_CARD,
        hass_admin_user,
        dashboard=_KITCHEN,
        view="made",
        into="sections.0",
        expected_hash=fingerprint(section),
        config={"type": "tile", "entity": "light.hall"},
    )

    assert result.error, result.data
    assert (await _saved(hass))["views"][-1]["sections"] == [section]


@pytest.mark.parametrize(
    ("dashboard", "message"),
    [
        ("dashboard-yaml", "dashboard_yaml.yaml"),
        ("dashboard-map", "strategy"),
        ("lovelace", "no configuration of its own"),
    ],
)
async def test_writes_refused_where_they_would_not_take(
    hass: HomeAssistant, hass_admin_user: MockUser, dashboard: str, message: str
) -> None:
    """Test a YAML dashboard, a strategy and a made-up one are left alone."""
    for name, args in (
        (_SAVE_CARD, {"view": "0", "config": {"type": "tile", "entity": "light.hall"}}),
        (_SAVE_VIEW, {"config": {"title": "Garden"}}),
    ):
        result = await _call(hass, name, hass_admin_user, dashboard=dashboard, **args)

        assert result.error
        assert message in result.data["error"]
        assert "Nothing changed" in result.data["error"]


async def test_writes_are_for_admins_only(
    hass: HomeAssistant, hass_read_only_user: MockUser
) -> None:
    """Test nobody but a signed-in administrator saves anything."""
    before = await _saved(hass)

    for user in (hass_read_only_user, None):
        for name, args in (
            (_SAVE_CARD, {"view": "home", "config": _LIGHT}),
            (_SAVE_VIEW, {"config": {"title": "Garden"}}),
        ):
            result = await _call(hass, name, user, dashboard=_KITCHEN, **args)
            assert result.error

    assert await _saved(hass) is before


async def test_add_a_view(hass: HomeAssistant, hass_admin_user: MockUser) -> None:
    """Test a view is added where asked, and a path is never there twice."""
    before = await _saved(hass)
    garden = {"title": "Garden", "path": "garden", "cards": [_LIGHT]}

    result = await _call(
        hass, _SAVE_VIEW, hass_admin_user, dashboard=_KITCHEN, config=garden, index=1
    )

    assert not result.error, result.data
    assert result.data["action"] == "added"
    assert result.data["view"]["index"] == 1
    after = await _saved(hass)
    assert after["views"] == [before["views"][0], garden, before["views"][1]]

    result = await _call(
        hass, _SAVE_VIEW, hass_admin_user, dashboard=_KITCHEN, config=garden
    )
    assert result.error
    assert "has the path 'garden' already" in result.data["error"]
    assert await _saved(hass) is after


async def test_change_a_view_leaves_its_cards(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test only the settings given change, and a null one goes."""
    before = await _saved(hass)
    home = before["views"][0]

    result = await _call(
        hass,
        _SAVE_VIEW,
        hass_admin_user,
        dashboard=_KITCHEN,
        view="home",
        expected_hash=fingerprint(home),
        config={"title": "Living", "icon": None, "path": "living"},
    )

    assert not result.error, result.data
    assert result.data["action"] == "changed"
    assert result.data["changed"] == ["icon", "path", "title"]
    assert "a link to the old one now leads nowhere" in result.data["note"]

    after = await _saved(hass)
    living = after["views"][0]
    assert living == {"path": "living", "title": "Living", "cards": home["cards"]}
    assert living["cards"] is home["cards"]
    assert after["views"][1] is before["views"][1]


@pytest.mark.parametrize(
    ("args", "message"),
    [
        ({"config": {"cards": []}, "expected_hash": "x"}, "spook__save_card"),
        ({"config": {"title": "Living"}}, "expected_hash"),
        ({"config": {"title": "Living"}, "expected_hash": "abc"}, "changed since"),
        (
            {"config": {"path": "cooking"}, "expected_hash": "of the view"},
            "has the path 'cooking' already",
        ),
    ],
)
async def test_change_a_view_says_why_not(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    args: dict[str, Any],
    message: str,
) -> None:
    """Test a change of a view that would not be the one meant is refused."""
    before = await _saved(hass)
    if args.get("expected_hash") == "of the view":
        args["expected_hash"] = fingerprint(before["views"][0])

    result = await _call(
        hass, _SAVE_VIEW, hass_admin_user, dashboard=_KITCHEN, view="home", **args
    )

    assert result.error
    assert message in result.data["error"]
    assert await _saved(hass) is before


@pytest.mark.usefixtures("spook_translations")
async def test_dashboard_problems(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test what the repairs found is listed by dashboard, and the view it is in."""
    result = await _call(hass, _PROBLEMS, hass_admin_user)
    assert not result.error
    assert result.data["total"] == 0
    assert "no open issues" in result.data["hint"]

    await _call(
        hass,
        _SAVE_CARD,
        hass_admin_user,
        dashboard=_KITCHEN,
        view="cooking",
        into="sections.0",
        expected_hash=fingerprint(_SECTION),
        config={"type": "tile", "entity": "light.attic"},
        save_anyway=True,
    )
    repair = UnknownEntitiesRepair(hass)
    await repair.async_activate()
    await repair.async_inspect()
    await repair.async_deactivate()

    result = await _call(hass, _PROBLEMS, hass_admin_user, dashboard=_KITCHEN)

    assert not result.error, result.data
    assert result.data["total"] == 1
    [dashboard] = result.data["dashboards"]
    assert dashboard["dashboard"] == _KITCHEN
    [problem] = dashboard["problems"]
    assert problem["kind"] == "lovelace_unknown_entity_references"
    # The markdown card reads one that is not there either, and it sits in
    # the first view: the one the repair opens the editor at.
    assert problem["findings"] == ["input_text.alarm_code", "light.attic"]
    assert problem["view"] == "home"

    result = await _call(hass, _PROBLEMS, hass_admin_user, dashboard="dashboard-map")
    assert result.data["total"] == 0


async def test_list_resources(hass: HomeAssistant, hass_admin_user: MockUser) -> None:
    """Test the resources, the ones loaded twice, and the cards named like them."""
    await _call(
        hass,
        _SAVE_CARD,
        hass_admin_user,
        dashboard=_KITCHEN,
        view="home",
        config={"type": "custom:button-card", "entity": "light.hall"},
    )
    await _call(
        hass,
        _SAVE_CARD,
        hass_admin_user,
        dashboard=_KITCHEN,
        view="home",
        config={"type": "custom:weather-radar-card"},
    )

    result = await _call(hass, _RESOURCES, hass_admin_user)

    assert not result.error, result.data
    assert result.data["mode"] == "storage"
    rows = {row["url"]: row for row in result.data["resources"]}
    assert rows["/hacsfiles/button-card/button-card.js"]["cards_named_like_it"] == [
        "button-card"
    ]
    assert rows["/hacsfiles/button-card/button-card.js"]["used_by"] == [_KITCHEN]
    assert rows["/local/clock.js?v=1"]["loaded_twice"]
    assert rows["/local/clock.js?v=2"]["loaded_twice"]
    assert "used_by" not in rows["/local/clock.js?v=1"]
    assert result.data["custom_types_without_a_file_named_like_them"] == [
        {"type": "custom:weather-radar-card", "used_by": [_KITCHEN]}
    ]


async def test_add_a_card_to_a_view_by_its_position_with_its_hash(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a view named by position takes a card once its hash says it is it."""
    home = (await _saved(hass))["views"][0]
    hall = {"type": "tile", "entity": "light.hall"}

    result = await _call(
        hass,
        _SAVE_CARD,
        hass_admin_user,
        dashboard=_KITCHEN,
        view=0,
        expected_hash=fingerprint(home),
        config=hall,
    )

    assert not result.error, result.data
    assert (await _saved(hass))["views"][0]["cards"][3] == hall


async def test_a_section_is_not_a_card(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a section, even with its own hash, is never replaced by one card."""
    before = await _saved(hass)

    result = await _call(
        hass,
        _SAVE_CARD,
        hass_admin_user,
        dashboard=_KITCHEN,
        view="cooking",
        card="sections.0",
        expected_hash=fingerprint(_SECTION),
        config={"type": "tile", "entity": "light.hall"},
    )

    assert result.error
    assert "not the position of a card" in result.data["error"]
    assert await _saved(hass) is before


@pytest.mark.parametrize(
    ("view", "settings", "held"),
    [
        ("home", {"type": "sections"}, "4 cards"),
        ("cooking", {"type": "masonry"}, "1 cards"),
        # A panel view draws its first card only, and a strategy none.
        ("home", {"type": "panel"}, "3 cards"),
        ("home", {"panel": True}, "3 cards"),
        ("home", {"strategy": {"type": "original-states"}}, "4 cards"),
    ],
)
async def test_a_view_holding_cards_does_not_switch_layout(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    view: str,
    settings: dict[str, Any],
    held: str,
) -> None:
    """Test a setting that would hide cards that show is refused."""
    before = await _saved(hass)
    current = next(item for item in before["views"] if item["path"] == view)

    result = await _call(
        hass,
        _SAVE_VIEW,
        hass_admin_user,
        dashboard=_KITCHEN,
        view=view,
        expected_hash=fingerprint(current),
        config=settings,
    )

    assert result.error
    assert f"{held} of the view {view} would no longer show" in result.data["error"]
    assert "dashboard editor" in result.data["error"]
    assert await _saved(hass) is before


async def test_an_empty_view_switches_layout(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a view with nothing to hide changes its type like any setting."""
    await _call(
        hass,
        _SAVE_VIEW,
        hass_admin_user,
        dashboard=_KITCHEN,
        config={"title": "Empty", "path": "empty", "cards": []},
    )
    empty = (await _saved(hass))["views"][2]

    result = await _call(
        hass,
        _SAVE_VIEW,
        hass_admin_user,
        dashboard=_KITCHEN,
        view="empty",
        expected_hash=fingerprint(empty),
        config={"type": "sections"},
    )

    assert not result.error, result.data
    assert (await _saved(hass))["views"][2]["type"] == "sections"


async def test_a_section_is_not_read_as_a_card(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test asking for a section as a card hands out nothing."""
    result = await _call(
        hass,
        _GET,
        hass_admin_user,
        dashboard=_KITCHEN,
        view="cooking",
        card="sections.0",
    )

    assert result.error
    assert "not the position of a card" in result.data["error"]


async def test_no_card_saved_in_a_view_drawn_by_a_strategy(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a view a strategy makes as it opens takes no card."""
    await _call(
        hass,
        _SAVE_VIEW,
        hass_admin_user,
        dashboard=_KITCHEN,
        config={"path": "auto", "strategy": {"type": "original-states"}},
    )
    before = await _saved(hass)

    result = await _call(
        hass,
        _SAVE_CARD,
        hass_admin_user,
        dashboard=_KITCHEN,
        view="auto",
        config={"type": "tile", "entity": "light.hall"},
    )

    assert result.error
    assert "drawn by a strategy" in result.data["error"]
    assert await _saved(hass) is before


async def test_layouts_are_picked_the_way_the_frontend_picks_them(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test panel: true makes a panel, and an empty view is a sections view."""
    for view in (
        {"path": "panel", "panel": True, "cards": [_LIGHT]},
        {"path": "empty", "type": ""},
    ):
        await _call(hass, _SAVE_VIEW, hass_admin_user, dashboard=_KITCHEN, config=view)

    result = await _call(hass, _LIST, hass_admin_user)

    [kitchen] = [
        row for row in result.data["dashboards"] if row["url_path"] == _KITCHEN
    ]
    types = {view["path"]: view["type"] for view in kitchen["views"]}
    assert types["panel"] == "panel"
    assert types["empty"] == "sections"

    # A panel view shows its first card only: a second one would not show.
    result = await _call(
        hass,
        _SAVE_CARD,
        hass_admin_user,
        dashboard=_KITCHEN,
        view="panel",
        config={"type": "tile", "entity": "light.hall"},
    )
    assert result.error
    assert "panel view" in result.data["error"]


async def test_header_footer_and_sidebar_cards_of_a_sections_view(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the cards a sections view draws outside its sections are there too."""
    header = {"type": "markdown", "content": "Welcome"}
    sidebar = {"type": "grid", "cards": [_LIGHT]}
    await _call(
        hass,
        _SAVE_VIEW,
        hass_admin_user,
        dashboard=_KITCHEN,
        config={
            "path": "lobby",
            "type": "sections",
            "sections": [],
            "header": {"card": header},
            "sidebar": {"sections": [sidebar]},
        },
    )

    result = await _call(hass, _GET, hass_admin_user, dashboard=_KITCHEN, view="lobby")
    positions = [card["position"] for card in result.data["cards"]]
    assert positions == ["sidebar.sections.0.cards.0", "header.card"]

    renamed = {**header, "content": "Hello"}
    result = await _call(
        hass,
        _SAVE_CARD,
        hass_admin_user,
        dashboard=_KITCHEN,
        view="lobby",
        card="header.card",
        expected_hash=fingerprint(header),
        config=renamed,
    )
    assert not result.error, result.data
    assert (await _saved(hass))["views"][2]["header"] == {"card": renamed}

    result = await _call(
        hass,
        _SAVE_CARD,
        hass_admin_user,
        dashboard=_KITCHEN,
        view="lobby",
        into="sidebar.sections.0",
        expected_hash=fingerprint(sidebar),
        config={"type": "tile", "entity": "light.hall"},
    )
    assert not result.error, result.data
    assert result.data["position"] == "sidebar.sections.0.cards.1"


async def test_cards_outside_the_sections_are_safe_and_reachable(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a view change keeps the cards of its header, footer and sidebar.

    Changing those parts as a setting swapped their cards without a word, as
    the place a card is drawn stays the same. And a sidebar section comes
    with the hash save_card needs to add into it.
    """
    header = {"card": {"type": "markdown", "content": "Welcome"}}
    sidebar = {"sections": [{"type": "grid", "cards": [_LIGHT]}]}
    await _call(
        hass,
        _SAVE_VIEW,
        hass_admin_user,
        dashboard=_KITCHEN,
        config={
            "path": "lobby",
            "type": "sections",
            "sections": [],
            "header": header,
            "sidebar": sidebar,
        },
    )

    result = await _call(hass, _GET, hass_admin_user, dashboard=_KITCHEN, view="lobby")
    assert result.data["sections"] == [
        {
            "position": "sidebar.sections.0",
            "hash": fingerprint(sidebar["sections"][0]),
        }
    ]
    view_hash = result.data["hash"]

    for settings in (
        {"header": {"card": {"type": "markdown", "content": "Overwritten"}}},
        {"sidebar": {"sections": []}},
        {"footer": {"card": _LIGHT}},
    ):
        result = await _call(
            hass,
            _SAVE_VIEW,
            hass_admin_user,
            dashboard=_KITCHEN,
            view="lobby",
            expected_hash=view_hash,
            config=settings,
        )
        assert result.error, settings
        assert "spook__save_card" in result.data["error"]

    saved = (await _saved(hass))["views"][2]
    assert saved["header"] == header
    assert saved["sidebar"] == sidebar

    result = await _call(
        hass,
        _SAVE_VIEW,
        hass_admin_user,
        dashboard=_KITCHEN,
        view="lobby",
        expected_hash=view_hash,
        config={"header": {**header, "layout": "center"}},
    )
    assert not result.error, result.data
    assert (await _saved(hass))["views"][2]["header"] == {**header, "layout": "center"}


# What a `!secret` in the file is filled in with.
_FILLED_IN = "1234-from-secrets"


async def test_yaml_dashboard_hands_out_nothing_from_its_file_without_a_user(
    hass: HomeAssistant, hass_admin_user: MockUser, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test a YAML dashboard, secrets filled in, shows them to nobody unknown."""
    yaml_dashboard = hass.data["lovelace"].dashboards["dashboard-yaml"]

    async def _async_load(*, force: bool) -> dict[str, Any]:
        """Return the file as Home Assistant reads it: secrets filled in."""
        del force
        return {
            "title": _FILLED_IN,
            "views": [
                {
                    "path": _FILLED_IN,
                    "title": _FILLED_IN,
                    "cards": [
                        {"type": "tile", "entity": "lock.door", "name": _FILLED_IN}
                    ],
                }
            ],
        }

    monkeypatch.setattr(yaml_dashboard, "async_load", _async_load)

    for name, args in (
        (_LIST, {}),
        (_GET, {"dashboard": "dashboard-yaml", "view": 0}),
        (_GET, {"dashboard": "dashboard-yaml", "view": "nothing"}),
    ):
        result = await _call(hass, name, None, **args)
        assert _FILLED_IN not in json.dumps(result.data), (name, args)

    # Found by its position only: a path that matched would confirm a guess.
    result = await _call(hass, _GET, None, dashboard="dashboard-yaml", view=_FILLED_IN)
    assert result.error

    result = await _call(hass, _GET, None, dashboard="dashboard-yaml", view=0)
    assert result.data["cards"][0]["position"] == "cards.0"

    # Who could open the dashboard and read the same titles, reads them.
    result = await _call(
        hass, _GET, hass_admin_user, dashboard="dashboard-yaml", view=_FILLED_IN
    )
    assert result.data["cards"][0]["label"] == _FILLED_IN


async def test_what_would_not_show_is_refused(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test cards nobody would see are not saved, and odd input is refused.

    A panel view shows its first card only, and a section that is no grid
    draws its cards its own way. A position in other digits than 0 to 9, a
    view path with a slash, and a malformed card are refused with a reason,
    never an exception.
    """
    panel = {"path": "panel", "type": "panel", "cards": [_LIGHT, _MARKDOWN]}
    result = await _call(
        hass, _SAVE_VIEW, hass_admin_user, dashboard=_KITCHEN, config=panel
    )
    assert result.error
    assert "would not show" in result.data["error"]

    # Cards beside the sections of a sections view are stored, never drawn.
    beside = {"path": "beside", "type": "sections", "cards": [_MARKDOWN]}
    result = await _call(
        hass, _SAVE_VIEW, hass_admin_user, dashboard=_KITCHEN, config=beside
    )
    assert result.error
    assert "would not show" in result.data["error"]

    odd = {"type": "custom:carousel", "cards": []}
    await _call(
        hass,
        _SAVE_VIEW,
        hass_admin_user,
        dashboard=_KITCHEN,
        config={"path": "odd", "type": "sections", "sections": [odd]},
    )
    result = await _call(
        hass,
        _SAVE_CARD,
        hass_admin_user,
        dashboard=_KITCHEN,
        view="odd",
        into="sections.0",
        expected_hash=fingerprint(odd),
        config=_LIGHT,
    )
    assert result.error

    for args in (
        {"view": "home", "card": "cards.\u00b2", "expected_hash": "x"},
        {"view": "\u00b2", "card": "cards.0", "expected_hash": "x"},
        {
            "view": "home",
            "config": {"type": "markdown", "visibility": [{"condition": []}]},
        },
    ):
        result = await _call(
            hass,
            _SAVE_CARD,
            hass_admin_user,
            dashboard=_KITCHEN,
            **{"config": _LIGHT, **args},
        )
        assert result.error, args

    result = await _call(
        hass,
        _SAVE_VIEW,
        hass_admin_user,
        dashboard=_KITCHEN,
        config={"path": "/garden/", "cards": []},
    )
    assert result.error
    assert "without slashes" in result.data["error"]


async def test_a_hidden_card_of_a_panel_view_is_not_changed(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a change of a card the panel does not draw is refused.

    get_dashboard hands it out marked hidden, with its hash, so a change of
    it would otherwise be saved without showing.
    """
    stored = await _saved(hass)
    stored["views"].append(
        {"path": "panel", "type": "panel", "cards": [_LIGHT, _MARKDOWN]}
    )
    await (
        hass.data["lovelace"]
        .dashboards[_KITCHEN]
        .async_save({**stored, "views": list(stored["views"])})
    )

    result = await _call(
        hass,
        _SAVE_CARD,
        hass_admin_user,
        dashboard=_KITCHEN,
        view="panel",
        card="cards.1",
        expected_hash=fingerprint(_MARKDOWN),
        config={"type": "markdown", "content": "Never seen"},
    )

    assert result.error
    assert "does not draw it" in result.data["error"]


async def test_dashboard_problems_keep_view_paths_where_they_are_hidden(
    hass: HomeAssistant, hass_admin_user: MockUser, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test the view of a problem goes only where the other reads let it go.

    A view path of a YAML dashboard can hold a secret filled in.
    """
    await _call(
        hass,
        _SAVE_CARD,
        hass_admin_user,
        dashboard=_KITCHEN,
        view="cooking",
        into="sections.0",
        expected_hash=fingerprint(_SECTION),
        config={"type": "tile", "entity": "light.attic"},
        save_anyway=True,
    )
    repair = UnknownEntitiesRepair(hass)
    await repair.async_activate()
    await repair.async_inspect()
    await repair.async_deactivate()
    monkeypatch.setattr(
        dashboard_problems_tool, "file_values_shown", lambda *_args: False
    )

    result = await _call(hass, _PROBLEMS, hass_admin_user, dashboard=_KITCHEN)

    [dashboard] = result.data["dashboards"]
    [problem] = dashboard["problems"]
    assert "view" not in problem
