"""Tests for the spook__event_listen tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, Any

from homeassistant.const import (
    EVENT_CALL_SERVICE,
    EVENT_STATE_CHANGED,
    EVENT_STATE_REPORTED,
)
from homeassistant.core import Context

from custom_components.spook.ectoplasms.homeassistant.tools.event_listen import (
    SpookTool,
)

if TYPE_CHECKING:
    from collections.abc import Callable

    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import ToolResult

    from .conftest import CallTool

TOOL = SpookTool.name

# Short, so the tests do not wait; long enough to fire into.
WINDOW = 0.1

# More than the limit the test asks for: two kept, three only counted.
KNOCKS = 5
LIMIT = 2

REDACTED = "**REDACTED**"
CODE_SLOT = 3
LONG_NOTE = "x" * 500

# The context IDs and the time of a heard event are random or the clock: any
# four digits turn up in them sooner or later. A secret leaks through what was
# heard, not those.
RANDOM_PARTS = ("context", "time")


async def _listening(
    hass: HomeAssistant,
    call: CallTool,
    user: MockUser | None,
    while_listening: Callable[[], None],
    **tool_args: Any,
) -> ToolResult:
    """Call the tool, do something while it listens, and return its answer."""
    listeners_before = dict(hass.bus.async_listeners())
    answer = asyncio.create_task(
        call(TOOL, user, seconds=WINDOW, **tool_args), eager_start=True
    )
    while_listening()
    result = await answer

    # Every listener it added is gone again.
    assert hass.bus.async_listeners() == listeners_before
    return result


def _text(value: Any) -> str:
    """Return every key and value in an answer as one text."""
    if isinstance(value, dict):
        return " ".join(f"{key} {_text(item)}" for key, item in value.items())
    if isinstance(value, list):
        return " ".join(_text(item) for item in value)
    return str(value)


def _told(answer: dict[str, Any]) -> str:
    """Return the text of an answer, without the IDs and times of its events.

    Only where the tool puts them: an event that has a time or a context in
    its own data still has that checked.
    """
    events = []
    for heard in answer["events"]:
        data = heard["data"]
        if heard["event_type"] == EVENT_STATE_REPORTED:
            data = {
                key: value for key, value in data.items() if key != "old_last_reported"
            }
        events.append(
            {key: value for key, value in heard.items() if key not in RANDOM_PARTS}
            | {"data": data}
        )

    return _text(answer | {"events": events})


def test_read_only() -> None:
    """A model is told listening changes nothing."""
    assert SpookTool.annotations.read_only
    assert not SpookTool.annotations.destructive


async def test_hears_the_events_asked_for(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """An event of a type asked for is heard, with its context; others not."""
    pressed_by = Context(user_id=hass_admin_user.id)

    def _press() -> None:
        hass.bus.async_fire(
            "zha_event",
            {"device_ieee": "00:11", "command": "on", "args": []},
            context=pressed_by,
        )
        hass.bus.async_fire("not_asked_for", {"command": "off"})

    result = await _listening(
        hass, call, hass_admin_user, _press, event_types=["zha_event"]
    )

    assert not result.error, result.data
    assert result.data["count"] == 1
    assert result.data["more"] == 0
    [heard] = result.data["events"]
    assert heard["event_type"] == "zha_event"
    assert heard["origin"] == "LOCAL"
    assert heard["data"] == {"device_ieee": "00:11", "command": "on", "args": []}
    assert heard["context"] == {"id": pressed_by.id, "user_id": hass_admin_user.id}
    assert heard["time"]


async def test_a_state_change_only_says_what_changed(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Old and new state, and only the attributes that differ."""
    hass.states.async_set(
        "light.kitchen", "on", {"friendly_name": "Kitchen", "brightness": 100}
    )

    def _dim() -> None:
        hass.states.async_set(
            "light.kitchen",
            "on",
            {"friendly_name": "Kitchen", "brightness": 50, "effect": "candle"},
        )

    result = await _listening(
        hass, call, hass_admin_user, _dim, event_types=[EVENT_STATE_CHANGED]
    )

    [heard] = result.data["events"]
    assert heard["data"] == {
        "entity_id": "light.kitchen",
        "old_state": "on",
        "new_state": "on",
        "changed_attributes": {"brightness": 50, "effect": "candle"},
    }


