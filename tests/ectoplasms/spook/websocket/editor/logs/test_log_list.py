"""The logs VS Code can open."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.const import KEY_DATA_LOGGING_DISABLED_REASON

from tests.ectoplasms.spook.websocket.editor.requests import ask
from tests.system.log_supervisor import LogSupervisor

if TYPE_CHECKING:
    import pytest
    from pytest_homeassistant.typing import MockHAClientWebSocket

    from homeassistant.core import HomeAssistant

LIST = {"type": "spook/editor/log_list"}


async def test_list(
    hass: HomeAssistant, client: MockHAClientWebSocket, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Each log has what to ask for, or why it is not there."""
    hass.data[KEY_DATA_LOGGING_DISABLED_REASON] = "environment"
    listed = (await ask(client, LIST))["result"]["logs"]
    assert listed == [{"source": "core", "missing": "disabled"}]

    LogSupervisor.of(hass, monkeypatch)
    listed = (await ask(client, LIST))["result"]["logs"]
    assert listed[1] == {"source": "app:a_broken", "name": "broken", "failed": True}
    assert [log["source"] for log in listed][-2:] == ["audio", "multicast"]
