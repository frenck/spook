"""Which logs a home has, and what comes out of one."""

from __future__ import annotations

from typing import TYPE_CHECKING
from unittest.mock import patch

from aiohasupervisor import SupervisorError, SupervisorTimeoutError
import pytest

from homeassistant.const import KEY_DATA_LOGGING, KEY_DATA_LOGGING_DISABLED_REASON

from custom_components.spook.system import logs
from custom_components.spook.system.logs import (
    LogRefusedError,
    LogTail,
    Reason,
    async_list_logs,
    async_read_log,
)

from .log_supervisor import LogSupervisor

if TYPE_CHECKING:
    from pathlib import Path

    from homeassistant.core import HomeAssistant

LARGE = 1024 * 1024


@pytest.fixture(name="supervisor")
def fixture_supervisor(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> LogSupervisor:
    """Give this home a Supervisor with logs."""
    return LogSupervisor.of(hass, monkeypatch)


@pytest.fixture(name="log_file")
def fixture_log_file(hass: HomeAssistant, tmp_path: Path) -> Path:
    """Return the log file Home Assistant says it writes."""
    path = tmp_path / "somewhere.log"
    path.write_text("hello\n", "utf-8")
    hass.data[KEY_DATA_LOGGING] = str(path)
    return path


async def _refused(hass: HomeAssistant, source: str) -> Reason:
    """Return why this log cannot be read."""
    with pytest.raises(LogRefusedError) as err:
        await async_read_log(hass, source, LogTail(10, LARGE))
    return err.value.reason


async def test_list(hass: HomeAssistant, supervisor: LogSupervisor) -> None:
    """Home Assistant, the apps with something to read by name, and the system."""
    listed = await async_list_logs(hass)
    assert listed == [
        {"source": "core"},
        {"source": "app:a_broken", "name": "broken", "failed": True},
        {"source": "app:d_new", "name": "New", "failed": False},
        {"source": "app:b_zigbee", "name": "Zigbee", "failed": False},
        {"source": "supervisor"},
        {"source": "host"},
        {"source": "dns"},
        {"source": "audio"},
        {"source": "multicast"},
    ]
    assert not supervisor.read


@pytest.mark.parametrize(
    ("err", "reason"),
    [
        (SupervisorError("restarting"), Reason.SUPERVISOR),
        (SupervisorTimeoutError(), Reason.SLOW),
    ],
)
async def test_list_without_apps(
    hass: HomeAssistant, supervisor: LogSupervisor, err: Exception, reason: Reason
) -> None:
    """The other logs are there when the Supervisor does not name its apps."""
    supervisor.down = err
    listed = await async_list_logs(hass)
    assert listed[:2] == [{"source": "core"}, {"source": "apps", "missing": reason}]
    system = [log["source"] for log in listed[2:]]
    assert system == ["supervisor", "host", "dns", "audio", "multicast"]


async def test_list_without_supervisor(hass: HomeAssistant, log_file: Path) -> None:
    """There is one log, or a reason why there is none."""
    _ = log_file
    assert await async_list_logs(hass) == [{"source": "core"}]

    del hass.data[KEY_DATA_LOGGING]
    assert await async_list_logs(hass) == [{"source": "core", "missing": "no_file"}]
    assert await _refused(hass, "core") == Reason.NO_FILE

    hass.data[KEY_DATA_LOGGING_DISABLED_REASON] = "environment"
    assert await async_list_logs(hass) == [{"source": "core", "missing": "disabled"}]
    assert await _refused(hass, "core") == Reason.DISABLED


@pytest.mark.parametrize(
    ("source", "read"),
    [
        ("core", "core"),
        ("supervisor", "supervisor"),
        ("host", "host"),
        ("dns", "plugin dns"),
        ("audio", "plugin audio"),
        ("multicast", "plugin multicast"),
        ("app:b_zigbee", "app b_zigbee"),
        # Not in the list, but installed. It can have stopped since.
        ("app:c_off", "app c_off"),
    ],
)
async def test_read_from_supervisor(
    hass: HomeAssistant, supervisor: LogSupervisor, source: str, read: str
) -> None:
    """Every source has its own place at the Supervisor."""
    tail = LogTail(10, LARGE)
    await async_read_log(hass, source, tail)
    assert supervisor.read == [read]
    assert (tail.text, tail.more) == ("one\ntwo", False)
    assert supervisor.options
    assert (supervisor.options.lines, supervisor.options.no_colors) == (11, True)
    assert (supervisor.options.format == "verbose") is (source == "host")
    assert supervisor.closed == 1


@pytest.mark.parametrize(
    "source",
    ["", "app:", "app:missing", "app:../host", "b_zigbee", "observer", "apps", "CORE"],
)
async def test_unknown_source(
    hass: HomeAssistant, supervisor: LogSupervisor, source: str
) -> None:
    """Nothing outside the list, and no app that is not installed, is read."""
    assert await _refused(hass, source) == Reason.UNKNOWN
    assert not supervisor.read


async def test_supervisor_refuses(
    hass: HomeAssistant, supervisor: LogSupervisor, caplog: pytest.LogCaptureFixture
) -> None:
    """A Supervisor that says no is a reason, and no line in the log."""
    supervisor.refused = SupervisorError("no")
    assert await _refused(hass, "host") == Reason.SUPERVISOR
    supervisor.refused = SupervisorTimeoutError()
    assert await _refused(hass, "host") == Reason.SLOW
    supervisor.down = SupervisorError("no")
    assert await _refused(hass, "app:b_zigbee") == Reason.SUPERVISOR
    assert not caplog.records


async def test_only_the_file_without_supervisor(
    hass: HomeAssistant, log_file: Path
) -> None:
    """The one source is Home Assistant, and its file can be gone."""
    for source in ("host", "app:x", str(log_file), ""):
        assert await _refused(hass, source) == Reason.UNKNOWN
    hass.data[KEY_DATA_LOGGING] = f"{log_file}.gone"
    assert await _refused(hass, "core") == Reason.NO_FILE


@pytest.mark.parametrize("block", [1, 7, 64 * 1024])
@pytest.mark.parametrize(
    ("written", "text", "more"),
    [
        ("", "", False),
        ("one", "one", False),
        ("one\ntwo\n", "one\ntwo", False),
        ("one\ntwo\nthree\n", "one\ntwo\nthree", False),
        ("zero\none\ntwo\nthree\n", "one\ntwo\nthree", True),
        ("zero\none\ntwo\nthree", "one\ntwo\nthree", True),
        ("\n\n\n\n", "\n\n", True),
        ("één\r\ntwee\r\n", "één\ntwee", False),
    ],
)
def test_file_from_its_end(
    log_file: Path, block: int, written: str, text: str, *, more: bool
) -> None:
    """The last lines are the same, however the blocks fall."""
    log_file.write_bytes(written.encode())
    tail = LogTail(3, LARGE)
    with patch.object(logs, "_BLOCK", block):
        logs.read_log_file(log_file, tail)
    assert (tail.text, tail.more) == (text, more)


def test_large_file(log_file: Path) -> None:
    """Spook stops at the limit, on a whole line, and not at the start of the file."""
    line = "x" * 99
    log_file.write_text(f"{line}\n" * 50_000, "utf-8")
    tail = LogTail(20_000, LARGE)
    logs.read_log_file(log_file, tail)
    lines = tail.text.split("\n")
    assert set(lines) == {line}
    assert len(lines) == LARGE // 100
    assert tail.more


async def test_file(hass: HomeAssistant, log_file: Path) -> None:
    """The file is where Home Assistant says it is."""
    _ = log_file
    tail = LogTail(3, LARGE)
    await async_read_log(hass, "core", tail)
    assert (tail.text, tail.more) == ("hello", False)


def test_limits() -> None:
    """Lines go from the start, for their number and for their bytes."""
    tail = LogTail(2, 100)
    for line in ("one", "two", "three"):
        tail.add(line)
    assert (tail.text, tail.more) == ("two\nthree", True)

    # Bytes, not characters: a letter with an accent is two.
    tail = LogTail(10, 10)
    tail.add("éé")
    tail.add("éé")
    assert (tail.text, tail.more) == ("éé\néé", False)
    tail.add("a")
    assert (tail.text, tail.more) == ("éé\na", True)

    tail.add("x" * 50)
    assert (tail.text, tail.more) == ("", True)


@pytest.mark.parametrize(
    ("line", "text"),
    [
        ("\x1b[31mred\x1b[0m and \x1b[1;38;5;12mblue\x1b[m", "red and blue"),
        ("\x1b]0;a title\x07text", "text"),
        ("\x1b]8;;http://home\x1b\\link\x1b]8;;\x1b\\", "link"),
        ("\x1b(Btext\x1b=", "text"),
        ("a\tb\x00\x08\x0b\x0c\r\x7f\x85\x9bc", "a\tbc"),
        ("one\u2028two\u2029three", "onetwothree"),
        ("cut off \x1b[3", "cut off 3"),
        ("héllo 👻 [31m", "héllo 👻 [31m"),
    ],
)
def test_control_characters(line: str, text: str) -> None:
    """Colors and other control characters go, tabs and words stay."""
    tail = LogTail(1, LARGE)
    tail.add(line)
    assert tail.text == text
