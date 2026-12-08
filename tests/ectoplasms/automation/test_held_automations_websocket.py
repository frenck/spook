"""Tests for spook/held_automations/subscribe."""

# The register's listeners are what one of these is about, and there is no
# public way at them.
# ruff: noqa: SLF001
# pylint: disable=protected-access,wrong-import-order
from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any

from homeassistant.config_entries import ConfigEntryState
from homeassistant.const import EVENT_HOMEASSISTANT_STARTED, STATE_OFF, STATE_ON
from homeassistant.core import CoreState, State
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util
import pytest
from pytest_homeassistant.common import (
    MockConfigEntry,
    async_fire_time_changed,
    mock_restore_cache,
)

from custom_components import spook
from custom_components.spook.const import DOMAIN
from custom_components.spook.ectoplasms.automation.services import (
    snooze,
    turn_on_for,
)
from custom_components.spook.repairs import RepairSetupState
from custom_components.spook.controls.timed_states import (
    DATA_TIMED_STATES,
    STORAGE_KEY,
    STORAGE_VERSION,
)

if TYPE_CHECKING:
    from datetime import datetime

    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.common import MockUser
    from pytest_homeassistant.typing import MockHAClientWebSocket, WebSocketGenerator

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

COMMAND = "spook/held_automations/subscribe"

SLEEPER = "automation.sleeper"
OTHER = "automation.other"
AN_HOUR = timedelta(hours=1)

CONFIG = {
    "automation": [
        {
            "id": name,
            "alias": name.title(),
            "triggers": [{"trigger": "state", "entity_id": "input_boolean.x"}],
            "actions": [],
        }
        for name in ("sleeper", "other")
    ]
}


class _NoServices:
    """Service manager that sets up no actions; the two needed come by hand."""

    def __init__(self, hass: HomeAssistant) -> None:
        """Initialize the service manager."""
        self.hass = hass

    async def async_setup(self) -> None:
        """Set up no services."""

    def async_on_unload(self) -> None:
        """Unload no services."""


class _NoRepairs:
    """Repair manager that sets up no repairs."""

    # What Spook's happiness reads of a repair manager: no rules at all.
    setup_state = RepairSetupState.SET_UP
    repairs: frozenset[Any] = frozenset()
    rules: dict[str, Any] = {}

    def __init__(self, hass: HomeAssistant) -> None:
        """Initialize the repair manager."""
        self.hass = hass

    async def async_setup(self, *, spread_first_inspections: bool = False) -> None:
        """Set up no repairs."""

    async def async_on_unload(self) -> None:
        """Unload no repairs."""

    def async_note_the_unload(self) -> None:
        """Note an unload, with no rules to stop switching."""


@pytest.fixture(name="set_up_spook")
def fixture_set_up_spook(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    skip_dependency_setup: None,
) -> Any:
    """Return what sets Spook up, with the automations and the two actions.

    The repairs, the other actions and the platforms stay out: setting them up
    takes long, and the subscription does not care whether they are there.
    """
    _ = skip_dependency_setup

    async def _async_forward_no_platforms(
        _hass: HomeAssistant, _entry: ConfigEntry
    ) -> None:
        """Forward no ectoplasm setup."""

    monkeypatch.setattr(spook, "PLATFORMS", [])
    monkeypatch.setattr(spook, "link_sub_integrations", lambda _hass: set())
    monkeypatch.setattr(spook, "async_forward_setup_entry", _async_forward_no_platforms)
    monkeypatch.setattr(spook, "SpookServiceManager", _NoServices)
    monkeypatch.setattr(spook, "SpookRepairManager", _NoRepairs)

    async def _async_set_up(*, running: bool = True) -> MockConfigEntry:
        # With dependencies skipped, the websocket API would find no web
        # server.
        assert await async_setup_component(hass, "http", {})
        assert await async_setup_component(hass, "automation", CONFIG)
        await hass.async_block_till_done()

        if running:
            hass.set_state(CoreState.running)

        entry = MockConfigEntry(domain=DOMAIN, title="Your homie", data={})
        entry.add_to_hass(hass)
        assert await hass.config_entries.async_setup(entry.entry_id)
        await hass.async_block_till_done()

        snooze.SpookService(hass).async_register()
        turn_on_for.SpookService(hass).async_register()

        return entry

    return _async_set_up


