"""The end of a log, for VS Code."""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, Any

import pytest

from custom_components.spook.ectoplasms.spook.websocket.editor.logs import log_read
from tests.ectoplasms.spook.websocket.editor.requests import CHECK, ask, refusal
from tests.system.log_supervisor import LogSupervisor

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser
    from pytest_homeassistant.typing import MockHAClientWebSocket

    from homeassistant.core import HomeAssistant

    from custom_components.spook.system.logs import LogTail


def reading(source: str, **fields: Any) -> dict[str, Any]:
    """Ask for the end of a log."""
    return {"type": "spook/editor/log_read", "source": source, **fields}


@pytest.fixture(name="supervisor")
def fixture_supervisor(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> LogSupervisor:
    """Give this home a Supervisor with logs."""
    return LogSupervisor.of(hass, monkeypatch)


# pylint: disable-next=too-few-public-methods
class Held:
    """A log that comes when a test lets it."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch) -> None:
        """Take the place of the reading itself."""
        self.go = asyncio.Event()
        self.started = asyncio.Event()
        self.reading = self.most = self.stopped = 0
        monkeypatch.setattr(log_read, "async_read_log", self._read)

    async def _read(self, _hass: HomeAssistant, source: str, tail: LogTail) -> None:
        self.reading += 1
        self.most = max(self.most, self.reading)
        self.started.set()
        try:
            await self.go.wait()
        except asyncio.CancelledError:
            self.stopped += 1
            raise
        finally:
            self.reading -= 1
        tail.add(source)


async def test_limits(
    client: MockHAClientWebSocket,
    supervisor: LogSupervisor,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """First the last lines, and with earlier ones ten times as many."""
    supervisor.lines = [f"line {number}" for number in range(30_000)]
    result = (await ask(client, reading("core")))["result"]
    lines = result["text"].split("\n")
    assert (len(lines), lines[0], lines[-1]) == (2_000, "line 28000", "line 29999")
    assert result["more"]

    result = (await ask(client, reading("core", earlier=True)))["result"]
    assert result["text"].startswith("line 10000\n")
    assert result["more"]

    supervisor.lines = ["x" * 9_999] * 2_000
    result = (await ask(client, reading("core")))["result"]
    lines = result["text"].split("\n")
    assert (len(lines), set(lines)) == (1024 * 1024 // 10_000, {"x" * 9_999})
    assert result["more"]

    # The client of these tests takes no message of 5 MB.
    assert log_read.EARLIER == (20_000, 5 * 1024 * 1024)
    monkeypatch.setattr(log_read, "EARLIER", (20_000, 50_000))
    result = (await ask(client, reading("core", earlier=True)))["result"]
    assert (len(result["text"]), result["more"]) == (49_999, True)

    supervisor.lines = ["short"]
    result = (await ask(client, reading("core")))["result"]
    assert result == {"text": "short", "more": False}


async def test_refusals(
    client: MockHAClientWebSocket,
    supervisor: LogSupervisor,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """What cannot be read is an answer. The log Spook reads gets no line of it."""
    caplog.clear()
    for source in ("app:missing", "../../secrets.yaml", ""):
        answer = await ask(client, reading(source))
        assert answer["result"] == {"refused": "unknown"}
    assert not supervisor.read
    assert not [record for record in caplog.records if record.levelname != "DEBUG"]

    assert await refusal(client, reading("x" * 256)) == "invalid_format"


async def test_no_administrator(
    client: MockHAClientWebSocket,
    monkeypatch: pytest.MonkeyPatch,
    hass_admin_user: MockUser,
) -> None:
    """Rights that go while Spook reads take the log with them."""
    held = Held(monkeypatch)
    await client.send_json_auto_id(reading("core"))
    await held.started.wait()
    hass_admin_user.groups = []
    held.go.set()
    assert (await client.receive_json())["error"]["code"] == "unauthorized"
    assert await refusal(client, reading("core")) == "unauthorized"


async def test_slow(
    client: MockHAClientWebSocket, monkeypatch: pytest.MonkeyPatch
) -> None:
    """There is an end to waiting, and the next read gets its turn."""
    held = Held(monkeypatch)
    monkeypatch.setattr(log_read, "TIME_LIMIT", 0.01)
    assert (await ask(client, reading("core")))["result"] == {"refused": "slow"}
    assert held.stopped == 1

    monkeypatch.setattr(log_read, "TIME_LIMIT", 20)
    held.go.set()
    assert (await ask(client, reading("core")))["result"]["text"] == "core"


async def test_one_at_a_time(
    client: MockHAClientWebSocket, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Two logs asked for at once are read after each other."""
    held = Held(monkeypatch)
    await client.send_json_auto_id(reading("core"))
    await client.send_json_auto_id(reading("host"))
    await held.started.wait()
    # Another command is not held up by it.
    await client.send_json_auto_id({"type": "ping"})
    assert (await client.receive_json())["type"] == "pong"

    held.go.set()
    texts = [(await client.receive_json())["result"]["text"] for _ in range(2)]
    assert texts == ["core", "host"]
    assert held.most == 1


async def test_connection_gone(
    hass: HomeAssistant,
    client: MockHAClientWebSocket,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Nothing is read for an editor that left."""
    held = Held(monkeypatch)
    await client.send_json_auto_id(reading("core"))
    await client.send_json_auto_id(reading("host"))
    await held.started.wait()
    await client.close()
    await hass.async_block_till_done()
    assert (held.stopped, held.reading, held.most) == (1, 0, 1)


async def test_new_agreement(
    client: MockHAClientWebSocket, monkeypatch: pytest.MonkeyPatch
) -> None:
    """An answer from before a new handshake is not sent after it."""
    held = Held(monkeypatch)
    await client.send_json_auto_id(reading("core"))
    await held.started.wait()
    assert (await ask(client, CHECK))["success"]
    held.go.set()
    assert (await client.receive_json())["error"]["code"] == "negotiation_required"
