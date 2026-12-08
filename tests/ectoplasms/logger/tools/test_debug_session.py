"""Tests for the spook__debug_start and spook__debug_read tools."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from datetime import timedelta
import gc
import logging
from typing import TYPE_CHECKING
import weakref

from homeassistant.core import Context
from homeassistant.setup import async_setup_component
import probatio
import pytest
from pytest_homeassistant.common import (
    MockModule,
    async_fire_time_changed,
    mock_integration,
)

from custom_components.spook.llm_tools import base as llm_tools
from custom_components.spook.const import DOMAIN
from custom_components.spook.ectoplasms.logger import debug_session
from custom_components.spook.ectoplasms.logger.debug_session import CaptureHandler
from custom_components.spook.ectoplasms.logger.tools import debug_read, debug_start

from ....tool_helpers import async_call_tool

if TYPE_CHECKING:
    from collections.abc import AsyncGenerator, Generator

    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import CALLBACK_TYPE, HomeAssistant

START = "spook__debug_start"
READ = "spook__debug_read"

# Every logger the integration below logs through: its own package, and
# the library its manifest names. Plus a library logged to by name.
LOGGERS = (
    "homeassistant.components.ghostbox",
    "custom_components.ghostbox",
    "ghostbox_client",
)
LIBRARY = "phantom_lib"
CHILD = "ghostbox_client.protocol"

# Lines logged in the tests of the caps, and how many of them go.
LOGGED = 5
KEPT = 3
# A line cut short is a little over a thousand characters: two fit in this.
MAX_SIZE = 2500
KEPT_BY_SIZE = 2


@pytest.fixture(autouse=True)
def restore_logging() -> Generator[None]:
    """Put back the levels and handlers a test leaves on these loggers.

    Loggers outlive a test. A failing test would leave debug on for the next.
    """
    logger_class = logging.getLoggerClass()
    names = (*LOGGERS, LIBRARY, CHILD)
    levels = {name: logging.getLogger(name).level for name in names}

    yield

    logging.setLoggerClass(logger_class)
    for name, level in levels.items():
        logger = logging.getLogger(name)
        getattr(logger, "orig_setLevel", logger.setLevel)(level)
        for handler in list(logger.handlers):
            if isinstance(handler, CaptureHandler):
                logger.removeHandler(handler)


@pytest.fixture
async def put_away(hass: HomeAssistant) -> AsyncGenerator[CALLBACK_TYPE]:
    """Set up the logger, an integration to debug, and Spook's tools.

    Hands back what Spook calls when it unloads.
    """
    mock_integration(
        hass,
        MockModule("ghostbox", partial_manifest={"loggers": ["ghostbox_client"]}),
        built_in=False,
    )
    assert await async_setup_component(hass, "homeassistant", {})
    assert await async_setup_component(hass, "logger", {})
    hass.config.components.add(DOMAIN)
    put_away = await llm_tools.async_setup_spook_tools(hass)
    yield put_away
    # Whatever a test left running is turned down, as unloading does.
    if llm_tools.DATA_TOOLS in hass.data:
        put_away()


def _break() -> None:
    """Raise, for a line with an exception."""
    message = "boo"
    raise ValueError(message)


def _fail_request() -> None:
    """Raise, with the header of the request that failed in the message."""
    message = "Authorization: Bearer abcdef123456"
    raise ValueError(message)


def levels() -> dict[str, int]:
    """Return the level set on each logger of the integration."""
    return {name: logging.getLogger(name).level for name in LOGGERS}


def capture_handlers(name: str) -> list[logging.Handler]:
    """Return the capturing handlers on a logger."""
    return [
        handler
        for handler in logging.getLogger(name).handlers
        if isinstance(handler, CaptureHandler)
    ]


async def async_time_passes(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, minutes: float
) -> None:
    """Move the clock, and run what was due."""
    freezer.tick(timedelta(minutes=minutes))
    async_fire_time_changed(hass)
    await hass.async_block_till_done()


def test_annotations() -> None:
    """Both change logging, neither destroys anything."""
    for tool in (debug_start.SpookTool, debug_read.SpookTool):
        annotations = tool.annotations
        assert not annotations.read_only
        assert not annotations.destructive


@pytest.mark.usefixtures("put_away")
async def test_start_turns_up_and_captures(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Every logger of the integration goes to debug, and its lines are kept."""
    result = await async_call_tool(
        hass, START, hass_admin_user, integrations=["Ghostbox"]
    )

    assert not result.error
    assert result.data["active"] is True
    assert result.data["loggers"] == sorted(LOGGERS)
    assert levels() == dict.fromkeys(LOGGERS, logging.DEBUG)

    logging.getLogger("ghostbox_client").debug("Hello %s", "ghost")
    try:
        _break()
    except ValueError:
        logging.getLogger("custom_components.ghostbox").exception("It broke")
    # Not in the session.
    logging.getLogger(LIBRARY).warning("Not mine")

    result = await async_call_tool(hass, READ, hass_admin_user)

    lines = result.data["lines"]
    assert [(line["logger"], line["level"], line["message"]) for line in lines] == [
        ("ghostbox_client", "DEBUG", "Hello ghost"),
        ("custom_components.ghostbox", "ERROR", "It broke"),
    ]
    assert "exception" not in lines[0]
    assert "ValueError: boo" in lines[1]["exception"]
    assert result.data["marker"] == lines[-1]["number"]


