"""YAML structure suggestions."""

from __future__ import annotations

from typing import TYPE_CHECKING

from tests.ectoplasms.spook.websocket.editor.requests import STRUCTURE, ask

if TYPE_CHECKING:
    from pytest_homeassistant.typing import MockHAClientWebSocket


async def test_structure(client: MockHAClientWebSocket) -> None:
    """Expose the supported YAML forms after negotiating an editor session."""
    result = (await ask(client, STRUCTURE))["result"]
    assert "triggers" in result["automation"]
    assert "sequence" in result["script"]
    assert "then" in result["actions"]["if"]
    assert "queued" in result["modes"]
