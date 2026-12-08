"""Tests for spook__create_dashboard and spook__delete_dashboard."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.components.frontend import DATA_PANELS

from custom_components.spook.dashboards.tools import fingerprint
from custom_components.spook.dashboards.writing import dashboards_collection
from custom_components.spook.ectoplasms.lovelace.tools import delete_dashboard
import pytest

from tests.tool_helpers import async_call_tool

from .house import (
    HALLWAY,
    HOME,
    KITCHEN,
    MAP,
    SECTION,
    async_saved,
    async_set_up_house,
    kitchen,
)

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

_CREATE = "spook__create_dashboard"
_DELETE = "spook__delete_dashboard"
_SAVE_CARD = "spook__save_card"


@pytest.fixture(autouse=True)
async def house(
    hass: HomeAssistant, hass_storage: dict[str, Any], spook_translations: None
) -> None:
    """Set up the house with its dashboards.

    With Spook's translations: the tools say why, in the words the actions
    use.
    """
    _ = spook_translations
    await async_set_up_house(hass, hass_storage)


async def test_create_a_dashboard(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a dashboard is made like the dashboards page does, ready for a card."""
    result = await async_call_tool(
        hass, _CREATE, hass_admin_user, title="Garden", icon="mdi:flower"
    )

    assert not result.error, result.data
    assert result.data["action"] == "created"
    assert result.data["dashboard"] == "dashboard-garden"

    dashboard = hass.data["lovelace"].dashboards["dashboard-garden"]
    assert dashboard.config["title"] == "Garden"
    assert dashboard.config["icon"] == "mdi:flower"
    assert dashboard.mode == "storage"
    assert "dashboard-garden" in hass.data[DATA_PANELS]

    # What it hands back is what spook__save_card needs for the first card.
    section = result.data["sections"][0]
    added = await async_call_tool(
        hass,
        _SAVE_CARD,
        hass_admin_user,
        dashboard="dashboard-garden",
        view=0,
        into=section["position"],
        expected_hash=section["hash"],
        config={"type": "tile", "entity": "light.kitchen"},
    )
    assert not added.error, added.data
    saved = await async_saved(hass, "dashboard-garden")
    assert saved["views"][0]["sections"][0]["cards"] == [
        {"type": "tile", "entity": "light.kitchen"}
    ]


