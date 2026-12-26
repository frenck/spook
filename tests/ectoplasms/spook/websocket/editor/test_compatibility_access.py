"""Access checks across editor commands."""

from __future__ import annotations

from importlib import import_module
from typing import TYPE_CHECKING, Any

import pytest

from homeassistant.components.websocket_api import DOMAIN as WEBSOCKET_API_DOMAIN

from custom_components.spook.const import SPOOK_PACKAGE, SPOOK_ROOT
from tests.ectoplasms.spook.websocket.editor.folder.folder_requests import EVERYTHING
from tests.ectoplasms.spook.websocket.editor.requests import (
    CATEGORY_OPTIONS,
    CHANGE_CATEGORY,
    CHANGE_ICON,
    CHANGE_LABELS,
    CHECK,
    CREATE_HELPER,
    ICON_OPTIONS,
    LABEL_OPTIONS,
    RUN_NOW,
    ask,
)

if TYPE_CHECKING:
    from pytest_homeassistant.typing import MockHAClientWebSocket, WebSocketGenerator

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

EDITOR_COMMANDS = SPOOK_ROOT / "ectoplasms/spook/websocket/editor"

# A page in the browser has no protocol to agree on. The handshake is how an
# editor gets one.
WITHOUT_AGREEMENT = {
    f"spook/editor/{name}"
    for name in (
        "compatibility",
        "handoff",
        "handoff_template",
        "icon_provider",
        "icon_response",
        "inspect",
        "point",
        "preview_send",
        "saved_documents",
        "studio_send",
        "web_send",
    )
}

# These read what is asked before they ask for an agreement.
MESSAGES = {
    message["type"]: message for message in (CHECK, CREATE_HELPER, RUN_NOW, *EVERYTHING)
}


@pytest.fixture(name="commands")
def fixture_commands(hass: HomeAssistant, editor_home: ConfigEntry) -> list[str]:
    """Return every command there is for an editor, also one added later.

    They come from the folder and not from a list, so a new command cannot be
    forgotten here.
    """
    _ = editor_home
    commands = []
    for file in sorted(EDITOR_COMMANDS.rglob("*.py")):
        if file.name != "__init__.py":
            module = ".".join(file.relative_to(SPOOK_ROOT).with_suffix("").parts)
            command = import_module(f"{SPOOK_PACKAGE}.{module}").SpookWebSocketCommand
            commands.append(command.command)
    assert commands

    # What a command wants to know rarely matters here. Without its schema, it
    # takes a message that says nothing.
    handlers = hass.data[WEBSOCKET_API_DOMAIN]
    for name in set(commands) - MESSAGES.keys():
        handler, _schema = handlers[name]
        handlers[name] = (handler, False)
    return commands


async def _refusals(
    client: MockHAClientWebSocket, commands: list[str]
) -> dict[str, Any]:
    """Return why each command says no."""
    answers = {
        name: await ask(client, MESSAGES.get(name, {"type": name})) for name in commands
    }
    return {
        name: answer.get("error", {}).get("code") for name, answer in answers.items()
    }


async def test_every_command_is_for_administrators(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
    commands: list[str],
) -> None:
    """Nobody else gets past the door of any command."""
    client = await hass_ws_client(hass, hass_read_only_access_token)
    assert await _refusals(client, commands) == dict.fromkeys(commands, "unauthorized")


async def test_every_command_needs_an_agreement(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    commands: list[str],
    editor_home: ConfigEntry,
) -> None:
    """Even a second socket of the same administrator must negotiate for itself."""
    commands = [name for name in commands if name not in WITHOUT_AGREEMENT]
    no_agreement = dict.fromkeys(commands, "negotiation_required")

    client = await hass_ws_client(hass)
    assert (await ask(client, CHECK))["success"]
    assert await _refusals(await hass_ws_client(hass), commands) == no_agreement

    await ask(client, {**CHECK, "protocol_min": 2, "protocol_max": 2})
    assert await _refusals(client, commands) == no_agreement

    await ask(client, CHECK)
    await ask(client, {**CHECK, "version": ""})
    assert await _refusals(client, commands) == no_agreement

    await ask(client, CHECK)
    assert await hass.config_entries.async_unload(editor_home.entry_id)
    assert await _refusals(client, commands) == dict.fromkeys(commands, "not_loaded")

    assert await hass.config_entries.async_setup(editor_home.entry_id)
    await hass.async_block_till_done()
    assert await _refusals(client, commands) == no_agreement


@pytest.mark.parametrize(
    ("options", "change"),
    [
        (CATEGORY_OPTIONS, CHANGE_CATEGORY),
        (ICON_OPTIONS, CHANGE_ICON),
        (LABEL_OPTIONS, CHANGE_LABELS),
    ],
)
@pytest.mark.parametrize(
    "entity_id", ["script.handmade", "scene.hall", "automation.missing"]
)
async def test_unmanaged_documents(
    client: MockHAClientWebSocket,
    options: dict[str, Any],
    change: dict[str, Any],
    entity_id: str,
) -> None:
    """Only what the editor of Home Assistant manages has these to read or change."""
    for command in (options, change):
        result = await ask(client, {**command, "entity_id": entity_id})
        assert result["error"]["code"] == "not_editable"
