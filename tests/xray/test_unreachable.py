"""Tests for since when X-ray says a device is not reachable.

Each test sets up the premise the way Home Assistant produces it: real
registries, real states, frozen time. The restarts go through the disk.
"""

# What the tracker noted is read straight from it.
# ruff: noqa: SLF001
# pylint: disable=protected-access
from __future__ import annotations

from datetime import datetime, timedelta
import time
from typing import TYPE_CHECKING, Any

from homeassistant.const import (
    EVENT_HOMEASSISTANT_START,
    EVENT_HOMEASSISTANT_STARTED,
    STATE_ON,
    STATE_UNAVAILABLE,
    STATE_UNKNOWN,
)
from homeassistant.core import CoreState, Event
from homeassistant.helpers import device_registry as dr, entity_registry as er
from homeassistant.util import dt as dt_util
import pytest
from pytest_homeassistant.common import MockConfigEntry, async_fire_time_changed

from custom_components.spook.xray.device_availability import SETTLE_AFTER_START
from custom_components.spook.xray.model import (
    STATE_DEVICE_UNAVAILABLE,
    async_device_state,
    async_read_model,
)
from custom_components.spook.xray.unreachable import (
    BACK_AFTER,
    DATA_XRAY_UNREACHABLE,
    DATA_XRAY_UNREACHABLE_MEMORY,
    STORAGE_KEY,
    UNKNOWN,
    Unreachable,
    UnreachableTracker,
    _async_load_memory,
    _Memory,
    _may_change_reach,
    async_remove_xray_unreachable,
    async_setup_xray_unreachable,
    async_unreachable_since,
)

from .test_model_benchmark import large_home

if TYPE_CHECKING:
    from collections.abc import Callable, Iterator

    from freezegun.api import FrozenDateTimeFactory

    from homeassistant.core import HomeAssistant

A_MONTH_AGO = datetime.fromisoformat("2026-11-04T12:00:00+00:00")
NOW = datetime.fromisoformat("2026-12-04T12:00:00+00:00")

# The save delay, and a second.
_PAST_THE_SAVE = timedelta(seconds=11)

# Ceilings for one state change and for settling, in seconds. Well above a
# laptop, for a slow runner in CI.
_VALUE_SECONDS = 0.000_05
_CROSSING_SECONDS = 0.000_5
_SETTLE_SECONDS = 0.1


class _Home:
    """A home with one integration, its devices, and their entities."""

    def __init__(self, hass: HomeAssistant, domain: str = "test") -> None:
        """Add a config entry."""
        self.hass = hass
        self.domain = domain
        self.entry = MockConfigEntry(domain=domain, title=domain)
        self.entry.add_to_hass(hass)

    def device(self, name: str, **kwargs: Any) -> str:
        """Add a device of this integration, and return its ID."""
        return (
            dr.async_get(self.hass)
            .async_get_or_create(
                config_entry_id=self.entry.entry_id,
                identifiers={(self.domain, name)},
                name=name,
                **kwargs,
            )
            .id
        )

    def entity(
        self,
        device_id: str | None,
        key: str,
        state: str | None = STATE_ON,
        **kwargs: Any,
    ) -> str:
        """Add an entity to a device, in a state, and return its ID."""
        entry = er.async_get(self.hass).async_get_or_create(
            "sensor",
            self.domain,
            f"{device_id}-{key}",
            config_entry=self.entry,
            device_id=device_id,
            **kwargs,
        )
        if state is not None:
            self.hass.states.async_set(entry.entity_id, state)
        return entry.entity_id


_STARTED: list[UnreachableTracker] = []


@pytest.fixture(autouse=True)
def stop_trackers(freezer: FrozenDateTimeFactory) -> Iterator[None]:
    """Freeze the time, and stop every tracker a test started."""
    freezer.move_to(NOW)
    yield
    while _STARTED:
        _STARTED.pop().async_stop()


def _start(hass: HomeAssistant, memory: _Memory) -> UnreachableTracker:
    """Start a tracker on a memory, in whatever state Home Assistant is."""
    tracker = hass.data[DATA_XRAY_UNREACHABLE] = UnreachableTracker(hass, memory)
    tracker.async_start()
    _STARTED.append(tracker)
    return tracker


def _settled(hass: HomeAssistant, memory: _Memory | None = None) -> UnreachableTracker:
    """Return a tracker for a home that settled long ago, so it notes at once."""
    hass.set_state(CoreState.running)
    memory = memory or _Memory(hass, None)
    memory.settles_at = dt_util.utcnow() - timedelta(hours=1)
    tracker = _start(hass, memory)
    assert tracker.settled
    return tracker


def _starting(hass: HomeAssistant, memory: _Memory) -> UnreachableTracker:
    """Return a tracker set up while Home Assistant starts, like Spook is."""
    hass.set_state(CoreState.starting)
    return _start(hass, memory)


async def _later(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, delta: timedelta
) -> datetime:
    """Move the time on, let what was due run, and return the new now."""
    freezer.tick(delta)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()
    return dt_util.utcnow()


async def _started(hass: HomeAssistant) -> None:
    """Say Home Assistant started, the way it does."""
    hass.set_state(CoreState.running)
    hass.bus.async_fire(EVENT_HOMEASSISTANT_STARTED)
    await hass.async_block_till_done()


def _set(hass: HomeAssistant, entity_id: str, state: str) -> None:
    """Set a state, and make sure it is a change, not only an attribute."""
    hass.states.async_set(entity_id, state)