async def _subscribe(client: MockHAClientWebSocket) -> int:
    """Subscribe, check Home Assistant took it, and return its message ID."""
    await client.send_json_auto_id({"type": COMMAND})
    response = await client.receive_json()

    assert response["success"], response
    return response["id"]


async def _next_event(client: MockHAClientWebSocket, msg_id: int) -> dict[str, Any]:
    """Return the next event of the subscription."""
    message = await client.receive_json()

    assert message["id"] == msg_id
    assert message["type"] == "event"
    return message["event"]


async def _hold(hass: HomeAssistant, action: str, entity_id: str = SLEEPER) -> None:
    """Hold an automation for an hour with one of Spook's actions."""
    await hass.services.async_call(
        "automation",
        action,
        {"entity_id": entity_id, "duration": {"hours": 1}},
        blocking=True,
    )
    await hass.async_block_till_done()


async def _pass(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, amount: timedelta
) -> None:
    """Let a stretch of time go by."""
    freezer.tick(amount)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()


def _held(state: str, until: datetime) -> dict[str, str]:
    """Return one automation in an event, the way the frontend reads it."""
    return {"state": state, "until": until.isoformat()}


async def test_the_first_event_is_what_is_held_now(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test the subscription starts with the whole picture, even an empty one.

    A frontend that waits for a change before it shows anything shows nothing
    on a quiet day.
    """
    await set_up_spook()
    client = await hass_ws_client(hass)

    msg_id = await _subscribe(client)

    assert await _next_event(client, msg_id) == {"held": {}}


async def test_a_snooze_shows_and_goes_again(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a snooze is sent when it starts, and again when it is over.

    The premise first: the snooze action is what holds the automation, and
    holds it off. Then what the frontend hears: off, until an hour from now,
    and nothing held once the hour is up and the automation is back on.
    """
    await set_up_spook()
    client = await hass_ws_client(hass)
    msg_id = await _subscribe(client)
    assert await _next_event(client, msg_id) == {"held": {}}

    until = dt_util.utcnow() + AN_HOUR
    await _hold(hass, "snooze")

    assert hass.states.get(SLEEPER).state == STATE_OFF
    assert await _next_event(client, msg_id) == {
        "held": {SLEEPER: _held(STATE_OFF, until)}
    }

    await _pass(hass, freezer, AN_HOUR + timedelta(minutes=1))

    assert hass.states.get(SLEEPER).state == STATE_ON, "it never woke up"
    assert await _next_event(client, msg_id) == {"held": {}}


@pytest.mark.usefixtures("freezer")
async def test_turned_on_for_a_while_shows_as_held_on(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
) -> None:
    """Test an automation turned on for a while is held on, not off."""
    await set_up_spook()
    await hass.services.async_call(
        "automation", "turn_off", {"entity_id": SLEEPER}, blocking=True
    )
    client = await hass_ws_client(hass)
    msg_id = await _subscribe(client)
    assert await _next_event(client, msg_id) == {"held": {}}

    until = dt_util.utcnow() + AN_HOUR
    await _hold(hass, "turn_on_for")

    assert hass.states.get(SLEEPER).state == STATE_ON
    assert await _next_event(client, msg_id) == {
        "held": {SLEEPER: _held(STATE_ON, until)}
    }


@pytest.mark.usefixtures("freezer")
async def test_only_automations_are_sent(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
) -> None:
    """Test something else held in the same register stays out of it.

    `homeassistant.turn_on_for` holds a light or a switch in the register
    the automations are in. Leaked, the frontend would hear about the lamp
    first, as if it were an automation.
    """
    await set_up_spook()
    assert await async_setup_component(
        hass, "input_boolean", {"input_boolean": {"lamp": {}}}
    )
    client = await hass_ws_client(hass)
    msg_id = await _subscribe(client)
    assert await _next_event(client, msg_id) == {"held": {}}

    await hass.data[DATA_TIMED_STATES].async_hold(
        "input_boolean.lamp", AN_HOUR, STATE_ON
    )
    await hass.async_block_till_done()
    assert hass.states.get("input_boolean.lamp").state == STATE_ON

    until = dt_util.utcnow() + AN_HOUR
    await _hold(hass, "snooze")

    assert await _next_event(client, msg_id) == {
        "held": {SLEEPER: _held(STATE_OFF, until)}
    }


async def test_putting_it_back_by_hand_ends_it(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
) -> None:
    """Test a snooze cancelled by turning the automation on is sent as gone.

    Not only a snooze that runs out ends: turning the automation back on by
    hand cancels it, and a tile still saying "back at" would be wrong.
    """
    await set_up_spook()
    await _hold(hass, "snooze")
    client = await hass_ws_client(hass)
    msg_id = await _subscribe(client)
    assert SLEEPER in (await _next_event(client, msg_id))["held"]

    await hass.services.async_call(
        "automation", "turn_on", {"entity_id": SLEEPER}, blocking=True
    )
    await hass.async_block_till_done()

    assert await _next_event(client, msg_id) == {"held": {}}


async def test_snoozing_again_sends_the_new_time(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test asking for longer moves the time the frontend shows."""
    await set_up_spook()
    await _hold(hass, "snooze")
    client = await hass_ws_client(hass)
    msg_id = await _subscribe(client)
    await _next_event(client, msg_id)

    freezer.tick(timedelta(minutes=10))
    until = dt_util.utcnow() + AN_HOUR
    await _hold(hass, "snooze")

    assert await _next_event(client, msg_id) == {
        "held": {SLEEPER: _held(STATE_OFF, until)}
    }


async def test_a_user_without_admin_rights_follows_it_too(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
    set_up_spook: Any,
) -> None:
    """Test it is open to everybody who may read the automations.

    Dashboards are for everybody in the house, so this command cannot be
    for administrators only. A read-only user may read every entity, and
    gets every held automation.
    """
    await set_up_spook()
    await _hold(hass, "snooze")
    client = await hass_ws_client(hass, hass_read_only_access_token)

    msg_id = await _subscribe(client)

    assert set((await _next_event(client, msg_id))["held"]) == {SLEEPER}


async def test_a_user_only_gets_the_automations_they_may_read(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_user: MockUser,
    hass_read_only_access_token: str,
    set_up_spook: Any,
) -> None:
    """Test a user limited to some entities only hears about those.

    The same entities Home Assistant hands them the states of. One they may
    not read changing is not news to them either: no event at all.
    """
    await set_up_spook()
    hass_read_only_user.mock_policy({"entities": {"entity_ids": {SLEEPER: True}}})
    # The premise: this is a user Home Assistant itself filters.
    assert not hass_read_only_user.permissions.access_all_entities("read")
    assert not hass_read_only_user.permissions.check_entity(OTHER, "read")

    client = await hass_ws_client(hass, hass_read_only_access_token)
    msg_id = await _subscribe(client)
    assert await _next_event(client, msg_id) == {"held": {}}

    await _hold(hass, "snooze", OTHER)
    await _hold(hass, "snooze", SLEEPER)

    # The first event after the empty one is about the one they may read, so
    # the snooze of the other one sent nothing.
    assert set((await _next_event(client, msg_id))["held"]) == {SLEEPER}


async def test_permissions_that_change_count_from_the_next_event(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_user: MockUser,
    hass_read_only_access_token: str,
    set_up_spook: Any,
) -> None:
    """Test a user who may read less now hears less, on the same connection.

    Moving a user to another group keeps their connection open, so what they
    may read is asked again for every event, not once at the start.
    """
    await set_up_spook()
    client = await hass_ws_client(hass, hass_read_only_access_token)
    msg_id = await _subscribe(client)
    assert await _next_event(client, msg_id) == {"held": {}}

    # The premise: this user may read everything, until now.
    assert hass_read_only_user.permissions.access_all_entities("read")
    hass_read_only_user.mock_policy({"entities": {"entity_ids": {SLEEPER: True}}})

    await _hold(hass, "snooze", OTHER)
    await _hold(hass, "snooze", SLEEPER)

    assert set((await _next_event(client, msg_id))["held"]) == {SLEEPER}


async def test_a_snooze_across_a_restart_is_still_there(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_storage: dict[str, Any],
    set_up_spook: Any,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a snooze written down before a restart is sent after it.

    The premise: a snooze is written down, the automation keeps its state
    across a restart, and the register picks the snooze up again. So after a
    restart the automation is still off, still owed its wake-up, and the
    frontend hears the time it was told before the restart. One whose time
    ran out while Home Assistant was down is put back at the start, and the
    frontend hears that it went.
    """
    still_asleep = dt_util.utcnow() + AN_HOUR
    overslept = dt_util.utcnow() - AN_HOUR
    hass_storage[STORAGE_KEY] = {
        "version": STORAGE_VERSION,
        "data": {
            SLEEPER: {"until": still_asleep.isoformat(), "state": STATE_OFF},
            OTHER: {"until": overslept.isoformat(), "state": STATE_OFF},
        },
    }
    mock_restore_cache(hass, (State(SLEEPER, STATE_OFF), State(OTHER, STATE_OFF)))
    hass.set_state(CoreState.not_running)

    await set_up_spook(running=False)
    assert hass.states.get(SLEEPER).state == STATE_OFF
    assert hass.states.get(OTHER).state == STATE_OFF

    # A frontend that is there before Home Assistant finished starting.
    client = await hass_ws_client(hass)
    msg_id = await _subscribe(client)
    assert await _next_event(client, msg_id) == {
        "held": {
            SLEEPER: _held(STATE_OFF, still_asleep),
            OTHER: _held(STATE_OFF, overslept),
        }
    }

    hass.set_state(CoreState.running)
    hass.bus.async_fire(EVENT_HOMEASSISTANT_STARTED)
    await hass.async_block_till_done()

    assert hass.states.get(OTHER).state == STATE_ON, "it slept through its alarm"
    assert hass.states.get(SLEEPER).state == STATE_OFF
    assert await _next_event(client, msg_id) == {
        "held": {SLEEPER: _held(STATE_OFF, still_asleep)}
    }

    # And one that comes later gets the same, from the start.
    late_client = await hass_ws_client(hass)
    late_id = await _subscribe(late_client)
    assert await _next_event(late_client, late_id) == {
        "held": {SLEEPER: _held(STATE_OFF, still_asleep)}
    }

    await _pass(hass, freezer, AN_HOUR + timedelta(minutes=1))
    assert hass.states.get(SLEEPER).state == STATE_ON
    assert await _next_event(client, msg_id) == {"held": {}}


async def test_an_unload_ends_it_and_says_so(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
) -> None:
    """Test unloading Spook sends a last event, and the subscription ends.

    Without that last word a tile would keep saying "back at" for a snooze
    nobody keeps any more. Set up again, a new subscription works, and the
    old one hears nothing more.
    """
    entry = await set_up_spook()
    client = await hass_ws_client(hass)
    msg_id = await _subscribe(client)
    await _next_event(client, msg_id)

    assert await hass.config_entries.async_unload(entry.entry_id)
    await hass.async_block_till_done()
    assert entry.state is ConfigEntryState.NOT_LOADED

    assert await _next_event(client, msg_id) == {"not_loaded": True}

    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    new_id = await _subscribe(client)
    assert await _next_event(client, new_id) == {"held": {}}

    await _hold(hass, "snooze")

    # The next message is the new subscription's: the old one is gone.
    assert set((await _next_event(client, new_id))["held"]) == {SLEEPER}


async def test_a_connection_that_goes_stops_listening(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
) -> None:
    """Test a closed connection leaves nothing behind in the register.

    Every dashboard ever opened would otherwise stay on its list until Spook
    unloads.
    """
    await set_up_spook()
    timed_states = hass.data[DATA_TIMED_STATES]
    client = await hass_ws_client(hass)
    msg_id = await _subscribe(client)
    await _next_event(client, msg_id)
    assert len(timed_states._listeners) == 1

    await client.close()
    await hass.async_block_till_done()

    assert not timed_states._listeners


async def test_unsubscribing_stops_listening(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
) -> None:
    """Test the frontend letting go leaves nothing behind in the register."""
    await set_up_spook()
    timed_states = hass.data[DATA_TIMED_STATES]
    client = await hass_ws_client(hass)
    msg_id = await _subscribe(client)
    await _next_event(client, msg_id)

    await client.send_json_auto_id(
        {"type": "unsubscribe_events", "subscription": msg_id}
    )
    assert (await client.receive_json())["success"]

    assert not timed_states._listeners