async def test_create_a_dashboard_with_its_own_url_path(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the URL path given is the one it gets, and who sees it."""
    result = await async_call_tool(
        hass,
        _CREATE,
        hass_admin_user,
        title="Plants",
        url_path="green-things",
        show_in_sidebar=False,
        require_admin=True,
    )

    assert not result.error, result.data
    config = hass.data["lovelace"].dashboards["green-things"].config
    assert config["show_in_sidebar"] is False
    assert config["require_admin"] is True


@pytest.mark.parametrize(
    ("args", "message"),
    [
        ({"title": "Kitchen"}, "is taken"),
        ({"title": "X", "url_path": "config"}, "needs a hyphen"),
        ({"title": "X", "url_path": "Not A Slug"}, "not a URL path"),
        ({"title": "X", "url_path": "dashboard-yaml"}, "is taken"),
        ({"title": "   "}, "needs a title"),
        ({"title": "X", "icon": "flower"}, "is not an icon"),
    ],
)
async def test_create_dashboard_refusals(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    args: dict[str, Any],
    message: str,
) -> None:
    """Test every refusal says why, and nothing is made."""
    before = set(hass.data["lovelace"].dashboards)

    result = await async_call_tool(hass, _CREATE, hass_admin_user, **args)

    assert result.error
    assert message in result.data["error"]
    assert set(hass.data["lovelace"].dashboards) == before


async def test_delete_a_dashboard_in_two_steps(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the list comes first, with what links to it, and the token deletes."""
    listed = await async_call_tool(hass, _DELETE, hass_admin_user, dashboard=KITCHEN)

    assert not listed.error, listed.data
    assert listed.data["action"] == "nothing_deleted"
    assert listed.data["title"] == "Kitchen"
    assert listed.data["views"] == len(kitchen()["views"])
    # The cards the views place themselves, not the one in the stack.
    assert listed.data["cards"] == len(HOME["cards"]) + len(SECTION["cards"])
    # The link to `dashboard-kitchen-not` is another dashboard.
    assert listed.data["linked_from"] == [
        {
            "dashboard": HALLWAY,
            "view": 0,
            "card": "cards.0",
            "path": f"/{KITCHEN}/cooking",
        }
    ]
    assert KITCHEN in hass.data["lovelace"].dashboards

    deleted = await async_call_tool(
        hass,
        _DELETE,
        hass_admin_user,
        dashboard=KITCHEN,
        confirm=listed.data["confirm"],
    )

    assert not deleted.error, deleted.data
    assert deleted.data["action"] == "deleted"
    assert "1 links" in deleted.data["note"]
    assert KITCHEN not in hass.data["lovelace"].dashboards
    assert KITCHEN not in hass.data[DATA_PANELS]


async def test_delete_a_dashboard_a_strategy_draws(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a dashboard drawn by a strategy is said to be one, and goes."""
    listed = await async_call_tool(hass, _DELETE, hass_admin_user, dashboard=MAP)

    assert listed.data["drawn_by_strategy"]
    assert listed.data["linked_from"] == [
        {"dashboard": HALLWAY, "view": 0, "card": "cards.1", "path": f"/{MAP}"}
    ]

    deleted = await async_call_tool(
        hass, _DELETE, hass_admin_user, dashboard=MAP, confirm=listed.data["confirm"]
    )
    assert not deleted.error, deleted.data
    assert MAP not in hass.data["lovelace"].dashboards


async def test_delete_dashboard_refused_when_it_changed(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a token of a list from before a change deletes nothing."""
    listed = await async_call_tool(hass, _DELETE, hass_admin_user, dashboard=KITCHEN)
    await hass.data["lovelace"].dashboards[KITCHEN].async_save({"views": []})

    result = await async_call_tool(
        hass,
        _DELETE,
        hass_admin_user,
        dashboard=KITCHEN,
        confirm=listed.data["confirm"],
    )

    assert result.error
    assert "not what the list" in result.data["error"]
    assert KITCHEN in hass.data["lovelace"].dashboards


async def test_delete_dashboard_refused_when_a_link_was_added(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a link added on another dashboard since the list deletes nothing."""
    listed = await async_call_tool(hass, _DELETE, hass_admin_user, dashboard=MAP)
    hallway = await async_saved(hass, HALLWAY)
    button = {
        "type": "button",
        "tap_action": {"action": "navigate", "navigation_path": f"/{MAP}/0"},
    }
    await (
        hass.data["lovelace"]
        .dashboards[HALLWAY]
        .async_save({"views": [{**hallway["views"][0], "cards": [button]}]})
    )

    result = await async_call_tool(
        hass, _DELETE, hass_admin_user, dashboard=MAP, confirm=listed.data["confirm"]
    )

    assert result.error
    assert MAP in hass.data["lovelace"].dashboards


async def test_delete_dashboard_refused_with_a_made_up_token(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a token that is not of the list deletes nothing."""
    result = await async_call_tool(
        hass, _DELETE, hass_admin_user, dashboard=KITCHEN, confirm=fingerprint("x")
    )

    assert result.error
    assert "not what the list" in result.data["error"]
    assert KITCHEN in hass.data["lovelace"].dashboards


@pytest.mark.parametrize(
    ("dashboard", "message"),
    [
        ("dashboard-yaml", "YAML"),
        ("lovelace", "Overview"),
        ("dashboard-nope", "no dashboard"),
    ],
)
async def test_delete_dashboard_refusals(
    hass: HomeAssistant, hass_admin_user: MockUser, dashboard: str, message: str
) -> None:
    """Test a YAML dashboard and the Overview stay, and say why."""
    result = await async_call_tool(hass, _DELETE, hass_admin_user, dashboard=dashboard)

    assert result.error
    assert message in result.data["error"]


async def test_delete_dashboard_names_the_map(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the Map Home Assistant makes during onboarding goes, once the person knows.

    Made the way onboarding makes it: through the dashboards collection.
    Like the dashboards page and the action, the tool deletes it, and its
    list says what it is first.
    """
    collection = dashboards_collection(hass)
    await collection.async_create_item(
        {
            "allow_single_word": True,
            "icon": "mdi:map",
            "title": "Map",
            "url_path": "map",
        }
    )
    await (
        hass.data["lovelace"]
        .dashboards["map"]
        .async_save({"strategy": {"type": "map"}})
    )

    listed = await async_call_tool(hass, _DELETE, hass_admin_user, dashboard="map")
    assert not listed.error, listed.data
    assert "onboarding" in listed.data["note"]

    deleted = await async_call_tool(
        hass, _DELETE, hass_admin_user, dashboard="map", confirm=listed.data["confirm"]
    )
    assert not deleted.error, deleted.data
    assert "map" not in hass.data["lovelace"].dashboards


async def test_delete_dashboard_points_at_the_list(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a dashboard that is not there points at where to find the one meant."""
    result = await async_call_tool(
        hass, _DELETE, hass_admin_user, dashboard="dashboard-nope"
    )

    assert result.error
    assert "spook__list_dashboards" in result.data["error"]


async def test_dashboard_tools_refuse_who_is_not_an_administrator(
    hass: HomeAssistant, hass_admin_user: MockUser, hass_read_only_user: MockUser
) -> None:
    """Test a user who is no administrator, or no user at all, changes nothing."""
    listed = await async_call_tool(hass, _DELETE, hass_admin_user, dashboard=KITCHEN)

    for user in (hass_read_only_user, None):
        created = await async_call_tool(hass, _CREATE, user, title="Garden")
        assert created.error
        deleted = await async_call_tool(
            hass, _DELETE, user, dashboard=KITCHEN, confirm=listed.data["confirm"]
        )
        assert deleted.error

    assert "dashboard-garden" not in hass.data["lovelace"].dashboards
    assert KITCHEN in hass.data["lovelace"].dashboards


async def test_delete_a_dashboard_nothing_links_to(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a dashboard nothing links to says so, and its own links go with it."""
    listed = await async_call_tool(hass, _DELETE, hass_admin_user, dashboard=HALLWAY)

    assert listed.data["linked_from"] == []

    deleted = await async_call_tool(
        hass,
        _DELETE,
        hass_admin_user,
        dashboard=HALLWAY,
        confirm=listed.data["confirm"],
    )
    assert not deleted.error, deleted.data
    assert "No other dashboard linked to it" in deleted.data["note"]


def _with_another_button_to_the_map(hallway: dict[str, Any]) -> dict[str, Any]:
    """Return the hallway with one more button to the map, in a stack."""
    button = {
        "type": "button",
        "tap_action": {"action": "navigate", "navigation_path": f"/{MAP}"},
    }
    view = hallway["views"][0]
    stack = {"type": "vertical-stack", "cards": [button]}
    return {"views": [{**view, "cards": [*view["cards"], stack]}]}


async def test_delete_dashboard_lists_every_link(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test two links to the same place are two, and a second changes the token."""
    one = await async_call_tool(hass, _DELETE, hass_admin_user, dashboard=MAP)
    await (
        hass.data["lovelace"]
        .dashboards[HALLWAY]
        .async_save(_with_another_button_to_the_map(await async_saved(hass, HALLWAY)))
    )

    two = await async_call_tool(hass, _DELETE, hass_admin_user, dashboard=MAP)

    assert two.data["linked_from"] == [
        {"dashboard": HALLWAY, "view": 0, "card": "cards.1", "path": f"/{MAP}"},
        {
            "dashboard": HALLWAY,
            "view": 0,
            "card": "cards.3.cards.0",
            "path": f"/{MAP}",
        },
    ]
    assert two.data["confirm"] != one.data["confirm"]


async def test_delete_dashboard_refused_when_a_dashboard_read_changed(
    hass: HomeAssistant, hass_admin_user: MockUser, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test a link added to a dashboard already read, while reading the rest, stops it.

    The token matches: the confirming call read the same links. The link
    lands after the hallway was read, before the delete.
    """
    listed = await async_call_tool(hass, _DELETE, hass_admin_user, dashboard=MAP)
    reading = delete_dashboard.async_dashboard_configs

    async def _reading_while_a_link_is_added(*args: Any, **kwargs: Any) -> Any:
        """Read every dashboard, and add a link to the hallway once all are read."""
        async for read in reading(*args, **kwargs):
            yield read
        await (
            hass.data["lovelace"]
            .dashboards[HALLWAY]
            .async_save(
                _with_another_button_to_the_map(await async_saved(hass, HALLWAY))
            )
        )

    monkeypatch.setattr(
        delete_dashboard, "async_dashboard_configs", _reading_while_a_link_is_added
    )

    result = await async_call_tool(
        hass, _DELETE, hass_admin_user, dashboard=MAP, confirm=listed.data["confirm"]
    )

    assert result.error
    assert "not what the list" in result.data["error"]
    assert MAP in hass.data["lovelace"].dashboards


async def test_delete_dashboard_refused_when_saved_during_the_last_look(
    hass: HomeAssistant, hass_admin_user: MockUser, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test a save to a dashboard looked at again, while the next is read, stops it.

    The dashboard to delete is looked at again first. The hallway after it
    takes a turn to read, and the save lands in that turn.
    """
    listed = await async_call_tool(hass, _DELETE, hass_admin_user, dashboard=MAP)
    hallway = hass.data["lovelace"].dashboards[HALLWAY]
    loading = hallway.async_load
    loads = 0

    async def _loading_while_the_map_is_saved(**kwargs: Any) -> Any:
        """Load the hallway; on the last look, save the map first."""
        nonlocal loads
        loads += 1
        # The confirming call reads it twice: for its links, then to look again.
        if loads == 2:  # noqa: PLR2004
            await hass.data["lovelace"].dashboards[MAP].async_save({"views": []})
        return await loading(**kwargs)

    monkeypatch.setattr(hallway, "async_load", _loading_while_the_map_is_saved)

    result = await async_call_tool(
        hass, _DELETE, hass_admin_user, dashboard=MAP, confirm=listed.data["confirm"]
    )

    assert loads == 2  # noqa: PLR2004
    assert result.error
    assert "not what the list" in result.data["error"]
    assert MAP in hass.data["lovelace"].dashboards


async def test_delete_dashboard_refused_when_it_changed_while_reading_the_rest(
    hass: HomeAssistant, hass_admin_user: MockUser, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test a save of the dashboard itself, after it was read, stops it.

    The token matches: the confirming call read the dashboard as listed.
    The save lands after that read, while the others are read.
    """
    listed = await async_call_tool(hass, _DELETE, hass_admin_user, dashboard=MAP)
    reading = delete_dashboard.async_dashboard_configs

    async def _reading_once_it_was_saved(*args: Any, **kwargs: Any) -> Any:
        """Save the map, then read every dashboard."""
        await hass.data["lovelace"].dashboards[MAP].async_save({"views": []})
        async for read in reading(*args, **kwargs):
            yield read

    monkeypatch.setattr(
        delete_dashboard, "async_dashboard_configs", _reading_once_it_was_saved
    )

    result = await async_call_tool(
        hass, _DELETE, hass_admin_user, dashboard=MAP, confirm=listed.data["confirm"]
    )

    assert result.error
    assert "not what the list" in result.data["error"]
    assert MAP in hass.data["lovelace"].dashboards


async def test_delete_dashboard_lists_a_badge_next_to_a_card(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a badge going where a card goes is a link of its own."""
    one = await async_call_tool(hass, _DELETE, hass_admin_user, dashboard=MAP)
    hallway = await async_saved(hass, HALLWAY)
    badge = {
        "type": "entity",
        "entity": "sun.sun",
        "tap_action": {"action": "navigate", "navigation_path": f"/{MAP}"},
    }
    await (
        hass.data["lovelace"]
        .dashboards[HALLWAY]
        .async_save({"views": [{**hallway["views"][0], "badges": [badge]}]})
    )

    two = await async_call_tool(hass, _DELETE, hass_admin_user, dashboard=MAP)

    assert two.data["linked_from"] == [
        {"dashboard": HALLWAY, "view": 0, "card": "cards.1", "path": f"/{MAP}"},
        {
            "dashboard": HALLWAY,
            "view": 0,
            "card": None,
            "badge": 0,
            "path": f"/{MAP}",
        },
    ]
    assert two.data["confirm"] != one.data["confirm"]


async def test_delete_dashboard_lists_a_stack_next_to_its_card(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a stack going where a card in it goes is a link of its own."""
    hallway = await async_saved(hass, HALLWAY)
    to_the_map = {"action": "navigate", "navigation_path": f"/{MAP}"}
    stack = {
        "type": "custom:tap-stack",
        "tap_action": to_the_map,
        "cards": [{"type": "button", "tap_action": to_the_map}],
    }
    await (
        hass.data["lovelace"]
        .dashboards[HALLWAY]
        .async_save({"views": [{**hallway["views"][0], "cards": [stack]}]})
    )

    listed = await async_call_tool(hass, _DELETE, hass_admin_user, dashboard=MAP)

    assert listed.data["linked_from"] == [
        {"dashboard": HALLWAY, "view": 0, "card": "cards.0", "path": f"/{MAP}"},
        {
            "dashboard": HALLWAY,
            "view": 0,
            "card": "cards.0.cards.0",
            "path": f"/{MAP}",
        },
    ]


async def test_delete_dashboard_lists_what_a_decluttering_card_draws(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a link a decluttering template draws is the decluttering card's.

    Filled in with its variables, and only where a card uses the template.
    """
    button = {
        "type": "button",
        "tap_action": {"action": "navigate", "navigation_path": "/[[target]]"},
    }
    unused = {
        "type": "button",
        "tap_action": {"action": "navigate", "navigation_path": f"/{MAP}/unused"},
    }
    await (
        hass.data["lovelace"]
        .dashboards[HALLWAY]
        .async_save(
            {
                "decluttering_templates": {
                    "go": {"card": button},
                    "unused": {"card": unused},
                },
                "views": [
                    {
                        "cards": [
                            {
                                "type": "custom:decluttering-card",
                                "template": "go",
                                "variables": [{"target": MAP}],
                            }
                        ]
                    }
                ],
            }
        )
    )

    listed = await async_call_tool(hass, _DELETE, hass_admin_user, dashboard=MAP)

    assert listed.data["linked_from"] == [
        {"dashboard": HALLWAY, "view": 0, "card": "cards.0", "path": f"/{MAP}"},
    ]