async def test_a_device_that_goes_went_at_that_moment(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test the plain case: seen reporting, then every entity unavailable."""
    home = _Home(hass)
    lamp = home.device("lamp")
    light = home.entity(lamp, "light")
    power = home.entity(lamp, "power", "5")
    tracker = _settled(hass)
    assert async_unreachable_since(hass, lamp) is None

    await _later(hass, freezer, timedelta(minutes=1))
    _set(hass, light, STATE_UNAVAILABLE)
    await hass.async_block_till_done()
    # One entity still reports: reachable.
    assert async_unreachable_since(hass, lamp) is None

    went = await _later(hass, freezer, timedelta(minutes=1))
    _set(hass, power, STATE_UNAVAILABLE)
    await hass.async_block_till_done()
    assert async_unreachable_since(hass, lamp) == Unreachable(at=went, exact=True)

    # It stays at the moment it went, whatever else changes.
    await _later(hass, freezer, timedelta(hours=1))
    hass.states.async_set(light, STATE_UNAVAILABLE, {"changed": True})
    hass.states.async_remove(light)
    await hass.async_block_till_done()
    assert async_unreachable_since(hass, lamp) == Unreachable(at=went, exact=True)

    # Back: reachable for X-ray at once. Forgotten once it reported a while.
    _set(hass, power, "5")
    await hass.async_block_till_done()
    assert async_unreachable_since(hass, lamp) is None
    assert lamp in tracker._memory.unreachable

    await _later(hass, freezer, BACK_AFTER)
    assert lamp not in tracker._memory.unreachable


async def test_a_device_goes_with_the_last_of_its_parts(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a device whose parts report is reachable, until the last part goes.

    Shaped like a Lightwave Smart double socket: the device behind its link
    has only a connectivity sensor, unavailable, and each socket is a device
    behind it of the same maker and model.
    """
    home = _Home(hass, "lightwave_smart")
    product = {"manufacturer": "LightwaveRF", "model": "L42"}
    link = home.device("link", manufacturer="LightwaveRF", model="L2")
    sockets = home.device("sockets", via_device_id=link, **product)
    home.entity(sockets, "connectivity", STATE_UNAVAILABLE)
    left = home.entity(home.device("left", via_device_id=sockets, **product), "on")
    right = home.entity(home.device("right", via_device_id=sockets, **product), "on")
    _settled(hass)
    assert async_unreachable_since(hass, sockets) is None

    await _later(hass, freezer, timedelta(minutes=1))
    _set(hass, left, STATE_UNAVAILABLE)
    await hass.async_block_till_done()
    assert async_unreachable_since(hass, sockets) is None

    went = await _later(hass, freezer, timedelta(minutes=1))
    _set(hass, right, STATE_UNAVAILABLE)
    await hass.async_block_till_done()
    assert async_unreachable_since(hass, sockets) == Unreachable(at=went, exact=True)

    _set(hass, right, STATE_ON)
    await hass.async_block_till_done()
    assert async_unreachable_since(hass, sockets) is None


async def test_unknown_is_reachable(hass: HomeAssistant) -> None:
    """Test unknown is a device that talks, as X-ray marks it."""
    home = _Home(hass)
    lamp = home.device("lamp")
    light = home.entity(lamp, "light")
    _settled(hass)

    _set(hass, light, STATE_UNKNOWN)
    await hass.async_block_till_done()
    assert async_unreachable_since(hass, lamp) is None


async def test_the_moment_follows_the_mark(  # pylint: disable=too-many-locals
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test there is a moment exactly when X-ray marks a device not reachable.

    Every shape of device at once, read by X-ray's own rule from its own
    model, through every change. A part of a device, and twins whose
    entities all belong to one of them, included: the registries must see
    what the model sees.
    """
    home = _Home(hass)
    reports = home.device("reports")
    home.entity(reports, "one")
    gone = home.device("gone")
    gone_entity = home.entity(gone, "one", STATE_UNAVAILABLE)
    half = home.device("half")
    half_entity = home.entity(half, "one")
    home.entity(half, "two", STATE_UNAVAILABLE)
    no_state = home.device("no_state")
    home.entity(no_state, "one", state=None)
    nothing = home.device("nothing")
    only_disabled = home.device("only_disabled")
    home.entity(
        only_disabled,
        "one",
        STATE_UNAVAILABLE,
        disabled_by=er.RegistryEntryDisabler.USER,
    )
    disabled = home.device("disabled", disabled_by=dr.DeviceEntryDisabler.USER)
    home.entity(disabled, "one", STATE_UNAVAILABLE)

    # A part: a channel of a relay, its own device with its own entity.
    devices_registry = dr.async_get(hass)
    relay = home.device("relay")
    relay_entity = home.entity(relay, "power")
    channel = devices_registry.async_get_or_create_child(
        config_entry_id=home.entry.entry_id,
        identifiers={(home.domain, "relay-1")},
        name="Channel 1",
        parent_device_id=relay,
    ).id
    channel_entity = home.entity(channel, "switch", STATE_UNAVAILABLE)

    # Twins: a plug, and the router's client for it. Every entity is the
    # router's.
    mac = {(dr.CONNECTION_NETWORK_MAC, "02:00:00:00:00:01")}
    plug = _Home(hass, "shelly").device("plug", connections=mac)
    router = _Home(hass, "unifi")
    client = router.device("client", connections=mac)
    client_entity = router.entity(client, "tracker")

    devices = (
        reports,
        gone,
        half,
        no_state,
        nothing,
        only_disabled,
        disabled,
        relay,
        channel,
        plug,
        client,
    )

    def _agrees() -> None:
        model = async_read_model(hass)
        assert model.devices[channel].part_of == relay
        assert model.devices[plug].same_as == (client,)
        for device_id in devices:
            marked = (
                async_device_state(hass, model, model.devices[device_id])
                == STATE_DEVICE_UNAVAILABLE
            )
            unreachable = async_unreachable_since(hass, device_id)
            assert (unreachable is not None) is marked, device_id
            # Settled: every device marked has a moment written down.
            assert unreachable != UNKNOWN, device_id

    _settled(hass)
    _agrees()

    await _later(hass, freezer, timedelta(minutes=1))
    _set(hass, half_entity, STATE_UNAVAILABLE)
    _set(hass, gone_entity, "back")
    _set(hass, relay_entity, STATE_UNAVAILABLE)
    _set(hass, channel_entity, STATE_ON)
    _set(hass, client_entity, STATE_UNAVAILABLE)
    await hass.async_block_till_done()
    _agrees()

    devices_registry.async_update_child_device(
        channel, disabled_by=dr.DeviceEntryDisabler.USER
    )
    await hass.async_block_till_done()
    _agrees()


async def test_a_restart_keeps_the_moment(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a device not reachable for a month is not so for a minute after a restart.

    The premise: at a start, Home Assistant writes `unavailable` with the
    start as `last_changed`. Through the disk: a restart is a new run with
    nothing in memory but the file.
    """
    home = _Home(hass)
    lamp = home.device("lamp")
    light = home.entity(lamp, "light")
    memory = await _async_load_memory(hass)
    _settled(hass, memory)

    went = await _later(hass, freezer, timedelta(minutes=1))
    _set(hass, light, STATE_UNAVAILABLE)
    await hass.async_block_till_done()

    await _later(hass, freezer, _PAST_THE_SAVE)
    assert hass_storage[STORAGE_KEY]["version"] == 1
    assert hass_storage[STORAGE_KEY]["data"] == {
        "devices": {lamp: {"at": went.isoformat(), "exact": True}}
    }

    # The restart, a day later. The state starts over, like at every start.
    _STARTED.pop().async_stop()
    del hass.data[DATA_XRAY_UNREACHABLE_MEMORY]
    del hass.data[DATA_XRAY_UNREACHABLE]
    await _later(hass, freezer, timedelta(days=1))
    hass.states.async_remove(light)
    hass.set_state(CoreState.not_running)
    restarted = await _async_load_memory(hass)
    assert restarted is not memory
    tracker = _starting(hass, restarted)
    hass.bus.async_fire(EVENT_HOMEASSISTANT_START)
    hass.states.async_set(light, STATE_UNAVAILABLE, {"restored": True})
    await _started(hass)
    assert hass.states.get(light).last_changed > went

    # Before settling, the written moment is already there to read.
    assert async_unreachable_since(hass, lamp) == Unreachable(at=went, exact=True)

    await _later(hass, freezer, SETTLE_AFTER_START)
    assert tracker.settled
    assert async_unreachable_since(hass, lamp) == Unreachable(at=went, exact=True)


async def test_a_start_without_anything_written_is_at_least_since_settling(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a device that went while Spook did not look gets no made-up moment.

    Not the start of Home Assistant, which its state says: the moment Spook
    first saw it, and not exact.
    """
    home = _Home(hass)
    lamp = home.device("lamp")
    light = home.entity(lamp, "light", STATE_UNAVAILABLE)
    tracker = _starting(hass, _Memory(hass, None))
    await _started(hass)

    assert not tracker.settled
    assert async_unreachable_since(hass, lamp) == UNKNOWN
    assert not tracker._memory.unreachable

    settled_at = await _later(hass, freezer, SETTLE_AFTER_START)
    assert async_unreachable_since(hass, lamp) == Unreachable(
        at=settled_at, exact=False
    )
    assert hass.states.get(light).last_changed < settled_at


async def test_a_start_notes_nothing_and_wipes_nothing(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test the moment everything is without a state while starting.

    No moment for every device, and no moment written down lost, not even
    for a device that reports for a moment: an entity added as `unknown`
    before its first update says it is unavailable. Settling decides, and
    only a device that reported for a while is back.
    """
    home = _Home(hass)
    lamp = home.device("lamp")
    light = home.entity(lamp, "light", state=None)
    plug = home.device("plug")
    switch = home.entity(plug, "switch", state=None)
    heater = home.device("heater")
    thermostat = home.entity(heater, "thermostat", state=None)
    sensor = home.device("sensor")
    home.entity(sensor, "temperature", state=None)
    memory = _Memory(
        hass,
        None,
        {
            "devices": {
                device_id: {"at": A_MONTH_AGO.isoformat(), "exact": True}
                for device_id in (lamp, plug, heater)
            }
        },
    )
    tracker = _starting(hass, memory)
    hass.bus.async_fire(EVENT_HOMEASSISTANT_START)
    for entity_id in (light, switch, thermostat):
        hass.states.async_set(entity_id, STATE_UNAVAILABLE, {"restored": True})
    await _started(hass)
    await _later(hass, freezer, timedelta(minutes=1))

    # Added by their integration: unknown, until the first update.
    _set(hass, switch, STATE_UNKNOWN)
    _set(hass, thermostat, STATE_UNKNOWN)
    await hass.async_block_till_done()
    assert async_unreachable_since(hass, plug) is None
    assert set(memory.unreachable) == {lamp, plug, heater}

    # The plug is still gone. The heater is back.
    await _later(hass, freezer, timedelta(seconds=5))
    _set(hass, switch, STATE_UNAVAILABLE)
    _set(hass, thermostat, "21")
    await hass.async_block_till_done()
    assert set(memory.unreachable) == {lamp, plug, heater}
    assert not tracker.settled

    settled_at = await _later(hass, freezer, SETTLE_AFTER_START)
    assert memory.unreachable == {
        lamp: Unreachable(at=A_MONTH_AGO, exact=True),
        plug: Unreachable(at=A_MONTH_AGO, exact=True),
        sensor: Unreachable(at=settled_at, exact=False),
    }


async def test_a_stop_is_not_a_device_going(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test what goes while Home Assistant stops is not noted.

    Integrations disconnect and entities go while stopping. Noted, it would
    be written down at the final write, as exact, and a device that does
    not come back after the start would say it went at the stop.
    """
    home = _Home(hass)
    lamp = home.device("lamp")
    light = home.entity(lamp, "light")
    tracker = _settled(hass)

    await _later(hass, freezer, timedelta(minutes=1))
    hass.set_state(CoreState.stopping)
    _set(hass, light, STATE_UNAVAILABLE)
    await hass.async_block_till_done()

    assert not tracker._memory.unreachable


async def test_nothing_is_noted_or_forgotten_while_home_assistant_stops(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test every way the memory changes is refused while Home Assistant stops.

    Integrations let go of their devices then, and the final write would
    keep whatever was noted or forgotten. A device going, one coming back,
    one removed, one disabled, and the timer for one that is nearly back.
    """
    home = _Home(hass)
    lamp = home.device("lamp")
    light = home.entity(lamp, "light", STATE_UNAVAILABLE)
    sensor = home.device("sensor")
    home.entity(sensor, "temperature", STATE_UNAVAILABLE)
    heater = home.device("heater")
    thermostat = home.entity(heater, "thermostat", STATE_UNAVAILABLE)
    plug = home.device("plug")
    switch = home.entity(plug, "switch")
    stored = {
        device_id: {"at": A_MONTH_AGO.isoformat(), "exact": True}
        for device_id in (lamp, sensor, heater)
    }
    memory = _Memory(hass, None, {"devices": stored})
    _settled(hass, memory)
    noted = dict(memory.unreachable)

    # The lamp reports again, nearly a minute: its timer is due soon.
    _set(hass, light, STATE_ON)
    await hass.async_block_till_done()
    await _later(hass, freezer, BACK_AFTER - timedelta(seconds=5))

    hass.set_state(CoreState.stopping)
    hass.states.async_remove(light)
    _set(hass, switch, STATE_UNAVAILABLE)
    _set(hass, thermostat, STATE_ON)
    devices = dr.async_get(hass)
    devices.async_remove_device(sensor)
    devices.async_update_device(heater, disabled_by=dr.DeviceEntryDisabler.USER)
    await hass.async_block_till_done()
    await _later(hass, freezer, timedelta(seconds=10))

    assert memory.unreachable == noted


async def test_a_device_back_during_a_stop_sets_no_timer_again(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a device that reports past its minute during a stop.

    It is not forgotten then, so it is not back either: no timer that fires
    again and again for it.
    """
    home = _Home(hass)
    lamp = home.device("lamp")
    light = home.entity(lamp, "light", STATE_UNAVAILABLE)
    memory = _Memory(
        hass, None, {"devices": {lamp: {"at": A_MONTH_AGO.isoformat(), "exact": True}}}
    )
    tracker = _settled(hass, memory)
    _set(hass, light, STATE_ON)
    await hass.async_block_till_done()
    await _later(hass, freezer, BACK_AFTER - timedelta(seconds=5))

    hass.set_state(CoreState.stopping)
    await _later(hass, freezer, timedelta(seconds=10))

    assert memory.unreachable == {lamp: Unreachable(at=A_MONTH_AGO, exact=True)}
    assert tracker._stop_dropping is None


async def test_settling_while_home_assistant_stops_notes_nothing(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a stop within the wait after a start: settling notes nothing then."""
    home = _Home(hass)
    lamp = home.device("lamp")
    light = home.entity(lamp, "light")
    hass.set_state(CoreState.running)
    memory = _Memory(hass, None)
    _start(hass, memory)

    await _later(hass, freezer, SETTLE_AFTER_START - timedelta(seconds=5))
    hass.set_state(CoreState.stopping)
    hass.states.async_remove(light)
    await _later(hass, freezer, timedelta(seconds=10))

    assert not memory.unreachable


async def test_a_device_of_an_integration_that_did_not_load(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test entities with no state at all are a device not reachable, as X-ray marks it."""
    home = _Home(hass)
    lamp = home.device("lamp")
    home.entity(lamp, "light", state=None)
    _starting(hass, _Memory(hass, None))
    await _started(hass)
    settled_at = await _later(hass, freezer, SETTLE_AFTER_START)

    assert async_unreachable_since(hass, lamp) == Unreachable(
        at=settled_at, exact=False
    )


async def test_a_reload_of_an_integration(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test an integration reload, the way Home Assistant does one.

    Its states go, and come back as `unknown` until the first update. A
    device that was not reachable for a week keeps that week: the moment it
    reported was its entity being added. One that reports through it was
    not reachable for the reload, as X-ray marks it, and is back after.
    """
    home = _Home(hass)
    lamp = home.device("lamp")
    light = home.entity(lamp, "light")
    plug = home.device("plug")
    switch = home.entity(plug, "switch", STATE_UNAVAILABLE)
    memory = _Memory(
        hass, None, {"devices": {plug: {"at": A_MONTH_AGO.isoformat(), "exact": True}}}
    )
    tracker = _settled(hass, memory)
    reloaded = await _later(hass, freezer, timedelta(minutes=5))

    hass.states.async_remove(light)
    hass.states.async_remove(switch)
    await hass.async_block_till_done()
    _set(hass, light, STATE_UNKNOWN)
    _set(hass, switch, STATE_UNKNOWN)
    await hass.async_block_till_done()
    assert async_unreachable_since(hass, plug) is None

    await _later(hass, freezer, timedelta(seconds=10))
    _set(hass, light, STATE_ON)
    _set(hass, switch, STATE_UNAVAILABLE)
    await hass.async_block_till_done()
    assert async_unreachable_since(hass, plug) == Unreachable(
        at=A_MONTH_AGO, exact=True
    )
    assert async_unreachable_since(hass, lamp) is None
    assert memory.unreachable[lamp] == Unreachable(at=reloaded, exact=True)

    # Gone again later, the lamp went then: exact, it was back for a while.
    went = await _later(hass, freezer, BACK_AFTER)
    _set(hass, light, STATE_UNAVAILABLE)
    await hass.async_block_till_done()
    assert async_unreachable_since(hass, lamp) == Unreachable(at=went, exact=True)
    assert tracker._memory is memory


async def test_a_flap_after_settling_makes_up_no_exact_moment(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a device Spook never saw report for a while gets no exact moment.

    It came up `unknown` for a few seconds after a reload, nothing written
    down: at least since it went again, not exact.
    """
    home = _Home(hass)
    plug = home.device("plug")
    switch = home.entity(plug, "switch", STATE_UNAVAILABLE)
    _settled(hass)
    assert async_unreachable_since(hass, plug) is not None
    hass.data[DATA_XRAY_UNREACHABLE]._memory.unreachable.clear()

    await _later(hass, freezer, timedelta(minutes=5))
    _set(hass, switch, STATE_UNKNOWN)
    await hass.async_block_till_done()
    went = await _later(hass, freezer, timedelta(seconds=10))
    _set(hass, switch, STATE_UNAVAILABLE)
    await hass.async_block_till_done()

    assert async_unreachable_since(hass, plug) == Unreachable(at=went, exact=False)


async def test_a_reload_of_spook(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a reload of Spook keeps what it knew, and is honest about the gap.

    Through the setup Spook uses. The memory stays, the wait after the
    start is not done again. A device that went while Spook was not loaded
    went at least since Spook is back.
    """
    home = _Home(hass)
    lamp = home.device("lamp")
    light = home.entity(lamp, "light")
    plug = home.device("plug")
    switch = home.entity(plug, "switch")
    hass.set_state(CoreState.starting)
    stop = await async_setup_xray_unreachable(hass)
    await _started(hass)
    await _later(hass, freezer, SETTLE_AFTER_START)

    went = await _later(hass, freezer, timedelta(minutes=1))
    _set(hass, light, STATE_UNAVAILABLE)
    await hass.async_block_till_done()

    stop()
    assert async_unreachable_since(hass, lamp) is None
    await _later(hass, freezer, timedelta(minutes=1))
    _set(hass, switch, STATE_UNAVAILABLE)
    await hass.async_block_till_done()

    back = await _later(hass, freezer, timedelta(minutes=1))
    stop = await async_setup_xray_unreachable(hass)
    assert hass.data[DATA_XRAY_UNREACHABLE].settled
    assert async_unreachable_since(hass, lamp) == Unreachable(at=went, exact=True)
    assert async_unreachable_since(hass, plug) == Unreachable(at=back, exact=False)
    stop()


async def test_a_reload_of_spook_starts_the_minute_anew(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test the time Spook was not loaded does not count as reporting.

    The lamp, written down, reports again just before Spook reloads. It is
    back a minute after the reload: not at it, and not never. The plug
    reported all along, and goes right after the reload: Spook did not see
    it report for a minute, so it is not exact.
    """
    home = _Home(hass)
    lamp = home.device("lamp")
    light = home.entity(lamp, "light", STATE_UNAVAILABLE)
    plug = home.device("plug")
    switch = home.entity(plug, "switch")
    hass.set_state(CoreState.starting)
    stop = await async_setup_xray_unreachable(hass)
    await _started(hass)
    await _later(hass, freezer, SETTLE_AFTER_START)
    memory = hass.data[DATA_XRAY_UNREACHABLE_MEMORY]
    assert lamp in memory.unreachable

    await _later(hass, freezer, timedelta(minutes=5))
    _set(hass, light, STATE_ON)
    await hass.async_block_till_done()
    await _later(hass, freezer, timedelta(seconds=30))
    stop()
    await _later(hass, freezer, timedelta(minutes=2))

    stop = await async_setup_xray_unreachable(hass)
    assert hass.data[DATA_XRAY_UNREACHABLE].settled
    assert lamp in memory.unreachable

    went = await _later(hass, freezer, timedelta(seconds=5))
    _set(hass, switch, STATE_UNAVAILABLE)
    await hass.async_block_till_done()
    assert async_unreachable_since(hass, plug) == Unreachable(at=went, exact=False)

    await _later(hass, freezer, BACK_AFTER - timedelta(seconds=10))
    assert lamp in memory.unreachable
    await _later(hass, freezer, timedelta(seconds=10))
    assert lamp not in memory.unreachable
    stop()


async def test_a_reload_of_spook_while_starting_sees_who_reports(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a reload before settling counts reporting from the reload on.

    The lamp, written down, reports again while Home Assistant starts, and
    Spook reloads. Nothing changes for it after that, yet Spook saw it
    report all along: at settling it is back, and when it goes, that is
    exact.
    """
    home = _Home(hass)
    lamp = home.device("lamp")
    light = home.entity(lamp, "light", STATE_UNAVAILABLE)
    stored = {"devices": {lamp: {"at": A_MONTH_AGO.isoformat(), "exact": True}}}
    hass.data[DATA_XRAY_UNREACHABLE_MEMORY] = _Memory(hass, None, stored)
    hass.set_state(CoreState.starting)
    stop = await async_setup_xray_unreachable(hass)
    await _started(hass)

    await _later(hass, freezer, timedelta(minutes=1))
    _set(hass, light, STATE_ON)
    await hass.async_block_till_done()
    await _later(hass, freezer, timedelta(minutes=1))
    stop()
    stop = await async_setup_xray_unreachable(hass)
    assert not hass.data[DATA_XRAY_UNREACHABLE].settled

    await _later(hass, freezer, SETTLE_AFTER_START - timedelta(minutes=2))
    went = await _later(hass, freezer, timedelta(seconds=30))
    _set(hass, light, STATE_UNAVAILABLE)
    await hass.async_block_till_done()
    assert async_unreachable_since(hass, lamp) == Unreachable(at=went, exact=True)
    stop()


async def test_a_registry_change_while_starting_keeps_the_moment(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a device disabled and enabled again while starting keeps its moment.

    Settling decides, like it does for everything else that happens then.
    """
    home = _Home(hass)
    lamp = home.device("lamp")
    home.entity(lamp, "light", STATE_UNAVAILABLE)
    memory = _Memory(
        hass, None, {"devices": {lamp: {"at": A_MONTH_AGO.isoformat(), "exact": True}}}
    )
    _starting(hass, memory)
    await _started(hass)

    devices = dr.async_get(hass)
    devices.async_update_device(lamp, disabled_by=dr.DeviceEntryDisabler.USER)
    await hass.async_block_till_done()
    devices.async_update_device(lamp, disabled_by=None)
    await hass.async_block_till_done()

    await _later(hass, freezer, SETTLE_AFTER_START)
    assert memory.unreachable == {lamp: Unreachable(at=A_MONTH_AGO, exact=True)}


async def test_a_device_enabled_again_while_starting_reports_anew(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a device disabled and enabled while starting starts its minute over.

    It was not reachable for X-ray while disabled. Reporting before that
    does not make it back at settling. Home Assistant disables and enables
    its entities along with it, and those changes start the minute over.
    """
    home = _Home(hass)
    lamp = home.device("lamp")
    light = home.entity(lamp, "light", STATE_UNAVAILABLE)
    memory = _Memory(
        hass, None, {"devices": {lamp: {"at": A_MONTH_AGO.isoformat(), "exact": True}}}
    )
    _starting(hass, memory)
    await _started(hass)
    _set(hass, light, STATE_ON)
    await hass.async_block_till_done()

    await _later(hass, freezer, SETTLE_AFTER_START - timedelta(seconds=30))
    devices = dr.async_get(hass)
    devices.async_update_device(lamp, disabled_by=dr.DeviceEntryDisabler.USER)
    await hass.async_block_till_done()
    devices.async_update_device(lamp, disabled_by=None)
    await hass.async_block_till_done()

    await _later(hass, freezer, timedelta(seconds=30))
    assert memory.unreachable == {lamp: Unreachable(at=A_MONTH_AGO, exact=True)}
    await _later(hass, freezer, BACK_AFTER)
    assert not memory.unreachable


async def test_spook_added_to_a_home_that_runs_waits(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test Spook added to a running home waits: nothing says when it started."""
    home = _Home(hass)
    lamp = home.device("lamp")
    home.entity(lamp, "light", STATE_UNAVAILABLE)
    hass.set_state(CoreState.running)
    tracker = _start(hass, _Memory(hass, None))

    assert not tracker.settled
    assert async_unreachable_since(hass, lamp) == UNKNOWN

    settled_at = await _later(hass, freezer, SETTLE_AFTER_START)
    assert tracker.settled
    assert async_unreachable_since(hass, lamp) == Unreachable(
        at=settled_at, exact=False
    )


async def test_a_device_without_enabled_entities_is_never_unreachable(
    hass: HomeAssistant,
) -> None:
    """Test there is nothing to say a device without enabled entities is not there."""
    home = _Home(hass)
    empty = home.device("empty")
    lamp = home.device("lamp")
    home.entity(
        lamp, "light", STATE_UNAVAILABLE, disabled_by=er.RegistryEntryDisabler.USER
    )
    tracker = _settled(hass)

    assert async_unreachable_since(hass, empty) is None
    assert async_unreachable_since(hass, lamp) is None
    assert not tracker._memory.unreachable


async def test_a_device_disabled_while_unreachable_is_forgotten(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a disabled device has no moment, and starts over when enabled again.

    Enabled again, it was never seen reporting: at least since then.
    """
    home = _Home(hass)
    lamp = home.device("lamp")
    light = home.entity(lamp, "light")
    tracker = _settled(hass)
    _set(hass, light, STATE_UNAVAILABLE)
    await hass.async_block_till_done()
    assert lamp in tracker._memory.unreachable

    await _later(hass, freezer, timedelta(minutes=1))
    devices = dr.async_get(hass)
    devices.async_update_device(lamp, disabled_by=dr.DeviceEntryDisabler.USER)
    await hass.async_block_till_done()
    assert async_unreachable_since(hass, lamp) is None
    assert lamp not in tracker._memory.unreachable

    enabled = await _later(hass, freezer, timedelta(minutes=1))
    devices.async_update_device(lamp, disabled_by=None)
    await hass.async_block_till_done()
    assert er.async_get(hass).async_get(light).disabled_by is None
    assert async_unreachable_since(hass, lamp) == Unreachable(at=enabled, exact=False)


async def test_a_removed_device_is_forgotten(hass: HomeAssistant) -> None:
    """Test a removed device leaves nothing behind."""
    home = _Home(hass)
    lamp = home.device("lamp")
    home.entity(lamp, "light", STATE_UNAVAILABLE)
    tracker = _settled(hass)
    assert lamp in tracker._memory.unreachable

    dr.async_get(hass).async_remove_device(lamp)
    await hass.async_block_till_done()
    assert not tracker._memory.unreachable


async def test_what_left_while_spook_was_off_is_dropped_at_settling(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test the file does not grow with devices removed while Spook did not look."""
    home = _Home(hass)
    lamp = home.device("lamp")
    home.entity(lamp, "light", STATE_UNAVAILABLE)
    memory = _Memory(
        hass,
        None,
        {
            "devices": {
                lamp: {"at": A_MONTH_AGO.isoformat(), "exact": True},
                "removed-long-ago": {"at": A_MONTH_AGO.isoformat(), "exact": True},
            }
        },
    )
    _starting(hass, memory)
    await _started(hass)
    assert "removed-long-ago" in memory.unreachable

    await _later(hass, freezer, SETTLE_AFTER_START)
    assert set(memory.unreachable) == {lamp}


async def test_an_entity_that_leaves_makes_the_device_go_now(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test removing, disabling or moving the entity that reported.

    What is left was unavailable for days. The device went now.
    """
    home = _Home(hass)
    entities = er.async_get(hass)
    other = home.device("other")
    for how in ("remove", "disable", "move"):
        device_id = home.device(how)
        home.entity(device_id, "stale", STATE_UNAVAILABLE)
        reporting = home.entity(device_id, "reporting")
        tracker = _settled(hass)

        went = await _later(hass, freezer, timedelta(minutes=1))
        if how == "remove":
            entities.async_remove(reporting)
        elif how == "disable":
            entities.async_update_entity(
                reporting, disabled_by=er.RegistryEntryDisabler.USER
            )
        else:
            entities.async_update_entity(reporting, device_id=other)
        await hass.async_block_till_done()

        assert async_unreachable_since(hass, device_id) == Unreachable(
            at=went, exact=True
        ), how
        _STARTED.pop().async_stop()
        del tracker


async def test_an_entity_renamed_and_moved_at_once(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test the device an entity left under its old ID went now.

    One update, a new entity ID and another device. Its old device is known
    by the old ID only.
    """
    home = _Home(hass)
    lamp = home.device("lamp")
    home.entity(lamp, "stale", STATE_UNAVAILABLE)
    reporting = home.entity(lamp, "reporting")
    other = home.device("other")
    _settled(hass)

    went = await _later(hass, freezer, timedelta(minutes=1))
    er.async_get(hass).async_update_entity(
        reporting, new_entity_id="sensor.renamed", device_id=other
    )
    await hass.async_block_till_done()

    assert async_unreachable_since(hass, lamp) == Unreachable(at=went, exact=True)


async def test_a_new_device_without_a_state_is_not_exact(
    hass: HomeAssistant,
) -> None:
    """Test a device Spook never saw report has no exact moment."""
    home = _Home(hass)
    tracker = _settled(hass)
    lamp = home.device("lamp")
    home.entity(lamp, "light", state=None)
    await hass.async_block_till_done()

    unreachable = async_unreachable_since(hass, lamp)
    assert unreachable is not None
    assert not unreachable.exact
    assert lamp in tracker._memory.unreachable


async def test_writes_are_delayed_and_batched(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test many changes are one write, a moment later.

    A device that is back leaves the file at the first write after it
    reported for a while.
    """
    home = _Home(hass)
    devices = [home.device(f"lamp {number}") for number in range(5)]
    entities = [home.entity(device_id, "light") for device_id in devices]
    memory = await _async_load_memory(hass)
    _settled(hass, memory)

    for entity_id in entities:
        _set(hass, entity_id, STATE_UNAVAILABLE)
    _set(hass, entities[0], STATE_ON)
    await hass.async_block_till_done()
    assert STORAGE_KEY not in hass_storage

    await _later(hass, freezer, _PAST_THE_SAVE)
    assert set(hass_storage[STORAGE_KEY]["data"]["devices"]) == set(devices)

    # The next one back is a change, and a write. The first one is back
    # for a while by then, the next one only just.
    await _later(hass, freezer, BACK_AFTER)
    _set(hass, entities[1], STATE_ON)
    await _later(hass, freezer, _PAST_THE_SAVE)
    assert set(hass_storage[STORAGE_KEY]["data"]["devices"]) == set(devices[1:])


async def test_a_device_back_for_good_leaves_the_file_without_another_change(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a device back for good is written away, with nothing else happening.

    Left on disk, a restart that finds it gone again would hand it the old
    moment, while Spook saw it back in between.
    """
    home = _Home(hass)
    lamp = home.device("lamp")
    light = home.entity(lamp, "light", STATE_UNAVAILABLE)
    memory = await _async_load_memory(hass)
    _settled(hass, memory)
    await _later(hass, freezer, _PAST_THE_SAVE)
    assert set(hass_storage[STORAGE_KEY]["data"]["devices"]) == {lamp}

    _set(hass, light, STATE_ON)
    await hass.async_block_till_done()
    await _later(hass, freezer, BACK_AFTER)
    await _later(hass, freezer, _PAST_THE_SAVE)

    assert hass_storage[STORAGE_KEY]["data"]["devices"] == {}
    assert not memory.unreachable


async def test_a_device_not_quite_back_at_settling_is_forgotten_later(
    freezer: FrozenDateTimeFactory, hass: HomeAssistant
) -> None:
    """Test a device reporting since shortly before settling, and nothing after."""
    home = _Home(hass)
    lamp = home.device("lamp")
    light = home.entity(lamp, "light", STATE_UNAVAILABLE)
    memory = _Memory(
        hass, None, {"devices": {lamp: {"at": A_MONTH_AGO.isoformat(), "exact": True}}}
    )
    tracker = _starting(hass, memory)
    await _started(hass)

    await _later(hass, freezer, SETTLE_AFTER_START - timedelta(seconds=30))
    _set(hass, light, STATE_ON)
    await hass.async_block_till_done()
    await _later(hass, freezer, timedelta(seconds=30))
    assert tracker.settled
    assert lamp in memory.unreachable

    await _later(hass, freezer, timedelta(seconds=30))
    assert not memory.unreachable


async def test_devices_back_around_settling_are_forgotten_one_by_one(
    freezer: FrozenDateTimeFactory, hass: HomeAssistant
) -> None:
    """Test devices back at different moments, from before settling on.

    The lamp reports half a minute before settling: not back yet then. The
    plug reports after it. Each is forgotten once it is back, with nothing
    else happening.
    """
    home = _Home(hass)
    lamp = home.device("lamp")
    light = home.entity(lamp, "light", STATE_UNAVAILABLE)
    plug = home.device("plug")
    switch = home.entity(plug, "switch", STATE_UNAVAILABLE)
    memory = _Memory(
        hass,
        None,
        {
            "devices": {
                device_id: {"at": A_MONTH_AGO.isoformat(), "exact": True}
                for device_id in (lamp, plug)
            }
        },
    )
    _starting(hass, memory)
    await _started(hass)

    await _later(hass, freezer, SETTLE_AFTER_START - timedelta(seconds=30))
    _set(hass, light, STATE_ON)
    await hass.async_block_till_done()
    await _later(hass, freezer, timedelta(seconds=30))
    assert set(memory.unreachable) == {lamp, plug}

    await _later(hass, freezer, timedelta(seconds=10))
    _set(hass, switch, STATE_ON)
    await hass.async_block_till_done()

    await _later(hass, freezer, timedelta(seconds=20))
    assert set(memory.unreachable) == {plug}

    await _later(hass, freezer, BACK_AFTER)
    assert not memory.unreachable


async def test_devices_going_at_once_look_at_themselves_only(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test a device going or coming back does not look at every other device.

    A hub that dies takes hundreds of devices along, one state change each.
    """
    home = _Home(hass)
    entities = [
        home.entity(home.device(f"lamp {number}"), "light") for number in range(20)
    ]
    tracker = _settled(hass)
    looked: list[datetime] = []
    monkeypatch.setattr(tracker._memory, "async_drop_the_back", looked.append)

    for entity_id in entities:
        _set(hass, entity_id, STATE_UNAVAILABLE)
    for entity_id in entities:
        _set(hass, entity_id, STATE_ON)
    await hass.async_block_till_done()

    assert len(tracker._memory.unreachable) == len(entities)
    assert not looked


async def test_devices_back_at_once_wait_for_one_timer(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test devices coming back look for the next one back only when needed.

    A hub that comes back brings hundreds of devices along. Together they
    look once when the first comes back, and once when the timer fires. One
    by one, once more for each.
    """
    home = _Home(hass)
    entities = [
        home.entity(home.device(f"lamp {number}"), "light", STATE_UNAVAILABLE)
        for number in range(20)
    ]
    memory = _Memory(hass, None)
    tracker = _settled(hass, memory)
    assert len(memory.unreachable) == len(entities)

    looked: list[None] = []
    next_back = memory.async_next_back

    def _counted() -> datetime | None:
        looked.append(None)
        return next_back()

    monkeypatch.setattr(memory, "async_next_back", _counted)

    for entity_id in entities:
        _set(hass, entity_id, STATE_ON)
    await hass.async_block_till_done()
    await _later(hass, freezer, BACK_AFTER)
    assert not memory.unreachable
    assert looked == [None, None]

    for entity_id in entities:
        _set(hass, entity_id, STATE_UNAVAILABLE)
    await hass.async_block_till_done()
    assert len(memory.unreachable) == len(entities)
    looked.clear()

    for entity_id in entities:
        await _later(hass, freezer, timedelta(seconds=1))
        _set(hass, entity_id, STATE_ON)
        await hass.async_block_till_done()
    await _later(hass, freezer, BACK_AFTER)
    assert not memory.unreachable
    assert tracker._stop_dropping is None
    assert len(looked) <= len(entities) + 1


async def test_spook_removed_takes_the_file(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test removing Spook leaves no file behind, also with a write still due."""
    home = _Home(hass)
    lamp = home.device("lamp")
    light = home.entity(lamp, "light")
    memory = await _async_load_memory(hass)
    _settled(hass, memory)
    _set(hass, light, STATE_UNAVAILABLE)
    await hass.async_block_till_done()

    await async_remove_xray_unreachable(hass)
    await _later(hass, freezer, _PAST_THE_SAVE)
    assert STORAGE_KEY not in hass_storage


async def test_what_was_written_down_survives_a_bad_file() -> None:
    """Test a file edited by hand drops what makes no sense, and only that."""
    memory = _Memory(
        None,
        None,
        {
            "devices": {
                "good": {"at": A_MONTH_AGO.isoformat(), "exact": False},
                "no-zone": {"at": "2026-11-04T12:00:00", "exact": True},
                "no-date": {"at": "2026-02-30T12:00:00+00:00", "exact": True},
                "no-exact": {"at": A_MONTH_AGO.isoformat()},
                "not-a-mapping": "yesterday",
            }
        },
    )
    assert memory.unreachable == {"good": Unreachable(at=A_MONTH_AGO, exact=False)}
    assert not _Memory(None, None, ["not", "a", "mapping"]).unreachable
    assert not _Memory(None, None, {"devices": []}).unreachable


def test_as_dict() -> None:
    """Test the shape an answer of X-ray carries."""
    assert Unreachable(at=A_MONTH_AGO, exact=True).as_dict() == {
        "at": "2026-11-04T12:00:00+00:00",
        "exact": True,
    }
    assert UNKNOWN.as_dict() == {"at": None, "exact": False}


async def test_what_one_state_change_costs(hass: HomeAssistant) -> None:  # pylint: disable=too-many-locals
    """Test one state change in a large home costs next to nothing.

    The benchmark home of X-ray: 400 devices, 3,000 entities. Most changes
    are a value that becomes another value, which the filter stops. One to
    or from unavailable reads only that entity's device: timed for the last
    entity of a device going, and coming back. Each time the first time:
    written down anew, and a timer set anew. Most of coming back is that
    timer, and most of the timer is the stack asyncio keeps in debug mode,
    which tests run in.

    Timed in processor time: the frozen clock of these tests stops the
    others, and the work never waits.
    """
    large_home(hass)
    tracker = _settled(hass)
    entity_id, device_id = next(iter(tracker._owners.items()))
    old = hass.states.get(entity_id)
    assert old is not None
    value = Event(
        "state_changed",
        {"entity_id": entity_id, "old_state": old, "new_state": old},
    )

    # Every other entity of its device is gone already: this one decides.
    for other, owner in tracker._owners.items():
        if owner == device_id and other != entity_id:
            hass.states.async_set(other, STATE_UNAVAILABLE)
    hass.states.async_set(entity_id, STATE_UNAVAILABLE)
    went = hass.states.get(entity_id)
    assert device_id in tracker._memory.unreachable
    going = Event(
        "state_changed",
        {"entity_id": entity_id, "old_state": old, "new_state": went},
    )
    coming_back = Event(
        "state_changed",
        {"entity_id": entity_id, "old_state": went, "new_state": old},
    )

    rounds = 10_000
    memory = tracker._memory

    def _per_change(
        function: Any, event: Event, before: Callable[[], None] = lambda: None
    ) -> float:
        spent = 0
        for _ in range(rounds):
            before()
            started = time.process_time_ns()
            function(event)
            spent += time.process_time_ns() - started
        return spent / rounds / 1e9

    def _was_back() -> None:
        # Back for a while: it goes at an exact moment, written down anew.
        memory.unreachable.pop(device_id, None)
        memory.reporting_since[device_id] = dt_util.utcnow() - BACK_AFTER

    def _was_gone() -> None:
        # Written down, and no timer yet: coming back sets one.
        memory.unreachable[device_id] = Unreachable(at=A_MONTH_AGO, exact=True)
        memory.reporting_since.pop(device_id, None)
        if tracker._stop_dropping is not None:
            tracker._stop_dropping()
            tracker._stop_dropping = None

    def _filtered(event: Event) -> None:
        if _may_change_reach(event.data):
            tracker._async_state_changed(event)

    value_cost = _per_change(_filtered, value)
    going_cost = _per_change(_filtered, going, _was_back)
    assert memory.unreachable[device_id].exact
    hass.states.async_set(entity_id, old.state)
    back_cost = _per_change(_filtered, coming_back, _was_gone)
    assert tracker._stop_dropping is not None

    started = time.process_time()
    tracker._async_settled()
    settle_cost = time.process_time() - started

    report = (
        f"a value: {value_cost * 1e6:.2f} µs, a device going: "
        f"{going_cost * 1e6:.2f} µs, coming back: {back_cost * 1e6:.2f} µs, "
        f"settling: {settle_cost * 1000:.1f} ms"
    )
    print(report)  # noqa: T201

    assert value_cost < _VALUE_SECONDS, report
    assert going_cost < _CROSSING_SECONDS, report
    assert back_cost < _CROSSING_SECONDS, report
    assert settle_cost < _SETTLE_SECONDS, report
