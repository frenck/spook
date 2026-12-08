"""Tests for Spook's sidebar shortcuts, and the websocket commands that make them.

Shortcuts rest on how Home Assistant treats a panel's URL path: it takes one
of several parts without a word, lists it like any other, and refuses a path
that is taken. Those premises are pinned first, against Home Assistant
itself. The sidebar and the router that turn such a panel into a link to a
page were checked by hand in a browser, on 2026.11.3 and 2026.12.0.

The panel's other half, editing the items Home Assistant has, has no backend
of Spook's: it calls `frontend/update_panel`. Its premises are pinned here
too.
"""

from __future__ import annotations

from datetime import timedelta
import logging
from typing import TYPE_CHECKING, Any

import pytest
from pytest_homeassistant.common import async_capture_events, async_fire_time_changed

from homeassistant.components import frontend
from homeassistant.const import (
    EVENT_HOMEASSISTANT_FINAL_WRITE,
    EVENT_HOMEASSISTANT_STARTED,
    EVENT_PANELS_UPDATED,
)
from homeassistant.core import CoreState
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util

from custom_components import spook
from custom_components.spook.frontend.sidebar_shortcuts import (
    COMPONENT_NAME,
    DATA_SIDEBAR_SHORTCUTS,
    STORAGE_KEY,
    normalize_path,
    path_problem,
)

from tests.bare_spook_helpers import bare_spook

if TYPE_CHECKING:
    from pathlib import Path

    from pytest_homeassistant.common import MockConfigEntry
    from pytest_homeassistant.typing import MockHAClientWebSocket, WebSocketGenerator

    from homeassistant.core import HomeAssistant

LIST = "spook/sidebar_shortcuts/list"
CREATE = "spook/sidebar_shortcuts/create"
UPDATE = "spook/sidebar_shortcuts/update"
DELETE = "spook/sidebar_shortcuts/delete"

TOOLS = {
    "title": "Tools",
    "icon": "mdi:hammer",
    "path": "config/tools",
    "require_admin": True,
}


@pytest.fixture(name="set_up_spook")
async def fixture_set_up_spook(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    skip_dependency_setup: None,
) -> Any:
    """Return what sets Spook up bare, with the frontend and its Settings panel.

    The frontend's files are not installed for the tests, so it gets an
    empty development checkout. Panels do not care either way. Settings is
    registered the way the config integration registers it, without setting
    up everything that integration brings along.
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
    return bare_spook(hass, monkeypatch)


def _panels(hass: HomeAssistant) -> dict[str, frontend.Panel]:
    """Return the panels Home Assistant has, by their URL path."""
    return hass.data[frontend.DATA_PANELS]


async def _ask(
    client: MockHAClientWebSocket, message: dict[str, Any]
) -> dict[str, Any]:
    """Send one command, and return Home Assistant's answer to it."""
    await client.send_json_auto_id(message)
    return await client.receive_json()


async def _create(client: MockHAClientWebSocket, **fields: Any) -> dict[str, Any]:
    """Add a shortcut, the tools one with these changes, and return the answer."""
    return await _ask(client, {"type": CREATE, **TOOLS, **fields})


def _store(hass_storage: dict[str, Any], *shortcuts: dict[str, Any]) -> None:
    """Put these shortcuts on disk, the way Spook writes them down."""
    hass_storage[STORAGE_KEY] = {
        "version": 1,
        "key": STORAGE_KEY,
        "data": {"shortcuts": list(shortcuts)},
    }


async def _start(hass: HomeAssistant) -> None:
    """Let Home Assistant finish starting, after it was set to not running."""
    hass.set_state(CoreState.running)
    hass.bus.async_fire(EVENT_HOMEASSISTANT_STARTED)
    await hass.async_block_till_done()


async def _get_panels(client: MockHAClientWebSocket) -> dict[str, Any]:
    """Return the panels the way the frontend gets them for its sidebar."""
    response = await _ask(client, {"type": "get_panels"})
    assert response["success"], response
    return response["result"]


