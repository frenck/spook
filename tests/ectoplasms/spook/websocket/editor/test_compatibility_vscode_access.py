"""Where VS Code may connect from, over the websocket as VS Code meets it."""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from aiohttp import WSMsgType
import pytest

from custom_components.spook.base.settings import VSCODE_ACCESS, async_get_settings
from custom_components.spook.ectoplasms.spook.editor import handoff
from tests.ectoplasms.spook.websocket.editor.requests import CHECK, ask

# pylint: disable-next=unused-import
from tests.ectoplasms.spook.websocket.editor.test_compatibility_access import (
    WITHOUT_AGREEMENT,
    _refusals,
    fixture_commands,  # noqa: F401 - every editor command, from its folder
)

if TYPE_CHECKING:
    from pytest_homeassistant.typing import MockHAClientWebSocket, WebSocketGenerator

    from homeassistant.core import HomeAssistant

# What a page in the browser hands to VS Code. A page cannot know where VS
# Code connects from, only that it never does.
HANDED_TO_VSCODE = [
    {"type": "spook/editor/handoff", "kind": "automation", "key": "hall"},
    {"type": "spook/editor/handoff_template", "template": "{{ now() }}"},
    {"type": "spook/editor/studio_send", "ticket": "0" * 48},
    {"type": "spook/editor/web_send", "session": "0" * 12, "ticket": "0" * 48},
]
SAVED_DOCUMENTS = {
    "type": "spook/editor/saved_documents",
    "ids": ["automation.hallway"],
}


def _set_access(hass: HomeAssistant, access: str) -> None:
    """Pick where VS Code may connect from, like the panel does."""
    async_get_settings(hass).async_set(choices={VSCODE_ACCESS: access})


async def _hung_up(client: MockHAClientWebSocket) -> bool:
    """Return whether Home Assistant closed the connection."""
    message = await client.receive()
    return message.type in (WSMsgType.CLOSE, WSMsgType.CLOSED, WSMsgType.CLOSING)


@pytest.mark.usefixtures("editor_home")
async def test_nowhere_refuses_the_handshake_and_says_why(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """With where to change it, in the answer and in the log.

    An extension of before this setting does not know the code. It says to
    check the logs, so the log has it too.
    """
    _set_access(hass, "nowhere")
    client = await hass_ws_client(hass)

    with caplog.at_level(logging.WARNING):
        answer = await ask(client, CHECK)

    assert not answer["success"]
    assert answer["error"]["code"] == "vscode_access_nowhere"
    assert "Spook's panel, under Settings" in answer["error"]["message"]
    assert "This home does not accept VS Code" in caplog.text
    assert "127.0.0.1" in caplog.text


async def test_nowhere_leaves_no_editor_command_that_answers(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    commands: list[str],
) -> None:
    """Every command of the editor wants the agreement nowhere gives."""
    _set_access(hass, "nowhere")
    client = await hass_ws_client(hass)
    await ask(client, CHECK)

    editor_commands = [name for name in commands if name not in WITHOUT_AGREEMENT]
    assert await _refusals(client, editor_commands) == dict.fromkeys(
        editor_commands, "negotiation_required"
    )


@pytest.mark.usefixtures("editor_home")
async def test_nowhere_hands_nothing_to_vscode(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """A page offers nothing to open, and a ticket asked anyway is refused."""
    _set_access(hass, "nowhere")
    browser = await hass_ws_client(hass)

    for message in HANDED_TO_VSCODE:
        answer = await ask(browser, message)
        assert answer["error"]["code"] == "vscode_access_nowhere", message

    assert (await ask(browser, SAVED_DOCUMENTS))["result"] == {"documents": {}}

    _set_access(hass, "home_network")
    assert (await ask(browser, SAVED_DOCUMENTS))["result"]["documents"]
    assert (await ask(browser, HANDED_TO_VSCODE[0]))["success"]


@pytest.mark.usefixtures("editor_home")
async def test_nowhere_while_reading_hands_nothing_to_vscode(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """A change while Spook reads the files holds for the answer too."""
    browser = await hass_ws_client(hass)
    reads = {
        "saved_document": handoff.saved_document,
        "saved_documents": handoff.saved_documents,
    }

    def _read_then_nowhere(name: str) -> Any:
        async def _read(*args: Any) -> Any:
            found = await reads[name](*args)
            _set_access(hass, "nowhere")
            return found

        return _read

    module = "custom_components.spook.ectoplasms.spook.websocket.editor.workspace"
    with (
        patch(f"{module}.handoff.saved_document", _read_then_nowhere("saved_document")),
        patch(
            f"{module}.saved_documents.saved_documents",
            _read_then_nowhere("saved_documents"),
        ),
    ):
        answer = await ask(browser, HANDED_TO_VSCODE[0])
        assert answer["error"]["code"] == "vscode_access_nowhere"

        _set_access(hass, "anywhere")
        answer = await ask(browser, SAVED_DOCUMENTS)
        assert answer["result"] == {"documents": {}}


@pytest.mark.usefixtures("editor_home")
async def test_the_code_editor_of_home_assistant_keeps_its_help(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """What the code editor and the panel share with VS Code needs no agreement."""
    _set_access(hass, "nowhere")
    browser = await hass_ws_client(hass)

    answer = await ask(
        browser, {"type": "spook/template/format", "template": "{{states('x')}}"}
    )

    assert answer["success"], answer


@pytest.mark.usefixtures("editor_home")
@pytest.mark.parametrize(
    ("access", "accepted"),
    [
        ("anywhere", True),
        ("home_network_tailscale", True),
        ("home_network", True),
        ("nowhere", False),
    ],
)
async def test_from_the_home_network(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    access: str,
    accepted: bool,  # noqa: FBT001
) -> None:
    """The test client connects from the machine itself: the home network."""
    _set_access(hass, access)
    client = await hass_ws_client(hass)

    assert (await ask(client, CHECK))["success"] is accepted


@pytest.mark.usefixtures("editor_home")
# Home Assistant cancels the connection, like for a revoked token, and the
# heartbeat of aiohttp's own socket is left to its timer.
@pytest.mark.parametrize("expected_lingering_timers", [True])
async def test_nowhere_while_connected_hangs_up(
    hass: HomeAssistant, client: MockHAClientWebSocket
) -> None:
    """The editor goes the moment the setting leaves it out."""
    assert (await ask(client, {"type": "spook/editor/addresses"}))["success"]

    _set_access(hass, "nowhere")
    await hass.async_block_till_done()

    assert await _hung_up(client)
    await client.close()
    await hass.async_block_till_done()


async def test_the_home_network_while_connected_keeps_the_home_network(
    hass: HomeAssistant, client: MockHAClientWebSocket
) -> None:
    """An editor on the machine itself is on the home network, and stays."""
    _set_access(hass, "home_network")

    answer: dict[str, Any] = await ask(client, {"type": "spook/editor/addresses"})
    assert answer["success"], answer
