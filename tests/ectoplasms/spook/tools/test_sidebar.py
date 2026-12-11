"""Tests for the tools about the sidebar: its items, and Spook's shortcuts.

The items are changed the way Home Assistant's own `frontend/update_panel`
changes them. Which is why these tests run that command next to the tools,
and compare: should Home Assistant change how it keeps them, this is where
it shows.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.components import frontend
from homeassistant.const import EVENT_HOMEASSISTANT_FINAL_WRITE
from homeassistant.setup import async_setup_component

from custom_components.spook.frontend.sidebar_shortcuts import (
    COMPONENT_NAME,
    async_get_sidebar_shortcuts,
)
import pytest
from tests.bare_spook_helpers import bare_spook
from tests.tool_helpers import async_call_tool

if TYPE_CHECKING:
    from pathlib import Path

    from pytest_homeassistant.common import MockUser
    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.core import HomeAssistant

TOOLS = {"title": "Tools", "icon": "mdi:hammer", "path": "config/tools"}


@pytest.fixture(name="set_up_spook")
async def fixture_set_up_spook(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    skip_dependency_setup: None,
) -> None:
    """Set Spook up bare, with the frontend and a sidebar to work with.

    Settings and History the way Home Assistant registers them, next to
    the panels nobody edits: the one behind My Home Assistant links, and the
    one that shows an app's page.
    """
    _ = skip_dependency_setup
    assert await async_setup_component(hass, "http", {})
    (tmp_path / "frontend" / "hass_frontend").mkdir(parents=True)
    assert await async_setup_component(
        hass, "frontend", {"frontend": {"development_repo": str(tmp_path / "frontend")}}
    )
    frontend.async_register_built_in_panel(
        hass, "config", "config", "mdi:cog", require_admin=True
    )
    frontend.async_register_built_in_panel(hass, "history", "history", "mdi:chart-box")
    frontend.async_register_built_in_panel(
        hass, "marketplace", "marketplace", "mdi:store"
    )
    frontend.async_register_built_in_panel(hass, "app")
    await bare_spook(hass, monkeypatch)()


def _panel_changes(hass: HomeAssistant) -> dict[str, dict[str, Any]]:
    """Return what Home Assistant keeps of the changes to its panels."""
    return hass.data[frontend.DATA_PANELS_CONFIG]


@pytest.mark.usefixtures("set_up_spook")
async def test_listing_the_sidebar(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the items that can change are listed, and the shortcuts apart.

    Not Settings, not the internal panels, and not a shortcut among the
    items: those change with a tool of their own.
    """
    async_get_sidebar_shortcuts(hass).async_create(**TOOLS, require_admin=True)

    result = await async_call_tool(hass, "spook__list_sidebar", hass_admin_user)

    assert not result.error
    items = {item["url_path"]: item for item in result.data["items"]}
    assert {"history", "marketplace"} <= set(items)
    assert not {"config", "profile", "app", "config/tools"} & set(items)
    assert not [url_path for url_path in items if url_path.startswith("_")]
    assert items["history"] == {
        "url_path": "history",
        "title": "history",
        "icon": "mdi:chart-box",
        "show_in_sidebar": True,
        "require_admin": False,
        "changed": [],
        "own": {
            "title": "history",
            "icon": "mdi:chart-box",
            "show_in_sidebar": True,
            "require_admin": False,
        },
    }
    [shortcut] = result.data["shortcuts"]
    assert shortcut["path"] == "config/tools"
    assert shortcut["registered"] is True