async def test_premise_home_assistant_lists_a_path_of_several_parts(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test Home Assistant takes `config/tools` as a panel's path, and lists it.

    The whole trick. Should Home Assistant start checking the path, this is
    where it shows, before anybody's sidebar does.
    """
    await set_up_spook()
    frontend.async_register_built_in_panel(
        hass, "mock", "Mock", "mdi:ghost", frontend_url_path="config/mock"
    )
    client = await hass_ws_client(hass)

    panel = (await _get_panels(client))["config/mock"]
    assert panel["url_path"] == "config/mock"
    assert panel["title"] == "Mock"
    assert panel["show_in_sidebar"] is True


async def test_premise_home_assistant_refuses_a_taken_path(
    hass: HomeAssistant, set_up_spook: Any
) -> None:
    """Test Home Assistant refuses a second panel at a path, unless updating.

    Spook's shortcut at a path somebody else has stays out of the way on
    this, and changes its own with `update`.
    """
    await set_up_spook()

    with pytest.raises(ValueError, match="Overwriting panel history"):
        frontend.async_register_built_in_panel(
            hass, COMPONENT_NAME, "Mine", "mdi:ghost", frontend_url_path="history"
        )
    assert _panels(hass)["history"].component_name == "history"


async def test_premise_update_panel_changes_any_panel(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test `frontend/update_panel` changes a panel that is no dashboard.

    The panel's page for editing sidebar items calls it for every panel,
    History among them, where Home Assistant's own screen only offers it for
    dashboards. All four fields, and null puts each back.
    """
    await set_up_spook()
    client = await hass_ws_client(hass)

    response = await _ask(
        client,
        {
            "type": "frontend/update_panel",
            "url_path": "history",
            "title": "Graphs",
            "icon": "mdi:chart-line",
            "require_admin": True,
            "show_in_sidebar": False,
        },
    )
    assert response["success"], response
    history = (await _get_panels(client))["history"]
    assert (
        history["title"],
        history["icon"],
        history["require_admin"],
        history["show_in_sidebar"],
    ) == ("Graphs", "mdi:chart-line", True, False)

    response = await _ask(
        client,
        {
            "type": "frontend/update_panel",
            "url_path": "history",
            "title": None,
            "icon": None,
            "require_admin": None,
            "show_in_sidebar": None,
        },
    )
    assert response["success"], response
    history = (await _get_panels(client))["history"]
    assert (
        history["title"],
        history["icon"],
        history["require_admin"],
        history["show_in_sidebar"],
    ) == ("history", "mdi:chart-box", False, True)


async def test_a_shortcut_is_a_panel_in_the_sidebar(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test a new shortcut is a panel at its path, the way the sidebar reads it."""
    await set_up_spook()
    client = await hass_ws_client(hass)

    response = await _create(client, path="/config/tools/")

    assert response["success"], response
    [shortcut] = response["result"]["shortcuts"]
    assert shortcut == {
        "shortcut_id": shortcut["shortcut_id"],
        "title": "Tools",
        "icon": "mdi:hammer",
        "path": "config/tools",
        "require_admin": True,
        "registered": True,
    }

    panel = (await _get_panels(client))["config/tools"]
    assert panel["component_name"] == COMPONENT_NAME
    assert panel["title"] == "Tools"
    assert panel["icon"] == "mdi:hammer"
    assert panel["require_admin"] is True
    assert panel["show_in_sidebar"] is True

    response = await _ask(client, {"type": LIST})
    assert response["result"]["shortcuts"] == [shortcut]


async def test_an_admin_only_shortcut_is_not_there_for_other_users(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
    set_up_spook: Any,
) -> None:
    """Test Home Assistant keeps an admin only shortcut from other users.

    And one for everybody is there for them too.
    """
    await set_up_spook()
    admin = await hass_ws_client(hass)
    await _create(admin)
    await _create(
        admin, title="Activity", path="history/everything", require_admin=False
    )

    user = await hass_ws_client(hass, hass_read_only_access_token)
    panels = await _get_panels(user)

    assert "config/tools" not in panels
    assert "history/everything" in panels


@pytest.mark.parametrize(
    ("path", "problem"),
    [
        ("https://example.com/config", "invalid"),
        ("//example.com/config", "invalid"),
        ("javascript:alert(1)", "invalid"),
        ("config/tools?tab=template", "invalid"),
        ("config/tools#template", "invalid"),
        ("config/../history", "invalid"),
        ("config/%2e%2e/history", "invalid"),
        ("config//tools", "invalid"),
        ("config/to ols", "invalid"),
        ("", "invalid"),
        ("/", "invalid"),
        ("config", "one_part"),
        ("/history/", "one_part"),
        ("spook-nothing/page", "unknown_page"),
    ],
)
async def test_a_path_that_cannot_be_a_shortcut_is_refused(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    path: str,
    problem: str,
) -> None:
    """Test a path that is no page inside Home Assistant is refused, with why.

    Nothing is added, and the sidebar stays as it is.
    """
    await set_up_spook()
    client = await hass_ws_client(hass)
    panels_before = set(_panels(hass))

    response = await _create(client, path=path)

    assert not response["success"]
    assert response["error"]["code"] == problem
    assert set(_panels(hass)) == panels_before
    assert (await _ask(client, {"type": LIST}))["result"] == {"shortcuts": []}


async def test_a_taken_path_is_refused(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test a path a panel or another shortcut has already is refused."""
    await set_up_spook()
    frontend.async_register_built_in_panel(
        hass, "custom", "Logs", "mdi:math-log", frontend_url_path="config/logs"
    )
    client = await hass_ws_client(hass)
    await _create(client)

    for path in ("config/logs", "config/tools", "/config/tools/"):
        response = await _create(client, path=path)
        assert response["error"]["code"] == "taken", path

    assert _panels(hass)["config/logs"].component_name == "custom"


@pytest.mark.parametrize(
    "fields",
    [
        {"title": "   "},
        {"title": ""},
        {"icon": "hammer"},
        {"icon": ""},
        {"require_admin": "maybe"},
    ],
)
async def test_a_shortcut_needs_a_title_and_an_icon(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    fields: dict[str, Any],
) -> None:
    """Test a shortcut without a title, or with an icon that is none, is refused.

    The sidebar leaves out a panel without a title.
    """
    await set_up_spook()
    client = await hass_ws_client(hass)

    response = await _create(client, **fields)

    assert response["error"]["code"] == "invalid_format"
    assert "config/tools" not in _panels(hass)


async def test_changing_a_shortcut_changes_it_in_the_sidebar(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test a new title, icon or path shows in the sidebar.

    A new path moves the panel: nothing stays behind at the old one.
    """
    await set_up_spook()
    client = await hass_ws_client(hass)
    shortcut_id = (await _create(client))["result"]["shortcuts"][0]["shortcut_id"]

    response = await _ask(
        client,
        {
            "type": UPDATE,
            "shortcut_id": shortcut_id,
            **TOOLS,
            "title": "Templates",
            "icon": "mdi:code-braces",
            "require_admin": False,
        },
    )
    assert response["success"], response
    panel = _panels(hass)["config/tools"]
    assert (panel.sidebar_title, panel.sidebar_icon, panel.require_admin) == (
        "Templates",
        "mdi:code-braces",
        False,
    )

    response = await _ask(
        client,
        {
            "type": UPDATE,
            "shortcut_id": shortcut_id,
            **TOOLS,
            "path": "config/tools/template",
        },
    )
    assert response["success"], response
    assert "config/tools" not in _panels(hass)
    assert _panels(hass)["config/tools/template"].sidebar_title == "Tools"
    [shortcut] = response["result"]["shortcuts"]
    assert shortcut["shortcut_id"] == shortcut_id
    assert shortcut["path"] == "config/tools/template"


async def test_a_change_leaves_alone_what_it_does_not_name(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test a new title sent alone keeps the shortcut admin only.

    Another administrator can make it admin only after somebody opened the
    form. That form sends only what it changed, never the old
    `require_admin: false` along with a new name.
    """
    await set_up_spook()
    client = await hass_ws_client(hass)
    shortcut_id = (await _create(client, require_admin=False))["result"]["shortcuts"][
        0
    ]["shortcut_id"]
    response = await _ask(
        client, {"type": UPDATE, "shortcut_id": shortcut_id, "require_admin": True}
    )
    assert response["success"], response

    response = await _ask(
        client, {"type": UPDATE, "shortcut_id": shortcut_id, "title": "Templates"}
    )

    assert response["success"], response
    [shortcut] = response["result"]["shortcuts"]
    assert (shortcut["title"], shortcut["icon"], shortcut["path"]) == (
        "Templates",
        "mdi:hammer",
        "config/tools",
    )
    assert shortcut["require_admin"] is True
    assert _panels(hass)["config/tools"].require_admin is True


async def test_a_shortcut_keeps_its_own_path(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test changing only the title does not find the shortcut's path taken."""
    await set_up_spook()
    client = await hass_ws_client(hass)
    shortcut_id = (await _create(client))["result"]["shortcuts"][0]["shortcut_id"]

    response = await _ask(
        client,
        {"type": UPDATE, "shortcut_id": shortcut_id, **TOOLS, "path": "/config/tools"},
    )

    assert response["success"], response


async def test_a_changed_path_is_checked_too(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test a shortcut moved to a path that cannot be one stays where it was."""
    await set_up_spook()
    client = await hass_ws_client(hass)
    shortcut_id = (await _create(client))["result"]["shortcuts"][0]["shortcut_id"]

    response = await _ask(
        client,
        {"type": UPDATE, "shortcut_id": shortcut_id, **TOOLS, "path": "history"},
    )

    assert response["error"]["code"] == "one_part"
    assert _panels(hass)["config/tools"].sidebar_title == "Tools"
    assert _panels(hass)["history"].component_name == "history"


async def test_removing_a_shortcut_takes_it_out_of_the_sidebar(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test a removed shortcut is gone, and removing it twice says so."""
    await set_up_spook()
    client = await hass_ws_client(hass)
    shortcut_id = (await _create(client))["result"]["shortcuts"][0]["shortcut_id"]

    response = await _ask(client, {"type": DELETE, "shortcut_id": shortcut_id})

    assert response["result"] == {"shortcuts": []}
    assert "config/tools" not in _panels(hass)

    response = await _ask(client, {"type": DELETE, "shortcut_id": shortcut_id})
    assert response["error"]["code"] == "not_found"

    response = await _ask(client, {"type": UPDATE, "shortcut_id": shortcut_id, **TOOLS})
    assert response["error"]["code"] == "not_found"


@pytest.mark.parametrize(
    "message",
    [
        {"type": LIST},
        {"type": CREATE, **TOOLS},
        {"type": UPDATE, "shortcut_id": "01J000", **TOOLS},
        {"type": DELETE, "shortcut_id": "01J000"},
    ],
)
async def test_only_an_administrator_may(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
    set_up_spook: Any,
    message: dict[str, Any],
) -> None:
    """Test a user without admin rights is refused before anything happens."""
    await set_up_spook()
    client = await hass_ws_client(hass, hass_read_only_access_token)

    response = await _ask(client, message)

    assert response["error"]["code"] == "unauthorized"
    assert "config/tools" not in _panels(hass)


async def test_unloading_takes_the_shortcuts_away_and_a_reload_brings_them_back(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test a shortcut is in the sidebar only while Spook is loaded.

    One made a moment before the reload is back too: the shortcuts are kept
    across reloads, not read from a disk that may be seconds behind.
    """
    entry: MockConfigEntry = await set_up_spook()
    client = await hass_ws_client(hass)
    await _create(client)

    assert await hass.config_entries.async_unload(entry.entry_id)
    await hass.async_block_till_done()
    assert "config/tools" not in _panels(hass)

    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    assert _panels(hass)["config/tools"].sidebar_title == "Tools"


async def test_shortcuts_are_written_down_and_read_back(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_storage: dict[str, Any],
    set_up_spook: Any,
) -> None:
    """Test a shortcut goes to disk, in the shape a restart reads back."""
    await set_up_spook()
    client = await hass_ws_client(hass)
    shortcut_id = (await _create(client))["result"]["shortcuts"][0]["shortcut_id"]

    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(minutes=1))
    await hass.async_block_till_done()

    assert hass_storage[STORAGE_KEY]["data"] == {
        "shortcuts": [
            {
                "shortcut_id": shortcut_id,
                "title": "Tools",
                "icon": "mdi:hammer",
                "path": "config/tools",
                "require_admin": True,
            }
        ]
    }


async def test_shortcuts_are_loaded_before_assistants_can_change_them(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    set_up_spook: Any,
) -> None:
    """Test the shortcuts are read from disk before Spook's API for assistants.

    A tool can add a shortcut as soon as the API is there. One added to a
    list that is not written down yet would be lost once the one from disk
    took its place.
    """
    written_down_when_the_api_came: list[bool] = []
    original = spook.async_setup_llm_api

    async def _async_setup_llm_api(*args: Any) -> None:
        shortcuts = hass.data.get(DATA_SIDEBAR_SHORTCUTS)
        written_down_when_the_api_came.append(
            shortcuts is not None and shortcuts.is_written_down
        )
        await original(*args)

    monkeypatch.setattr(spook, "async_setup_llm_api", _async_setup_llm_api)
    await set_up_spook()

    assert written_down_when_the_api_came == [True]


async def test_a_file_from_disk_is_read_with_care(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    caplog: pytest.LogCaptureFixture,
    set_up_spook: Any,
) -> None:
    """Test shortcuts from disk are in the sidebar, minus what makes no sense.

    A file edited by hand can hold anything. A shortcut of one part would be
    a page of its own, which Home Assistant would try to load.
    """
    good = {
        "shortcut_id": "01J000",
        "title": "Logs",
        "icon": "mdi:math-log",
        "path": "config/logs",
        "require_admin": True,
    }
    hass_storage[STORAGE_KEY] = {
        "version": 1,
        "key": STORAGE_KEY,
        "data": {
            "shortcuts": [
                good,
                good | {"title": "Twice"},
                good | {"shortcut_id": "01J001", "path": "nothing"},
                good | {"shortcut_id": "01J002", "path": "https://example.com/x"},
                good | {"shortcut_id": "01J003", "require_admin": "yes"},
                good | {"shortcut_id": "01J004", "title": ""},
                good | {"shortcut_id": "01J005", "title": "   "},
                good | {"shortcut_id": "01J006", "icon": "math-log"},
                good
                | {
                    "shortcut_id": "01J007",
                    "title": " Tools ",
                    "icon": " mdi:hammer ",
                    "path": "/config/tools/",
                },
                "config/tools",
            ]
        },
    }

    with caplog.at_level(logging.DEBUG, logger="custom_components.spook"):
        await set_up_spook()

    assert [
        shortcut.shortcut_id
        for shortcut in hass.data[DATA_SIDEBAR_SHORTCUTS].shortcuts()
    ] == ["01J000", "01J007"]
    assert _panels(hass)["config/logs"].sidebar_title == "Logs"
    assert _panels(hass)["config/tools"].sidebar_title == "Tools"
    assert _panels(hass)["config/tools"].sidebar_icon == "mdi:hammer"
    assert "nothing" not in _panels(hass)
    assert "dropped 8 sidebar shortcuts" in caplog.text


async def test_a_path_somebody_else_has_stays_theirs(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_storage: dict[str, Any],
    caplog: pytest.LogCaptureFixture,
    set_up_spook: Any,
) -> None:
    """Test a shortcut whose path a panel had first stays out of the sidebar.

    Like a `panel_custom` in YAML for the same page. That panel stays, also
    when Spook unloads, and the list says the shortcut is not in the sidebar.
    """
    frontend.async_register_built_in_panel(
        hass, "custom", "Theirs", "mdi:math-log", frontend_url_path="config/logs"
    )
    hass_storage[STORAGE_KEY] = {
        "version": 1,
        "key": STORAGE_KEY,
        "data": {
            "shortcuts": [
                {
                    "shortcut_id": "01J000",
                    "title": "Mine",
                    "icon": "mdi:ghost",
                    "path": "config/logs",
                    "require_admin": True,
                }
            ]
        },
    }

    hass.data[frontend.DATA_PANELS_CONFIG]["config/logs"] = {"icon": "mdi:file"}

    entry: MockConfigEntry = await set_up_spook()

    assert _panels(hass)["config/logs"].sidebar_title == "Theirs"
    assert hass.data[frontend.DATA_PANELS_CONFIG]["config/logs"] == {"icon": "mdi:file"}
    assert "something else has a page at /config/logs" in caplog.text
    client = await hass_ws_client(hass)
    [shortcut] = (await _ask(client, {"type": LIST}))["result"]["shortcuts"]
    assert shortcut["registered"] is False

    assert await hass.config_entries.async_unload(entry.entry_id)
    await hass.async_block_till_done()
    assert _panels(hass)["config/logs"].sidebar_title == "Theirs"


async def test_a_panel_put_over_a_shortcut_stays_theirs(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test a panel another integration puts over a shortcut is left alone.

    With `update=True`, Home Assistant hands the path over without asking
    whose it was. Changing the shortcut does not put it back over theirs,
    and removing it does not take theirs away. Every frontend still hears
    of each, once.
    """
    await set_up_spook()
    client = await hass_ws_client(hass)
    shortcut_id = (await _create(client))["result"]["shortcuts"][0]["shortcut_id"]
    frontend.async_register_built_in_panel(
        hass,
        "custom",
        "Theirs",
        "mdi:math-log",
        frontend_url_path="config/tools",
        update=True,
    )
    updates = async_capture_events(hass, EVENT_PANELS_UPDATED)

    response = await _ask(
        client, {"type": UPDATE, "shortcut_id": shortcut_id, "title": "Mine"}
    )

    assert response["success"], response
    [shortcut] = response["result"]["shortcuts"]
    assert shortcut["title"] == "Mine"
    assert shortcut["registered"] is False
    assert _panels(hass)["config/tools"].sidebar_title == "Theirs"
    assert len(updates) == 1

    updates.clear()
    response = await _ask(client, {"type": DELETE, "shortcut_id": shortcut_id})

    assert response["result"] == {"shortcuts": []}
    assert _panels(hass)["config/tools"].sidebar_title == "Theirs"
    assert len(updates) == 1


async def test_unloading_leaves_a_panel_put_over_a_shortcut(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test unloading Spook leaves a panel put over a shortcut in place.

    The shortcut is kept, and gives way at the next start like any other
    whose path is taken.
    """
    entry: MockConfigEntry = await set_up_spook()
    client = await hass_ws_client(hass)
    await _create(client)
    frontend.async_register_built_in_panel(
        hass,
        "custom",
        "Theirs",
        "mdi:math-log",
        frontend_url_path="config/tools",
        update=True,
    )

    assert await hass.config_entries.async_unload(entry.entry_id)
    await hass.async_block_till_done()

    assert _panels(hass)["config/tools"].sidebar_title == "Theirs"
    assert len(hass.data[DATA_SIDEBAR_SHORTCUTS].shortcuts()) == 1


async def test_shortcuts_wait_for_home_assistant_to_start(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_storage: dict[str, Any],
    set_up_spook: Any,
) -> None:
    """Test a panel that registers after Spook set up keeps its path.

    Like a `panel_custom` in YAML, set up after Spook. Had Spook's shortcut
    been there first, that panel would fail, and somebody else's page with
    it. So the shortcuts wait for Home Assistant to start, and the one whose
    path is taken gives way. The changes kept for that panel stay too.
    """
    _store(
        hass_storage,
        {
            "shortcut_id": "01J000",
            "title": "Mine",
            "icon": "mdi:ghost",
            "path": "config/logs",
            "require_admin": True,
        },
        {
            "shortcut_id": "01J001",
            "title": "Tools",
            "icon": "mdi:hammer",
            "path": "config/tools",
            "require_admin": True,
        },
    )
    hass.data[frontend.DATA_PANELS_CONFIG]["config/logs"] = {"icon": "mdi:file"}
    hass.set_state(CoreState.not_running)

    await set_up_spook()
    assert "config/tools" not in _panels(hass)
    frontend.async_register_built_in_panel(
        hass, "custom", "Theirs", "mdi:math-log", frontend_url_path="config/logs"
    )
    await _start(hass)

    assert _panels(hass)["config/logs"].sidebar_title == "Theirs"
    assert hass.data[frontend.DATA_PANELS_CONFIG]["config/logs"] == {"icon": "mdi:file"}
    assert _panels(hass)["config/tools"].sidebar_title == "Tools"
    client = await hass_ws_client(hass)
    shortcuts = (await _ask(client, {"type": LIST}))["result"]["shortcuts"]
    assert [shortcut["registered"] for shortcut in shortcuts] == [False, True]


async def test_unloading_before_start_leaves_nothing_behind(
    hass: HomeAssistant, hass_storage: dict[str, Any], set_up_spook: Any
) -> None:
    """Test a Spook unloaded before Home Assistant started puts nothing there."""
    _store(
        hass_storage,
        {
            "shortcut_id": "01J001",
            "title": "Tools",
            "icon": "mdi:hammer",
            "path": "config/tools",
            "require_admin": True,
        },
    )
    hass.set_state(CoreState.not_running)
    entry: MockConfigEntry = await set_up_spook()

    assert await hass.config_entries.async_unload(entry.entry_id)
    await _start(hass)

    assert "config/tools" not in _panels(hass)


async def test_a_shortcut_out_of_the_sidebar_still_tells_the_frontends(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_storage: dict[str, Any],
    set_up_spook: Any,
) -> None:
    """Test changing a shortcut with no panel tells every frontend all the same.

    Its panel does not change, so Home Assistant would tell nobody, and
    Spook's page in another tab would keep showing it as it was. One with a
    panel is told by Home Assistant, once.
    """
    frontend.async_register_built_in_panel(
        hass, "custom", "Theirs", "mdi:math-log", frontend_url_path="config/logs"
    )
    _store(
        hass_storage,
        {
            "shortcut_id": "01J000",
            "title": "Mine",
            "icon": "mdi:ghost",
            "path": "config/logs",
            "require_admin": True,
        },
    )
    await set_up_spook()
    client = await hass_ws_client(hass)
    updates = async_capture_events(hass, EVENT_PANELS_UPDATED)

    response = await _ask(
        client, {"type": UPDATE, "shortcut_id": "01J000", "title": "Logs"}
    )
    assert response["success"], response
    assert len(updates) == 1

    updates.clear()
    response = await _ask(client, {"type": DELETE, "shortcut_id": "01J000"})
    assert response["success"], response
    assert len(updates) == 1

    updates.clear()
    response = await _create(client)
    assert response["success"], response
    assert len(updates) == 1


async def test_changes_left_at_a_free_path_do_not_change_a_shortcut(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
    set_up_spook: Any,
) -> None:
    """Test changes made for a panel that had the path before are let go.

    Home Assistant keeps them by path after that panel is gone, like a
    `panel_custom` taken out of YAML, and puts them over a new panel there.
    The admin only shortcut stays admin only, and shows under its own name.
    """
    await set_up_spook()
    admin = await hass_ws_client(hass)
    frontend.async_register_built_in_panel(
        hass, "custom", "Theirs", "mdi:math-log", frontend_url_path="config/tools"
    )
    response = await _ask(
        admin,
        {
            "type": "frontend/update_panel",
            "url_path": "config/tools",
            "title": "Old",
            "require_admin": False,
            "show_in_sidebar": False,
        },
    )
    assert response["success"], response
    frontend.async_remove_panel(hass, "config/tools")

    response = await _create(admin)

    assert response["success"], response
    assert "config/tools" not in hass.data[frontend.DATA_PANELS_CONFIG]
    panel = (await _get_panels(admin))["config/tools"]
    assert (panel["title"], panel["require_admin"], panel["show_in_sidebar"]) == (
        "Tools",
        True,
        True,
    )
    user = await hass_ws_client(hass, hass_read_only_access_token)
    assert "config/tools" not in await _get_panels(user)


async def test_removing_spook_removes_the_shortcuts(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_storage: dict[str, Any],
    set_up_spook: Any,
) -> None:
    """Test removing Spook takes the shortcuts off disk and out of the sidebar.

    For good: the save still waiting does not put them back.
    """
    entry: MockConfigEntry = await set_up_spook()
    client = await hass_ws_client(hass)
    await _create(client)
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(minutes=1))
    await hass.async_block_till_done()
    assert STORAGE_KEY in hass_storage
    await _create(client, path="config/logs")

    await hass.config_entries.async_remove(entry.entry_id)
    await hass.async_block_till_done()
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(minutes=1))
    hass.bus.async_fire(EVENT_HOMEASSISTANT_FINAL_WRITE)
    await hass.async_block_till_done()

    assert STORAGE_KEY not in hass_storage
    assert DATA_SIDEBAR_SHORTCUTS not in hass.data
    assert "config/tools" not in _panels(hass)
    assert "config/logs" not in _panels(hass)


@pytest.mark.parametrize(
    ("typed", "normalized"),
    [
        ("config/tools", "config/tools"),
        ("/config/tools", "config/tools"),
        ("  /config/tools/  ", "config/tools"),
        ("//example.com", "/example.com"),
    ],
)
def test_normalize_path(typed: str, normalized: str) -> None:
    """Test a path from the address bar becomes the way a panel keeps it.

    One slash in front goes, a second stays, so the check refuses it.
    """
    assert normalize_path(typed) == normalized
    assert (
        path_problem(normalized, {"config"}, set()) is None
        or normalized == "/example.com"
    )