@pytest.mark.usefixtures("put_away")
async def test_read_since_the_marker(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """The marker of one read returns only what came after it."""
    await async_call_tool(hass, START, hass_admin_user, loggers=[LIBRARY])
    logging.getLogger(LIBRARY).debug("one")
    first = await async_call_tool(hass, READ, hass_admin_user)
    logging.getLogger(LIBRARY).debug("two")

    second = await async_call_tool(
        hass, READ, hass_admin_user, since=first.data["marker"]
    )

    assert [line["message"] for line in second.data["lines"]] == ["two"]
    assert second.data["marker"] > first.data["marker"]


@pytest.mark.usefixtures("put_away")
async def test_read_pages_with_limit(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """More than the limit says how many are left, and the marker goes on."""
    await async_call_tool(hass, START, hass_admin_user, loggers=[LIBRARY])
    for number in range(LOGGED):
        logging.getLogger(LIBRARY).debug("line %s", number)

    first = await async_call_tool(hass, READ, hass_admin_user, limit=3)
    second = await async_call_tool(
        hass, READ, hass_admin_user, since=first.data["marker"], limit=3
    )

    assert [line["message"] for line in first.data["lines"]] == [
        "line 0",
        "line 1",
        "line 2",
    ]
    assert first.data["more"] == LOGGED - 3
    assert [line["message"] for line in second.data["lines"]] == ["line 3", "line 4"]
    assert second.data["more"] == 0


@pytest.mark.usefixtures("put_away")
async def test_reverts_when_the_time_is_up(
    hass: HomeAssistant, hass_admin_user: MockUser, freezer: FrozenDateTimeFactory
) -> None:
    """After the minutes, every level is back, also one the logger integration set."""
    await hass.services.async_call(
        "logger",
        "set_level",
        {"ghostbox_client": "warning"},
        blocking=True,
        context=Context(user_id=hass_admin_user.id),
    )
    before = levels()
    assert before["ghostbox_client"] == logging.WARNING

    await async_call_tool(hass, START, hass_admin_user, integrations=["ghostbox"])
    await async_time_passes(hass, freezer, 4)
    assert levels() == dict.fromkeys(LOGGERS, logging.DEBUG)

    await async_time_passes(hass, freezer, 1.5)

    assert levels() == before
    for name in LOGGERS:
        assert capture_handlers(name) == []

    # The lines of the session stay readable, with what was put back.
    result = await async_call_tool(hass, READ, hass_admin_user)
    assert result.data["active"] is False
    assert {row["logger"]: row["level"] for row in result.data["restored"]} == {
        name: logging.getLevelName(level) for name, level in before.items()
    }


@pytest.mark.usefixtures("put_away")
async def test_reverts_on_stop(hass: HomeAssistant, hass_admin_user: MockUser) -> None:
    """Stop puts everything back now, and says what it put back."""
    before = levels()
    await async_call_tool(hass, START, hass_admin_user, integrations=["ghostbox"])

    result = await async_call_tool(hass, READ, hass_admin_user, stop=True)

    assert levels() == before
    assert result.data["active"] is False
    assert all(row["restored"] for row in result.data["restored"])
    assert {row["logger"] for row in result.data["restored"]} == set(LOGGERS)
    for name in LOGGERS:
        assert capture_handlers(name) == []

    # Nothing is captured any more.
    logging.getLogger("ghostbox_client").error("After")
    result = await async_call_tool(hass, READ, hass_admin_user)
    assert result.data["lines"] == []


async def test_reverts_on_unload(
    hass: HomeAssistant, hass_admin_user: MockUser, put_away: CALLBACK_TYPE
) -> None:
    """Spook unloading turns it all down, without waiting for the time."""
    before = levels()
    await async_call_tool(hass, START, hass_admin_user, integrations=["ghostbox"])

    put_away()

    assert levels() == before
    for name in LOGGERS:
        assert capture_handlers(name) == []
    assert debug_session.DATA_DEBUG_SESSION not in hass.data


async def test_unloaded_while_looking_up(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    put_away: CALLBACK_TYPE,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Spook gone while the loggers were looked up: nothing is turned up."""
    before = levels()
    look_up = debug_start.async_loggers_of

    async def _unload_meanwhile(hass: HomeAssistant, domain: str) -> set[str]:
        loggers = await look_up(hass, domain)
        put_away()
        return loggers

    monkeypatch.setattr(debug_start, "async_loggers_of", _unload_meanwhile)

    result = await async_call_tool(
        hass, START, hass_admin_user, integrations=["ghostbox"]
    )

    assert result.error
    assert "unloaded" in result.data["error"]
    assert levels() == before
    for name in LOGGERS:
        assert capture_handlers(name) == []
    assert debug_session.DATA_DEBUG_SESSION not in hass.data


@pytest.mark.usefixtures("put_away")
async def test_secrets_in_lines_redacted(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """A login, a token or a header a library logs never goes to a model."""
    await async_call_tool(hass, START, hass_admin_user, loggers=[LIBRARY])
    logger = logging.getLogger(LIBRARY)
    logger.debug("GET http://admin:hunter2@192.168.1.2/api?access_token=s3cr3t")
    try:
        _fail_request()
    except ValueError:
        logger.exception("Request failed")

    result = await async_call_tool(hass, READ, hass_admin_user)

    [request, failure] = result.data["lines"]
    assert request["message"] == (
        "GET http://**REDACTED**@192.168.1.2/api?access_token=**REDACTED**"
    )
    assert "Authorization: **REDACTED**" in failure["exception"]
    for secret in ("hunter2", "s3cr3t", "abcdef123456"):
        assert secret not in str(result.data)


@pytest.mark.usefixtures("put_away")
async def test_starting_again_extends_with_one_handler(
    hass: HomeAssistant, hass_admin_user: MockUser, freezer: FrozenDateTimeFactory
) -> None:
    """A second start gives more time, never a second capture."""
    await async_call_tool(hass, START, hass_admin_user, loggers=[LIBRARY], minutes=5)
    await async_time_passes(hass, freezer, 4)
    result = await async_call_tool(
        hass, START, hass_admin_user, loggers=[LIBRARY], minutes=5
    )

    assert result.data["added"] == []
    assert len(capture_handlers(LIBRARY)) == 1

    logging.getLogger(LIBRARY).debug("once")
    read = await async_call_tool(hass, READ, hass_admin_user)
    assert [line["message"] for line in read.data["lines"]] == ["once"]

    # Past the first end, within the second.
    await async_time_passes(hass, freezer, 3)
    assert logging.getLogger(LIBRARY).level == logging.DEBUG

    await async_time_passes(hass, freezer, 2.5)
    assert logging.getLogger(LIBRARY).level == logging.NOTSET
    assert capture_handlers(LIBRARY) == []


@pytest.mark.usefixtures("put_away")
async def test_a_child_logger_is_captured_once(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """A logger below another one in the session reaches the handler twice."""
    await async_call_tool(
        hass, START, hass_admin_user, loggers=["ghostbox_client", CHILD]
    )

    logging.getLogger(CHILD).debug("deep")

    result = await async_call_tool(hass, READ, hass_admin_user)
    assert [line["message"] for line in result.data["lines"]] == ["deep"]


def test_a_record_is_not_kept_alive() -> None:
    """A record seen is let go: its arguments and traceback can be large."""
    handler = CaptureHandler()
    record = logging.LogRecord(
        LIBRARY, logging.DEBUG, __file__, 1, "big %s", ("x" * 100,), None
    )
    seen = weakref.ref(record)

    handler.handle(record)
    handler.handle(record)
    del record
    gc.collect()

    assert seen() is None
    assert [line.message for line in handler.lines] == [f"big {'x' * 100}"]


@pytest.mark.usefixtures("put_away")
async def test_starting_again_keeps_a_level_set_meanwhile(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Starting again does not turn up a logger the person set meanwhile.

    A logger new to the session is still turned up.
    """
    await async_call_tool(hass, START, hass_admin_user, loggers=["ghostbox_client"])
    await hass.services.async_call(
        "logger",
        "set_level",
        {"ghostbox_client": "error"},
        blocking=True,
        context=Context(user_id=hass_admin_user.id),
    )

    result = await async_call_tool(
        hass, START, hass_admin_user, loggers=["ghostbox_client", LIBRARY]
    )

    assert result.data["added"] == [LIBRARY]
    assert logging.getLogger("ghostbox_client").level == logging.ERROR
    assert logging.getLogger(LIBRARY).level == logging.DEBUG

    result = await async_call_tool(hass, READ, hass_admin_user, stop=True)

    assert logging.getLogger("ghostbox_client").level == logging.ERROR
    restored = {row["logger"]: row for row in result.data["restored"]}
    assert restored["ghostbox_client"]["restored"] is False
    assert restored[LIBRARY]["restored"] is True


@pytest.mark.usefixtures("put_away")
async def test_set_level_meanwhile_wins(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """A level set through the logger integration during the session stays."""
    await async_call_tool(hass, START, hass_admin_user, integrations=["ghostbox"])
    await hass.services.async_call(
        "logger",
        "set_level",
        {"ghostbox_client": "error"},
        blocking=True,
        context=Context(user_id=hass_admin_user.id),
    )

    result = await async_call_tool(hass, READ, hass_admin_user, stop=True)

    assert logging.getLogger("ghostbox_client").level == logging.ERROR
    restored = {row["logger"]: row for row in result.data["restored"]}
    assert restored["ghostbox_client"]["restored"] is False
    assert restored["custom_components.ghostbox"]["restored"] is True
    assert capture_handlers("ghostbox_client") == []


@pytest.mark.usefixtures("put_away")
async def test_set_to_debug_meanwhile_wins(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Debug set by the person during the session is theirs, and stays."""
    await async_call_tool(hass, START, hass_admin_user, loggers=["ghostbox_client"])
    await hass.services.async_call(
        "logger",
        "set_level",
        {"ghostbox_client": "debug"},
        blocking=True,
        context=Context(user_id=hass_admin_user.id),
    )

    await async_call_tool(hass, READ, hass_admin_user, stop=True)

    assert logging.getLogger("ghostbox_client").level == logging.DEBUG


@pytest.mark.usefixtures("put_away")
async def test_capped_and_counted(
    hass: HomeAssistant, hass_admin_user: MockUser, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The oldest lines go first, and the reader is told how many."""
    monkeypatch.setattr(debug_session, "MAX_LINES", KEPT)
    await async_call_tool(hass, START, hass_admin_user, loggers=[LIBRARY])
    for number in range(LOGGED):
        logging.getLogger(LIBRARY).debug("line %s", number)

    result = await async_call_tool(hass, READ, hass_admin_user)

    assert [line["message"] for line in result.data["lines"]] == [
        "line 2",
        "line 3",
        "line 4",
    ]
    assert result.data["dropped"] == LOGGED - KEPT
    assert result.data["missed"] == LOGGED - KEPT


@pytest.mark.usefixtures("put_away")
async def test_capped_by_size(
    hass: HomeAssistant, hass_admin_user: MockUser, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Long lines are cut short, and too much text drops the oldest."""
    monkeypatch.setattr(debug_session, "MAX_SIZE", MAX_SIZE)
    await async_call_tool(hass, START, hass_admin_user, loggers=[LIBRARY])
    for _ in range(LOGGED):
        logging.getLogger(LIBRARY).debug("x" * 5000)

    result = await async_call_tool(hass, READ, hass_admin_user)

    assert len(result.data["lines"]) == KEPT_BY_SIZE
    assert result.data["dropped"] == LOGGED - KEPT_BY_SIZE
    assert result.data["lines"][0]["message"].endswith("(4000 more characters)")


@pytest.mark.usefixtures("put_away")
async def test_a_new_session_numbers_on(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """A marker of the last session does not hide the lines of the next."""
    await async_call_tool(hass, START, hass_admin_user, loggers=[LIBRARY])
    logging.getLogger(LIBRARY).debug("old")
    old = await async_call_tool(hass, READ, hass_admin_user, stop=True)

    await async_call_tool(hass, START, hass_admin_user, loggers=[LIBRARY])
    logging.getLogger(LIBRARY).debug("new")
    result = await async_call_tool(
        hass, READ, hass_admin_user, since=old.data["marker"]
    )

    assert [line["message"] for line in result.data["lines"]] == ["new"]


@pytest.mark.usefixtures("put_away")
@pytest.mark.parametrize(
    "args",
    [
        {},
        {"integrations": ["ghostbux"]},
        {"loggers": ["root"]},
        {"loggers": ["homeassistant"]},
        {"loggers": ["not a logger"]},
    ],
)
async def test_refused(
    hass: HomeAssistant, hass_admin_user: MockUser, args: dict[str, object]
) -> None:
    """Nothing named, a typo or too broad turns nothing up."""
    result = await async_call_tool(hass, START, hass_admin_user, **args)

    assert result.error
    assert logging.getLogger(LIBRARY).level == logging.NOTSET
    assert capture_handlers(LIBRARY) == []


@pytest.mark.usefixtures("put_away")
async def test_at_most_thirty_minutes(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Longer than the most a session runs does not pass validation."""
    with pytest.raises(probatio.Invalid):
        await async_call_tool(
            hass, START, hass_admin_user, loggers=[LIBRARY], minutes=31
        )

    assert logging.getLogger(LIBRARY).level == logging.NOTSET
    assert capture_handlers(LIBRARY) == []


@pytest.mark.usefixtures("put_away")
async def test_needs_an_admin(
    hass: HomeAssistant, hass_read_only_user: MockUser
) -> None:
    """Turning up logging is for administrators only."""
    result = await async_call_tool(hass, START, hass_read_only_user, loggers=[LIBRARY])

    assert result.error
    assert logging.getLogger(LIBRARY).level == logging.NOTSET


@pytest.mark.usefixtures("put_away")
async def test_read_without_a_session(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Reading before anything ran says so, and starts nothing."""
    result = await async_call_tool(hass, READ, hass_admin_user, stop=True)

    assert result.data["active"] is False
    assert result.data["lines"] == []
    assert debug_session.DATA_DEBUG_SESSION not in hass.data
