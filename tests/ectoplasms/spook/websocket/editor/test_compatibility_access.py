"""Access checks across editor commands."""

from __future__ import annotations

from importlib import import_module
from typing import TYPE_CHECKING, Any

import pytest

from homeassistant.components.websocket_api import DOMAIN as WEBSOCKET_API_DOMAIN

from custom_components.spook.const import SPOOK_PACKAGE, SPOOK_ROOT
from tests.ectoplasms.spook.websocket.editor.requests import (
    ADDRESSES,
    DOCUMENT_CATEGORIES,
    CATEGORY_OPTIONS,
    DASHBOARD_ICON,
    EDIT_CATEGORY,
    CHANGE_CATEGORY,
    ICON_OPTIONS,
    CHANGE_ICON,
    LABEL_OPTIONS,
    CHANGE_LABELS,
    IGNORED,
    CHANGE_IGNORED,
    CREATE_HELPER,
    HELPER_HINTS,
    FILL_IN_BLUEPRINT,
    CHECK,
    CREATE_AUTOMATION,
    CREATE_SCRIPT,
    VALIDATE,
    AUDIT,
    SEARCH,
    FILES,
    OWNERSHIP,
    OPEN_AUTOMATION,
    SAVE_AUTOMATION,
    OPEN_SCRIPT,
    SAVE_SCRIPT,
    OPEN_DASHBOARD,
    LINKED_RUNS,
    ENTITY_RUNS,
    RECENT_RUNS,
    RUN_ENDING,
    WHY,
    WHY_NOT,
    DRY_RUN,
    RUN_NOW,
    TARGET_REGISTRY,
    STRUCTURE,
    PLATFORM_SCHEMA,
    ACTION_SCHEMA,
    FUNCTIONS,
    ICONS,
    NOTES,
    SAVE_DASHBOARD,
    ask,
)

if TYPE_CHECKING:
    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

EDITOR_COMMANDS = SPOOK_ROOT / "ectoplasms/spook/websocket/editor"


async def test_every_command_is_for_administrators(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
    editor_home: ConfigEntry,
) -> None:
    """Nobody else gets past the door of any command, also of one added later.

    The commands come from the folder and not from a list, so nobody has to
    remember to add one here.
    """
    _ = editor_home
    commands = []
    for file in sorted(EDITOR_COMMANDS.rglob("*.py")):
        if file.name != "__init__.py":
            module = ".".join(file.relative_to(SPOOK_ROOT).with_suffix("").parts)
            command = import_module(f"{SPOOK_PACKAGE}.{module}").SpookWebSocketCommand
            commands.append(command.command)
    assert commands

    # What a command wants to know does not matter here. Without its schema,
    # each one takes a message that says nothing.
    handlers = hass.data[WEBSOCKET_API_DOMAIN]
    for name in commands:
        handler, _schema = handlers[name]
        handlers[name] = (handler, False)

    client = await hass_ws_client(hass, hass_read_only_access_token)
    answers = {name: await ask(client, {"type": name}) for name in commands}

    assert {
        name: answer.get("error", {}).get("code") for name, answer in answers.items()
    } == dict.fromkeys(commands, "unauthorized")


@pytest.mark.parametrize(
    "command",
    [
        DOCUMENT_CATEGORIES,
        CATEGORY_OPTIONS,
        DASHBOARD_ICON,
        EDIT_CATEGORY,
        CHANGE_CATEGORY,
        ICON_OPTIONS,
        CHANGE_ICON,
        LABEL_OPTIONS,
        CHANGE_LABELS,
        IGNORED,
        CHANGE_IGNORED,
        CREATE_HELPER,
        HELPER_HINTS,
        FILL_IN_BLUEPRINT,
        FILES,
        {"type": "spook/editor/redeem", "ticket": "a" * 48},
        {"type": "spook/editor/folder_list", "folders": [{"path": ""}]},
        {"type": "spook/editor/folder_look", "path": "test.yaml"},
        {"type": "spook/editor/folder_read", "path": "test.yaml"},
        {
            "type": "spook/editor/folder_write",
            "path": "test.yaml",
            "data": "",
            "expected": {"nothing": True},
        },
        {
            "type": "spook/editor/folder_upload",
            "step": {"start": "test.yaml", "size": 1},
        },
        {
            "type": "spook/editor/folder_change",
            "path": "test.yaml",
            "change": {"delete": {"folder": False}, "recursive": False},
        },
        {"type": "spook/editor/folder_search", "query": "light"},
        OWNERSHIP,
        SEARCH,
        AUDIT,
        VALIDATE,
        ADDRESSES,
        OPEN_AUTOMATION,
        CREATE_AUTOMATION,
        CREATE_SCRIPT,
        SAVE_AUTOMATION,
        OPEN_SCRIPT,
        SAVE_SCRIPT,
        {"type": "spook/editor/open_scene", "entity_id": "scene.hall"},
        {"type": "spook/editor/create_scene", "config": {}},
        {**SAVE_AUTOMATION, "type": "spook/editor/save_scene"},
        OPEN_DASHBOARD,
        {"type": "spook/editor/dashboard_routes"},
        {"type": "spook/editor/dashboard_sources"},
        SAVE_DASHBOARD,
        {
            "type": "spook/editor/rename_dashboard",
            "key": "dash-home",
            "revision": "old",
            "title": "New",
        },
        *(
            {"type": f"spook/editor/delete_{kind}", "key": "hall", "revision": "old"}
            for kind in ("automation", "script", "dashboard", "scene")
        ),
        ICONS,
        {"type": "spook/editor/icons"},
        FUNCTIONS,
        ACTION_SCHEMA,
        PLATFORM_SCHEMA,
        STRUCTURE,
        ENTITY_RUNS,
        WHY,
        WHY_NOT,
        DRY_RUN,
        RUN_NOW,
        LINKED_RUNS,
        RECENT_RUNS,
        RUN_ENDING,
        {"type": "spook/editor/find", "query": "lamp"},
        {"type": "spook/editor/esphome_nodes"},
        {"type": "spook/editor/debug_scope", "domain": "script", "item_id": "hall"},
        TARGET_REGISTRY,
        NOTES,
    ],
)
async def test_access(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
    command: dict[str, Any],
    editor_home: ConfigEntry,
) -> None:
    """Even a second socket of the same administrator must negotiate for itself."""
    other = await hass_ws_client(hass, hass_read_only_access_token)
    assert (await ask(other, command))["error"]["code"] == "unauthorized"
    client = await hass_ws_client(hass)
    assert (await ask(client, CHECK))["success"]
    assert (await ask(await hass_ws_client(hass), command))["error"][
        "code"
    ] == "negotiation_required"
    await ask(client, {**CHECK, "protocol_min": 2, "protocol_max": 2})
    assert (await ask(client, command))["error"]["code"] == "negotiation_required"
    await ask(client, CHECK)
    await ask(client, {**CHECK, "version": ""})
    assert (await ask(client, command))["error"]["code"] == "negotiation_required"
    await ask(client, CHECK)
    assert await hass.config_entries.async_unload(editor_home.entry_id)
    assert (await ask(client, command))["error"]["code"] == "not_loaded"
    assert await hass.config_entries.async_setup(editor_home.entry_id)
    await hass.async_block_till_done()
    assert (await ask(client, command))["error"]["code"] == "negotiation_required"
