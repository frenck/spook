"""Template function signatures."""

from __future__ import annotations

from typing import TYPE_CHECKING

from tests.ectoplasms.spook.websocket.editor.requests import FUNCTIONS, ask

if TYPE_CHECKING:
    from pytest_homeassistant.typing import MockHAClientWebSocket


async def test_functions(client: MockHAClientWebSocket) -> None:
    """Ask the connected home for the functions it actually exposes."""
    functions = (await ask(client, FUNCTIONS))["result"]
    now = next(
        item
        for item in functions
        if item["kind"] == "function" and item["name"] == "now"
    )
    assert now["parameters"] == []
