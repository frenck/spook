"""Tests for the state change listeners the repairs share."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import pytest

from homeassistant.const import (
    ATTR_RESTORED,
    EVENT_STATE_CHANGED,
    STATE_OFF,
    STATE_ON,
    STATE_UNAVAILABLE,
)
from homeassistant.core import Event, State, callback

from custom_components.spook.repairs import AbstractSpookRepair
from custom_components.spook.issues.state_change_wakes import (
    async_listen_automation_turned_on_or_off,
    async_listen_entity_added_or_removed,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

_RESTORED = {ATTR_RESTORED: True}


def _state_changed_listeners(hass: HomeAssistant) -> int:
    """Return how many listeners for state changes are on the bus."""
    return hass.bus.async_listeners().get(EVENT_STATE_CHANGED, 0)


async def _change(
    hass: HomeAssistant,
    entity_id: str,
    old_state: State | None,
    new_state: State | None,
) -> None:
    """Fire a state change and let everything it woke run."""
    hass.bus.async_fire(
        EVENT_STATE_CHANGED,
        {"entity_id": entity_id, "old_state": old_state, "new_state": new_state},
    )
    await hass.async_block_till_done()


async def test_one_listener_for_all_subscribers_of_a_kind(
    hass: HomeAssistant,
) -> None:
    """Test many subscribers share one listener per kind, gone with the last."""
    before = _state_changed_listeners(hass)

    unsubscribes = [
        async_listen_entity_added_or_removed(hass, domain=domain, action=lambda _: None)
        for domain in (True, True, "script", "script", "zone", "sensor")
    ]
    unsubscribes += [
        async_listen_automation_turned_on_or_off(hass, lambda _: None) for _ in range(5)
    ]
    assert _state_changed_listeners(hass) == before + 2

    for unsubscribe in unsubscribes[:-1]:
        unsubscribe()
    assert _state_changed_listeners(hass) == before + 1

    unsubscribes[-1]()
    assert _state_changed_listeners(hass) == before

    # Leaving twice is harmless, and does not take somebody else's listener.
    unsubscribes[-1]()
    async_listen_automation_turned_on_or_off(hass, lambda _: None)
    unsubscribes[-1]()
    assert _state_changed_listeners(hass) == before + 1


@pytest.mark.parametrize(
    ("entity_id", "old_state", "new_state", "woken"),
    [
        ("script.wake_up", None, State("script.wake_up", "off"), {"any", "script"}),
        ("script.wake_up", State("script.wake_up", "off"), None, {"any", "script"}),
        (
            "script.wake_up",
            State("script.wake_up", "off"),
            State("script.wake_up", "on"),
            set(),
        ),
        (
            "script.wake_up",
            State("script.wake_up", "off"),
            State("script.wake_up", STATE_UNAVAILABLE, _RESTORED),
            {"script"},
        ),
        (
            "script.wake_up",
            State("script.wake_up", STATE_UNAVAILABLE, _RESTORED),
            State("script.wake_up", "off"),
            {"script"},
        ),
        ("zone.home", None, State("zone.home", "0"), {"any", "zone"}),
        (
            "light.kitchen",
            State("light.kitchen", "on"),
            State("light.kitchen", STATE_UNAVAILABLE, _RESTORED),
            set(),
        ),
        ("light.kitchen", None, State("light.kitchen", "on"), {"any"}),
        ("scripted.thing", None, State("scripted.thing", "on"), {"any"}),
    ],
    ids=[
        "script added",
        "script removed",
        "script ran",
        "script restored",
        "script back from restored",
        "zone added",
        "light restored",
        "light added",
        "domain that only starts the same",
    ],
)
async def test_entity_added_or_removed_wakes_who_it_is_about(
    hass: HomeAssistant,
    entity_id: str,
    old_state: State | None,
    new_state: State | None,
    woken: set[str],
) -> None:
    """Test a domain wakes on restored too, any domain only on a missing state.

    A reload leaves a restored state behind while the entity is away. For one
    domain that is the entity going; for any domain it is not.
    """
    seen: list[str] = []

    def _subscribe(name: str, *, domain: bool | str) -> None:
        """Subscribe, writing down a wake under a name."""

        @callback
        def _woken(_: Event) -> None:
            seen.append(name)

        async_listen_entity_added_or_removed(hass, domain=domain, action=_woken)

    _subscribe("any", domain=True)
    _subscribe("script", domain="script")
    _subscribe("zone", domain="zone")

    await _change(hass, entity_id, old_state, new_state)

    assert sorted(seen) == sorted(woken)


async def test_a_coroutine_function_is_woken_as_well(hass: HomeAssistant) -> None:
    """Test a subscriber that is a coroutine function is run, and awaited."""
    seen: list[Event] = []

    async def _woken(event: Event) -> None:
        seen.append(event)

    async_listen_entity_added_or_removed(hass, domain="script", action=_woken)

    await _change(hass, "script.wake_up", None, State("script.wake_up", "off"))

    assert len(seen) == 1
    assert seen[0].data["entity_id"] == "script.wake_up"


async def test_leaving_while_being_woken_does_not_break_the_round(
    hass: HomeAssistant,
) -> None:
    """Test a subscriber leaving, or sending another away, mid round.

    Like the bus, the round wakes who was there when it began. The next one
    does not wake who left.
    """
    seen: list[str] = []
    unsubscribes: dict[str, Any] = {}

    def _subscribe(name: str) -> None:
        """Subscribe one that leaves, and sends the next away, when woken."""

        @callback
        def _woken(_: Event) -> None:
            seen.append(name)
            if (unsubscribe := unsubscribes.pop(name, None)) is not None:
                unsubscribe()
            if unsubscribes:
                unsubscribes.pop(next(iter(unsubscribes)))()

        unsubscribes[name] = async_listen_entity_added_or_removed(
            hass, domain="script", action=_woken
        )

    before = _state_changed_listeners(hass)
    for name in ("first", "second", "third"):
        _subscribe(name)

    await _change(hass, "script.wake_up", None, State("script.wake_up", "off"))

    assert seen == ["first", "second", "third"]
    assert not unsubscribes
    assert _state_changed_listeners(hass) == before

    await _change(hass, "script.wake_up", State("script.wake_up", "off"), None)

    assert seen == ["first", "second", "third"]


async def test_who_is_woken_is_settled_before_anyone_is(
    hass: HomeAssistant,
) -> None:
    """Test an any-domain subscriber sending a domain one away mid event.

    Both were there when the event came, so both hear about it. The one sent
    away misses only what comes after.
    """
    seen: list[str] = []

    @callback
    def _any(_: Event) -> None:
        seen.append("any")
        unsubscribe_script()

    @callback
    def _script(_: Event) -> None:
        seen.append("script")

    unsubscribe_any = async_listen_entity_added_or_removed(
        hass, domain=True, action=_any
    )
    unsubscribe_script = async_listen_entity_added_or_removed(
        hass, domain="script", action=_script
    )

    await _change(hass, "script.wake_up", None, State("script.wake_up", "off"))
    assert seen == ["any", "script"]

    await _change(hass, "script.wake_up", State("script.wake_up", "off"), None)
    assert seen == ["any", "script", "any"]

    unsubscribe_any()


async def test_a_failing_subscriber_does_not_keep_the_next_asleep(
    hass: HomeAssistant, caplog: pytest.LogCaptureFixture
) -> None:
    """Test one subscriber raising leaves the others woken, and is logged."""
    seen: list[str] = []

    @callback
    def _fails(_: Event) -> None:
        msg = "Boo"
        raise RuntimeError(msg)

    async_listen_entity_added_or_removed(hass, domain="script", action=_fails)
    async_listen_entity_added_or_removed(
        hass, domain="script", action=lambda _: seen.append("woken")
    )

    await _change(hass, "script.wake_up", None, State("script.wake_up", "off"))

    assert seen == ["woken"]
    assert "Error waking" in caplog.text


@pytest.mark.parametrize(
    ("entity_id", "old_state", "new_state", "expected_wakes"),
    [
        (
            "automation.haunted",
            State("automation.haunted", STATE_ON),
            State("automation.haunted", STATE_OFF),
            1,
        ),
        (
            "automation.haunted",
            State("automation.haunted", STATE_OFF),
            State("automation.haunted", STATE_ON),
            1,
        ),
        (
            "automation.haunted",
            State("automation.haunted", STATE_ON),
            State("automation.haunted", STATE_ON, {"last_triggered": "now"}),
            0,
        ),
        ("automation.haunted", None, State("automation.haunted", STATE_ON), 0),
        ("automation.haunted", State("automation.haunted", STATE_ON), None, 0),
        (
            "automation.haunted",
            State("automation.haunted", STATE_ON),
            State("automation.haunted", STATE_UNAVAILABLE, _RESTORED),
            0,
        ),
        (
            "switch.haunted",
            State("switch.haunted", STATE_ON),
            State("switch.haunted", STATE_OFF),
            0,
        ),
    ],
    ids=[
        "turned off",
        "turned on",
        "ran",
        "appeared",
        "removed",
        "restored",
        "a switch turned off",
    ],
)
async def test_automation_turned_on_or_off_wakes_only_on_the_switch(
    hass: HomeAssistant,
    entity_id: str,
    old_state: State | None,
    new_state: State | None,
    expected_wakes: int,
) -> None:
    """Test only an automation going between on and off wakes anybody."""
    wakes = [0, 0]

    async def _first(_: Event) -> None:
        wakes[0] += 1

    async def _second(_: Event) -> None:
        wakes[1] += 1

    async_listen_automation_turned_on_or_off(hass, _first)
    async_listen_automation_turned_on_or_off(hass, _second)

    await _change(hass, entity_id, old_state, new_state)

    assert wakes == [expected_wakes, expected_wakes]


class _ScriptRepair(AbstractSpookRepair):
    """A repair that looks again when a script comes or goes."""

    domain = "script"
    repair = "mock_script_repair"
    inspect_on_entity_added_or_removed = "script"

    async def async_inspect(self) -> None:
        """Find nothing."""


async def test_repairs_share_the_listener_and_leave_nothing_behind(
    hass: HomeAssistant,
) -> None:
    """Test activated repairs add one listener between them, gone once off."""
    before = _state_changed_listeners(hass)

    repairs = [_ScriptRepair(hass) for _ in range(3)]
    for repair in repairs:
        await repair.async_activate()
    assert _state_changed_listeners(hass) == before + 1

    for repair in repairs:
        await repair.async_deactivate()
    assert _state_changed_listeners(hass) == before