async def test_only_the_entities_asked_for(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """By the entity in the data, or the entities an action was called with."""

    def _busy_house() -> None:
        hass.states.async_set("light.kitchen", "on")
        hass.states.async_set("light.hallway", "on")
        hass.bus.async_fire(
            EVENT_CALL_SERVICE,
            {
                "domain": "light",
                "service": "turn_off",
                "service_data": {"entity_id": ["light.hallway", "light.kitchen"]},
            },
        )
        hass.bus.async_fire(
            EVENT_CALL_SERVICE,
            {
                "domain": "light",
                "service": "turn_off",
                "service_data": {"entity_id": "light.hallway"},
            },
        )

    result = await _listening(
        hass,
        call,
        hass_admin_user,
        _busy_house,
        event_types=[EVENT_STATE_CHANGED, EVENT_CALL_SERVICE],
        entity_id="light.kitchen",
    )

    assert [heard["event_type"] for heard in result.data["events"]] == [
        EVENT_STATE_CHANGED,
        EVENT_CALL_SERVICE,
    ]
    assert result.data["events"][0]["data"]["entity_id"] == "light.kitchen"


async def test_more_than_the_limit_is_counted(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """The first events up to the limit, and how many more came."""

    def _knock_five_times() -> None:
        for knock in range(KNOCKS):
            hass.bus.async_fire("spook_knock", {"knock": knock})

    result = await _listening(
        hass,
        call,
        hass_admin_user,
        _knock_five_times,
        event_types=["spook_knock"],
        limit=LIMIT,
    )

    assert [heard["data"]["knock"] for heard in result.data["events"]] == [0, 1]
    assert result.data["more"] == KNOCKS - LIMIT
    assert result.data["count"] == KNOCKS


async def test_secrets_redacted_and_long_values_cut(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """A lock code or a password never goes to a model, a long text is cut."""

    def _unlock() -> None:
        hass.bus.async_fire(
            EVENT_CALL_SERVICE,
            {
                "domain": "lock",
                "service": "unlock",
                "service_data": {
                    "entity_id": "lock.front_door",
                    "code": "1234",
                    "password": "hunter2",
                    "note": LONG_NOTE,
                },
            },
        )

    result = await _listening(
        hass, call, hass_admin_user, _unlock, event_types=[EVENT_CALL_SERVICE]
    )

    service_data = result.data["events"][0]["data"]["service_data"]
    assert service_data["entity_id"] == "lock.front_door"
    assert service_data["code"] == REDACTED
    assert service_data["password"] == REDACTED
    assert len(service_data["note"]) < len(LONG_NOTE) / 2
    assert service_data["note"].endswith(f"({len(LONG_NOTE)} characters)")
    assert "1234" not in _told(result.data)
    assert "hunter2" not in _told(result.data)


async def test_a_leak_is_seen_under_any_name(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """The leak checks read the data of an event whole, its keys too."""

    def _report() -> None:
        hass.bus.async_fire(
            "spook_lock_report",
            {
                "time": "opened with PIN 4444",
                "context": {"note": "PIN 5555"},
                "old_last_reported": "PIN 6666",
                "7777": "slot",
            },
        )

    result = await _listening(
        hass, call, hass_admin_user, _report, event_types=["spook_lock_report"]
    )

    for code in ("4444", "5555", "6666", "7777"):
        assert code in _told(result.data), code


async def test_lock_codes_redacted(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Every name a lock takes a code under is redacted; a code slot is not."""

    def _set_codes() -> None:
        hass.bus.async_fire(
            EVENT_CALL_SERVICE,
            {
                "domain": "zwave_js",
                "service": "set_lock_usercode",
                "service_data": {
                    "entity_id": "lock.front_door",
                    "code_slot": CODE_SLOT,
                    "usercode": "1111",
                    "user_code": "2222",
                    "userCode": "3333",
                    "passcode": "4444",
                    "access_code": "5555",
                    "pin_code": "6666",
                    "PIN": "7777",
                },
            },
        )

    result = await _listening(
        hass, call, hass_admin_user, _set_codes, event_types=[EVENT_CALL_SERVICE]
    )

    service_data = result.data["events"][0]["data"]["service_data"]
    assert service_data["code_slot"] == CODE_SLOT
    for name in (
        "usercode",
        "user_code",
        "userCode",
        "passcode",
        "access_code",
        "pin_code",
        "PIN",
    ):
        assert service_data[name] == REDACTED, name
    for code in ("1111", "2222", "3333", "4444", "5555", "6666", "7777"):
        assert code not in _told(result.data)


async def test_lock_codes_in_a_text_redacted(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """A code inside a text field of an event goes too, serialized or as a pair."""

    def _report() -> None:
        hass.bus.async_fire(
            "spook_lock_report",
            {
                "raw": 'sent {"code":"1234","code_slot":3}',
                "line": "lock set userCode=5678 slot=2",
            },
        )

    result = await _listening(
        hass, call, hass_admin_user, _report, event_types=["spook_lock_report"]
    )

    data = result.data["events"][0]["data"]
    assert data["raw"] == f'sent {{"code":"{REDACTED}","code_slot":3}}'
    assert data["line"] == f"lock set userCode={REDACTED} slot=2"


async def test_password_text_redacted(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """The state of a text in password mode, and what it is set to, are hidden."""
    hass.states.async_set("input_text.wifi", "old-secret", {"mode": "password"})
    hass.states.async_set("text.door", "1234", {"mode": "password"})
    hass.states.async_set("input_text.note", "milk", {"mode": "text"})

    def _type() -> None:
        hass.states.async_set("input_text.wifi", "new-secret", {"mode": "password"})
        hass.states.async_set("input_text.note", "eggs", {"mode": "text"})
        for domain, entity_id, value in (
            ("input_text", "input_text.wifi", "new-secret"),
            ("text", ["text.door"], "4321"),
            ("input_text", "input_text.note", "eggs"),
        ):
            hass.bus.async_fire(
                EVENT_CALL_SERVICE,
                {
                    "domain": domain,
                    "service": "set_value",
                    "service_data": {"entity_id": entity_id, "value": value},
                },
            )
        # Aimed at more than entity IDs, at every entity, or at one that
        # does not exist: nobody can tell which texts that reaches.
        for service_data in (
            {"area_id": "hallway", "value": "9999"},
            {"entity_id": "input_text.note", "device_id": "abc", "value": "8888"},
            {"entity_id": "input_text.note", "label_id": ["x"], "value": "7777"},
            {"entity_id": "input_text.note", "floor_id": "up", "value": "6666"},
            {"entity_id": "all", "value": "5555"},
            {"entity_id": ["input_text.note", "text.gone"], "value": "4444"},
        ):
            hass.bus.async_fire(
                EVENT_CALL_SERVICE,
                {
                    "domain": "text",
                    "service": "set_value",
                    "service_data": service_data,
                },
            )

    result = await _listening(
        hass,
        call,
        hass_admin_user,
        _type,
        event_types=[EVENT_STATE_CHANGED, EVENT_CALL_SERVICE],
    )

    wifi, note, *calls = (heard["data"] for heard in result.data["events"])
    assert wifi["old_state"] == REDACTED
    assert wifi["new_state"] == REDACTED
    assert note["new_state"] == "eggs"
    assert [call["service_data"]["value"] for call in calls] == [
        REDACTED,
        REDACTED,
        "eggs",
        *[REDACTED] * 6,
    ]
    for secret in ("old-secret", "new-secret", "1234", "4321", "9999", "4444"):
        assert secret not in _told(result.data)


async def test_state_reported_needs_an_entity(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """State reports only for the entities named, as Home Assistant demands."""
    hass.states.async_set("sensor.power", "100")
    hass.states.async_set("sensor.other", "5")
    hass.states.async_set("text.door", "1234", {"mode": "password"})

    refused = await _listening(
        hass, call, hass_admin_user, lambda: None, event_types=[EVENT_STATE_REPORTED]
    )
    assert refused.error
    assert "entity_id" in refused.data["error"]

    def _report_again() -> None:
        hass.states.async_set("sensor.power", "100")
        hass.states.async_set("sensor.other", "5")
        hass.states.async_set("text.door", "1234", {"mode": "password"})

    result = await _listening(
        hass,
        call,
        hass_admin_user,
        _report_again,
        event_types=[EVENT_STATE_REPORTED],
        entity_id=["sensor.power", "text.door"],
    )

    assert not result.error, result.data
    power, door = (heard["data"] for heard in result.data["events"])
    assert power["entity_id"] == "sensor.power"
    assert power["state"] == "100"
    assert power["old_last_reported"]
    assert door["state"] == REDACTED
    assert "1234" not in _told(result.data)


async def test_nothing_heard(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Nothing fired is told as nothing in this window, not as never."""
    result = await _listening(
        hass, call, hass_admin_user, lambda: None, event_types=["zha_event"]
    )

    assert not result.error
    assert result.data["events"] == []
    assert "in this window" in result.data["note"]


async def test_every_event_is_refused(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Listening for every event at once is not offered."""
    result = await _listening(
        hass, call, hass_admin_user, lambda: None, event_types=["zha_event", "*"]
    )

    assert result.error
    assert "every event" in result.data["error"]


async def test_refused_without_an_administrator(
    hass: HomeAssistant,
    call: CallTool,
    hass_read_only_user: MockUser,
) -> None:
    """Events tell about people: a signed-in administrator only."""
    for user in (None, hass_read_only_user):
        result = await _listening(
            hass, call, user, lambda: None, event_types=["zha_event"]
        )
        assert result.error


async def test_stops_listening_when_cancelled(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """A conversation that gives up leaves no listener behind."""
    listeners_before = dict(hass.bus.async_listeners())
    answer = asyncio.create_task(
        call(TOOL, hass_admin_user, event_types=["zha_event"], seconds=30),
        eager_start=True,
    )
    assert hass.bus.async_listeners() != listeners_before

    answer.cancel()
    await asyncio.gather(answer, return_exceptions=True)

    assert hass.bus.async_listeners() == listeners_before