@pytest.mark.usefixtures("set_up_spook")
async def test_xray_s_old_address_is_no_item(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test X-ray's address without its item is not listed, nor changed.

    With **Show X-ray in the sidebar** off, its address only sends an old
    link on to Spook's panel. It is no sidebar item: shown, it would put
    X-ray in the sidebar while Spook's own switch for it says off.
    """
    frontend.async_register_built_in_panel(
        hass,
        "custom",
        "X-ray",
        "spook:xray",
        frontend_url_path="xray",
        config={"page": "xray", "forward": "/spook"},
        require_admin=True,
        show_in_sidebar=False,
    )

    listed = await async_call_tool(hass, "spook__list_sidebar", hass_admin_user)
    changed = await async_call_tool(
        hass,
        "spook__update_sidebar_item",
        hass_admin_user,
        url_path="xray",
        show_in_sidebar=True,
    )

    assert not listed.error
    assert "xray" not in {item["url_path"] for item in listed.data["items"]}
    assert changed.error
    assert _panel_changes(hass) == {}


@pytest.mark.usefixtures("set_up_spook")
async def test_changing_an_item_is_what_home_assistant_does(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    hass_ws_client: WebSocketGenerator,
    hass_storage: dict[str, Any],
) -> None:
    """Test the tool keeps a change the way `frontend/update_panel` keeps it.

    The same change, once through Home Assistant's command and once through
    the tool, on two panels. What Home Assistant keeps, hands the sidebar,
    and writes down has to be the same for both.
    """
    change = {
        "title": "Graphs",
        "icon": "mdi:chart-line",
        "show_in_sidebar": False,
        "require_admin": True,
    }
    client = await hass_ws_client(hass)
    await client.send_json_auto_id(
        {"type": "frontend/update_panel", "url_path": "marketplace", **change}
    )
    assert (await client.receive_json())["success"]

    result = await async_call_tool(
        hass,
        "spook__update_sidebar_item",
        hass_admin_user,
        url_path="history",
        **(change | {"title": " Graphs "}),
    )

    assert not result.error
    assert result.data["item"]["changed"] == [
        "title",
        "icon",
        "show_in_sidebar",
        "require_admin",
    ]
    assert _panel_changes(hass)["history"] == _panel_changes(hass)["marketplace"]

    await client.send_json_auto_id({"type": "get_panels"})
    history = (await client.receive_json())["result"]["history"]
    assert {field: history[field] for field in change} == change

    # Two saves in a row put the write after the second one, by a clock the
    # tests do not move. Home Assistant stopping writes it all the same.
    hass.bus.async_fire(EVENT_HOMEASSISTANT_FINAL_WRITE)
    await hass.async_block_till_done()
    assert hass_storage["frontend_panels"]["data"]["history"] == change


@pytest.mark.usefixtures("set_up_spook")
async def test_putting_an_item_back(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test empty, reset, and a switch set to what it came with put it back.

    Nothing is kept of a part that is back to what the item came with.
    """
    await async_call_tool(
        hass,
        "spook__update_sidebar_item",
        hass_admin_user,
        url_path="history",
        title="Graphs",
        icon="mdi:chart-line",
        show_in_sidebar=False,
    )

    result = await async_call_tool(
        hass,
        "spook__update_sidebar_item",
        hass_admin_user,
        url_path="history",
        title="",
        show_in_sidebar=True,
    )
    assert result.data["item"]["title"] == "history"
    assert result.data["item"]["show_in_sidebar"] is True
    assert _panel_changes(hass)["history"] == {"icon": "mdi:chart-line"}

    result = await async_call_tool(
        hass,
        "spook__update_sidebar_item",
        hass_admin_user,
        url_path="history",
        reset=True,
        require_admin=True,
    )
    assert result.data["item"]["icon"] == "mdi:chart-box"
    assert _panel_changes(hass)["history"] == {"require_admin": True}

    await async_call_tool(
        hass,
        "spook__update_sidebar_item",
        hass_admin_user,
        url_path="history",
        reset=True,
    )
    assert "history" not in _panel_changes(hass)


@pytest.mark.parametrize(
    ("url_path", "changes", "says"),
    [
        ("nope", {"title": "Nope"}, "no sidebar item"),
        ("config", {"icon": "mdi:ghost"}, "always shows"),
        ("app", {"title": "Apps"}, "always shows"),
        ("history", {}, "Nothing to change"),
        ("history", {"icon": "ghost"}, "not an icon"),
        ("marketplace", {"title": "Store"}, "Marketplace"),
    ],
)
@pytest.mark.usefixtures("set_up_spook")
async def test_a_change_an_item_cannot_take(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    url_path: str,
    changes: dict[str, Any],
    says: str,
) -> None:
    """Test a change that cannot be says why, and changes nothing.

    The app panel has no title, so it is nowhere in the sidebar. A name
    would put it there, as a link to nothing. The Marketplace is always
    called that, whatever its title.
    """
    result = await async_call_tool(
        hass,
        "spook__update_sidebar_item",
        hass_admin_user,
        url_path=url_path,
        **changes,
    )

    assert result.error
    assert says in result.data["error"]
    assert _panel_changes(hass) == {}


@pytest.mark.usefixtures("set_up_spook")
async def test_the_marketplace_takes_another_icon(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test only the Marketplace's name is fixed, and empty is still fine."""
    result = await async_call_tool(
        hass,
        "spook__update_sidebar_item",
        hass_admin_user,
        url_path="marketplace",
        title="",
        icon="mdi:shopping",
    )

    assert not result.error
    assert _panel_changes(hass)["marketplace"] == {"icon": "mdi:shopping"}


@pytest.mark.usefixtures("set_up_spook")
async def test_renaming_an_item_with_an_icon_home_assistant_would_refuse(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a rename goes through, with the icon the item has sent back as is.

    An integration can register a panel with an icon a new one would not
    pass, like `legacy-bell`. An assistant that sends the whole item back
    with only a new name changes no icon, so nothing is held against it.
    """
    frontend.async_register_built_in_panel(hass, "bell", "Bell", "legacy-bell")

    result = await async_call_tool(
        hass,
        "spook__update_sidebar_item",
        hass_admin_user,
        url_path="bell",
        title="Doorbell",
        icon="legacy-bell",
    )

    assert not result.error
    assert result.data["item"]["title"] == "Doorbell"
    assert result.data["item"]["icon"] == "legacy-bell"

    result = await async_call_tool(
        hass,
        "spook__update_sidebar_item",
        hass_admin_user,
        url_path="bell",
        icon="other-bell",
    )

    assert result.error
    assert "not an icon" in result.data["error"]


@pytest.mark.usefixtures("set_up_spook")
async def test_a_shortcut_is_no_item_to_change(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a shortcut sends a model to the tool for shortcuts."""
    async_get_sidebar_shortcuts(hass).async_create(**TOOLS, require_admin=True)

    result = await async_call_tool(
        hass,
        "spook__update_sidebar_item",
        hass_admin_user,
        url_path="config/tools",
        title="Hammer",
    )

    assert result.error
    assert "spook__update_sidebar_shortcut" in result.data["error"]
    assert "config/tools" not in _panel_changes(hass)


@pytest.mark.usefixtures("set_up_spook")
async def test_creating_a_shortcut(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a shortcut is in the sidebar, tidied, and for administrators."""
    result = await async_call_tool(
        hass,
        "spook__create_sidebar_shortcut",
        hass_admin_user,
        title=" Tools ",
        icon="mdi:hammer",
        path="/config/tools/",
    )

    assert not result.error
    shortcut = result.data["shortcut"]
    assert (shortcut["title"], shortcut["path"], shortcut["require_admin"]) == (
        "Tools",
        "config/tools",
        True,
    )
    assert shortcut["registered"] is True
    panel = hass.data[frontend.DATA_PANELS]["config/tools"]
    assert panel.component_name == COMPONENT_NAME


@pytest.mark.parametrize(
    ("fields", "says"),
    [
        ({"path": "https://example.com/x"}, "two parts"),
        ({"path": "history"}, "two parts"),
        ({"path": "nope/page"}, "address bar"),
        ({"title": "  "}, "needs a title"),
        ({"icon": "hammer"}, "not an icon"),
    ],
)
@pytest.mark.usefixtures("set_up_spook")
async def test_a_shortcut_that_cannot_be(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    fields: dict[str, str],
    says: str,
) -> None:
    """Test a shortcut that cannot be says why, and what to do instead."""
    result = await async_call_tool(
        hass,
        "spook__create_sidebar_shortcut",
        hass_admin_user,
        **{**TOOLS, **fields},
    )

    assert result.error
    assert says in result.data["error"]
    assert async_get_sidebar_shortcuts(hass).shortcuts() == []


@pytest.mark.usefixtures("set_up_spook")
async def test_changing_a_shortcut(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test only what is given changes, in the sidebar too."""
    created = async_get_sidebar_shortcuts(hass).async_create(
        **TOOLS, require_admin=True
    )

    result = await async_call_tool(
        hass,
        "spook__update_sidebar_shortcut",
        hass_admin_user,
        shortcut_id=created.shortcut_id,
        path="config/logs",
        require_admin=False,
    )

    assert not result.error
    assert result.data["changed"] is True
    shortcut = result.data["shortcut"]
    assert (shortcut["title"], shortcut["path"], shortcut["require_admin"]) == (
        "Tools",
        "config/logs",
        False,
    )
    panels = hass.data[frontend.DATA_PANELS]
    assert "config/tools" not in panels
    assert panels["config/logs"].sidebar_title == "Tools"

    result = await async_call_tool(
        hass,
        "spook__update_sidebar_shortcut",
        hass_admin_user,
        shortcut_id=created.shortcut_id,
        title="Tools",
    )
    assert result.data["changed"] is False


@pytest.mark.parametrize(
    ("fields", "says"),
    [
        ({"shortcut_id": "nope", "title": "Nope"}, "no such sidebar shortcut"),
        ({}, "Nothing to change"),
        ({"path": "history/x", "icon": "ghost"}, "not an icon"),
        ({"path": "config"}, "two parts"),
    ],
)
@pytest.mark.usefixtures("set_up_spook")
async def test_a_change_a_shortcut_cannot_take(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    fields: dict[str, str],
    says: str,
) -> None:
    """Test a change that cannot be says why, and changes nothing."""
    created = async_get_sidebar_shortcuts(hass).async_create(
        **TOOLS, require_admin=True
    )
    result = await async_call_tool(
        hass,
        "spook__update_sidebar_shortcut",
        hass_admin_user,
        **{"shortcut_id": created.shortcut_id, **fields},
    )

    assert result.error
    assert says in result.data["error"]
    assert async_get_sidebar_shortcuts(hass).shortcuts() == [created]


@pytest.mark.usefixtures("set_up_spook")
async def test_deleting_a_shortcut(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a shortcut leaves the sidebar, and a second time says it is gone."""
    created = async_get_sidebar_shortcuts(hass).async_create(
        **TOOLS, require_admin=True
    )

    result = await async_call_tool(
        hass,
        "spook__delete_sidebar_shortcut",
        hass_admin_user,
        shortcut_id=created.shortcut_id,
    )

    assert not result.error
    assert "config/tools" not in hass.data[frontend.DATA_PANELS]

    result = await async_call_tool(
        hass,
        "spook__delete_sidebar_shortcut",
        hass_admin_user,
        shortcut_id=created.shortcut_id,
    )
    assert result.error
    assert "no such sidebar shortcut" in result.data["error"]


@pytest.mark.parametrize(
    ("name", "args"),
    [
        ("spook__update_sidebar_item", {"url_path": "history", "title": "Graphs"}),
        ("spook__create_sidebar_shortcut", TOOLS),
        ("spook__update_sidebar_shortcut", {"shortcut_id": "x", "title": "X"}),
        ("spook__delete_sidebar_shortcut", {"shortcut_id": "x"}),
    ],
)
@pytest.mark.usefixtures("set_up_spook")
async def test_changing_needs_an_administrator(
    hass: HomeAssistant,
    hass_read_only_user: MockUser,
    name: str,
    args: dict[str, Any],
) -> None:
    """Test somebody who is not an administrator, or nobody, changes nothing.

    Reading without a user is fine, the same as the sidebar itself.
    """
    result = await async_call_tool(hass, name, hass_read_only_user, **args)
    assert result.error
    assert "administrators" in result.data["error"]

    result = await async_call_tool(hass, name, None, **args)
    assert result.error
    assert "no user" in result.data["error"]

    assert _panel_changes(hass) == {}
    assert async_get_sidebar_shortcuts(hass).shortcuts() == []
    assert not (await async_call_tool(hass, "spook__list_sidebar", None)).error
