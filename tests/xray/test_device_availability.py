"""Tests for which devices dropped off, and since when.

One test per way a device looks unavailable without being gone. Each sets up
the premise the way Home Assistant produces it, so the test fails when the
thing it guards against comes back.
"""

# What a look worked out is read straight from the tracker, and a look is
# asked for straight away rather than through its debouncer.
# ruff: noqa: SLF001
# pylint: disable=protected-access
from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any

from homeassistant.config_entries import ConfigEntryState
from homeassistant.const import (
    EVENT_HOMEASSISTANT_STARTED,
    STATE_ON,
    STATE_UNAVAILABLE,
    STATE_UNKNOWN,
)
from homeassistant.core import CoreState, callback
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
    label_registry as lr,
)
from homeassistant.util import dt as dt_util
import pytest
from pytest_homeassistant.common import MockConfigEntry, async_fire_time_changed

from custom_components.spook.const import DOMAIN
from custom_components.spook.xray.device_availability import (
    DATA_DEVICE_MEMORY,
    SETTLE_AFTER_START,
    STORAGE_KEY,
    DeviceAvailability,
    _async_load_memory,
    _Memory,
)
from custom_components.spook.ectoplasms.homeassistant.websocket.unavailable_devices_subscribe import (
    async_unavailable_devices,
)
from custom_components.spook.issues.exclusions import DATA_EXCLUSIONS, Exclusions
from custom_components.spook.base.settings import async_get_settings

if TYPE_CHECKING:
    from collections.abc import Iterator

    from freezegun.api import FrozenDateTimeFactory

    from homeassistant.core import Event, HomeAssistant

A_MONTH_AGO = dt_util.parse_datetime("2026-10-29T12:00:00+00:00")


class _Home:
    """A home with one integration, its devices, and their entities."""

    def __init__(self, hass: HomeAssistant, domain: str = "test") -> None:
        """Add a loaded config entry."""
        self.hass = hass
        self.domain = domain
        self.entry = MockConfigEntry(domain=domain, title=domain)
        self.entry.add_to_hass(hass)
        self.entry.mock_state(hass, ConfigEntryState.LOADED)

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
        device_id: str,
        key: str,
        state: str | None = STATE_ON,
        *,
        config_entry: MockConfigEntry | None = None,
        **kwargs: Any,
    ) -> str:
        """Add an entity to a device, in a state, and return its ID."""
        entry = er.async_get(self.hass).async_get_or_create(
            "sensor",
            self.domain,
            f"{device_id}-{key}",
            config_entry=config_entry or self.entry,
            device_id=device_id,
            **kwargs,
        )
        if state is not None:
            self.hass.states.async_set(entry.entity_id, state)
        return entry.entity_id


_STARTED: list[DeviceAvailability] = []


@pytest.fixture(autouse=True)
def stop_trackers() -> Iterator[None]:
    """Stop every tracker a test started, and the looks it still had planned."""
    yield
    while _STARTED:
        _STARTED.pop().async_stop()


def _tracker(hass: HomeAssistant, memory: _Memory | None = None) -> DeviceAvailability:
    """Return a tracker for a home that settled long ago, so it judges at once."""
    hass.set_state(CoreState.running)
    memory = memory or _Memory(None)
    memory.settles_at = dt_util.utcnow() - timedelta(hours=1)
    availability = DeviceAvailability(hass, memory)
    availability.async_start()
    _STARTED.append(availability)
    return availability


def _gone(availability: DeviceAvailability) -> set[str]:
    """Look, and return the IDs of the devices that are gone."""
    availability._async_look()
    return set(availability.gone)


def _everything(_: str) -> bool:
    return True


async def test_a_device_that_went_is_gone(hass: HomeAssistant) -> None:
    """Test the plain case: seen reporting, then every entity unavailable."""
    home = _Home(hass)
    lamp = home.device("lamp")
    light = home.entity(lamp, "light")
    power = home.entity(lamp, "power", "5")
    availability = _tracker(hass)

    assert _gone(availability) == set()

    hass.states.async_set(light, STATE_UNAVAILABLE)
    hass.states.async_set(power, STATE_UNAVAILABLE)

    assert _gone(availability) == {lamp}
    assert availability.gone[lamp].since == hass.states.get(power).last_changed


async def test_a_start_is_not_a_device_going(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test case 1: nothing is judged until the home settled after a start.

    Seen on a real start: every MQTT entity comes up unavailable and not
    restored, until its availability message arrives. The premise is that
    state, before Home Assistant started. Judged at once, the device was seen
    before the restart and would be gone.
    """
    home = _Home(hass)
    lamp = home.device("lamp")
    light = home.entity(lamp, "light", STATE_UNAVAILABLE)
    memory = _Memory(None, {"seen": [lamp], "gone": {}})

    hass.set_state(CoreState.starting)
    availability = DeviceAvailability(hass, memory)
    availability.async_start()
    _STARTED.append(availability)

    hass.bus.async_fire(EVENT_HOMEASSISTANT_STARTED)
    await hass.async_block_till_done()
    availability._async_look()

    assert not availability.settled
    assert not availability.gone

    # It says it is there a second later, still inside the settling.
    hass.states.async_set(light, STATE_ON)
    freezer.tick(SETTLE_AFTER_START)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()

    assert availability.settled
    assert _gone(availability) == set()
    availability.async_stop()


async def test_stopping_after_a_start_leaves_no_error(
    hass: HomeAssistant, caplog: pytest.LogCaptureFixture
) -> None:
    """Test Spook does not stop waiting for a start that was already there.

    Disabling Spook in the same run Home Assistant started in logged an error
    about an unknown job listener.
    """
    hass.set_state(CoreState.starting)
    availability = DeviceAvailability(hass, _Memory(None))
    availability.async_start()
    _STARTED.append(availability)
    hass.bus.async_fire(EVENT_HOMEASSISTANT_STARTED)
    await hass.async_block_till_done()

    availability.async_stop()

    assert "unknown job listener" not in caplog.text


async def test_a_device_that_reported_before_spook_listened_is_seen(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a device reporting when Spook starts is seen, and can go during the settling.

    Seen on a real start: the MQTT devices said they were there before
    Spook listened. Their value was already in the state machine, no state
    change came, and Spook never knew they had been on.
    """
    home = _Home(hass)
    lamp = home.device("lamp")
    light = home.entity(lamp, "light")
    memory = _Memory(None)
    assert lamp not in memory.seen

    hass.set_state(CoreState.starting)
    availability = DeviceAvailability(hass, memory)
    availability.async_start()
    _STARTED.append(availability)
    assert lamp in memory.seen

    hass.bus.async_fire(EVENT_HOMEASSISTANT_STARTED)
    await hass.async_block_till_done()
    hass.states.async_set(light, STATE_UNAVAILABLE)
    went = hass.states.get(light).last_changed

    freezer.tick(SETTLE_AFTER_START)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()

    assert set(availability.gone) == {lamp}
    assert availability.gone[lamp].since == went


async def test_a_device_that_reports_is_seen_while_another_entity_has_no_state(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a value is noted even when the device cannot be judged yet.

    One of its entities has no state yet, so whether it is gone cannot be
    told. That its other entity reports a value can.
    """
    home = _Home(hass)
    lamp = home.device("lamp")
    light = home.entity(lamp, "light")
    later = home.entity(lamp, "power", state=None)
    memory = _Memory(None)

    hass.set_state(CoreState.starting)
    availability = DeviceAvailability(hass, memory)
    availability.async_start()
    _STARTED.append(availability)

    assert lamp in memory.seen

    hass.bus.async_fire(EVENT_HOMEASSISTANT_STARTED)
    await hass.async_block_till_done()
    hass.states.async_set(light, STATE_UNAVAILABLE)
    hass.states.async_set(later, STATE_UNAVAILABLE)

    freezer.tick(SETTLE_AFTER_START)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()

    assert set(availability.gone) == {lamp}


async def test_a_reload_soon_after_a_start_still_waits_for_the_home(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test the wait goes from the start of Home Assistant, not from a reload.

    Reloaded two minutes after the start: three minutes to go. Added to a
    home that runs, nothing says when it started: the whole wait.
    """
    home = _Home(hass)
    lamp = home.device("lamp")
    light = home.entity(lamp, "light", STATE_UNAVAILABLE)
    memory = _Memory(None, {"seen": [lamp], "gone": {}})

    hass.set_state(CoreState.starting)
    first = DeviceAvailability(hass, memory)
    first.async_start()
    _STARTED.append(first)
    hass.bus.async_fire(EVENT_HOMEASSISTANT_STARTED)
    await hass.async_block_till_done()
    hass.set_state(CoreState.running)

    freezer.tick(timedelta(minutes=2))
    first.async_stop()
    reloaded = DeviceAvailability(hass, memory)
    reloaded.async_start()
    _STARTED.append(reloaded)
    assert not reloaded.settled

    freezer.tick(timedelta(minutes=3))
    async_fire_time_changed(hass)
    await hass.async_block_till_done()
    assert set(reloaded.gone) == {lamp}

    reloaded.async_stop()
    again = DeviceAvailability(hass, memory)
    again.async_start()
    _STARTED.append(again)
    assert again.settled

    added = DeviceAvailability(hass, _Memory(None, {"seen": [lamp], "gone": {}}))
    added.async_start()
    _STARTED.append(added)
    freezer.tick(SETTLE_AFTER_START - timedelta(seconds=1))
    async_fire_time_changed(hass)
    await hass.async_block_till_done()
    assert not added.settled
    assert hass.states.get(light).state == STATE_UNAVAILABLE

    freezer.tick(timedelta(seconds=1))
    async_fire_time_changed(hass)
    await hass.async_block_till_done()
    assert set(added.gone) == {lamp}


async def test_since_is_kept_over_a_restart(hass: HomeAssistant) -> None:
    """Test case 9: a device gone for a month is not gone for a minute after a restart.

    The premise: the state of an unavailable entity starts over at every
    restart, so it says the restart, not the month.
    """
    home = _Home(hass)
    lamp = home.device("lamp")
    light = home.entity(lamp, "light", STATE_UNAVAILABLE)
    memory = _Memory(None, {"seen": [lamp], "gone": {lamp: A_MONTH_AGO.isoformat()}})

    availability = _tracker(hass, memory)

    assert _gone(availability) == {lamp}
    assert availability.gone[lamp].since == A_MONTH_AGO
    assert availability.gone[lamp].since < hass.states.get(light).last_changed


async def test_since_goes_through_the_disk(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test what is written down is what a restart reads back.

    Through Home Assistant's storage, not a memory handed over: a restart
    is a new run, with nothing in memory but what is on disk.
    """
    home = _Home(hass)
    lamp = home.device("lamp")
    light = home.entity(lamp, "light")
    memory = await _async_load_memory(hass)
    availability = _tracker(hass, memory)
    availability._async_look()
    hass.states.async_set(light, STATE_UNAVAILABLE)
    went = hass.states.get(light).last_changed
    availability._async_look()

    freezer.tick(timedelta(seconds=11))
    async_fire_time_changed(hass)
    await hass.async_block_till_done()
    assert hass_storage[STORAGE_KEY]["data"] == {
        "seen": [lamp],
        "gone": {lamp: went.isoformat()},
    }

    # The next run: nothing in memory, the disk as it was.
    availability.async_stop()
    del hass.data[DATA_DEVICE_MEMORY]
    restarted = await _async_load_memory(hass)
    assert restarted is not memory
    assert restarted.seen == {lamp}
    assert restarted.gone == {lamp: went}


async def test_what_was_written_down_survives_a_bad_file() -> None:
    """Test a file edited by hand drops what makes no sense, and only that."""
    memory = _Memory(
        None,
        {
            "seen": ["one", 2, "three"],
            "gone": {
                "one": A_MONTH_AGO.isoformat(),
                "three": "2026-02-30T00:00:00+00:00",
                "unseen": A_MONTH_AGO.isoformat(),
                "naive": "2026-10-29T12:00:00",
            },
        },
    )

    assert memory.seen == {"one", "three"}
    assert memory.gone == {"one": A_MONTH_AGO}
    assert _Memory(None, ["nonsense"]).seen == set()


async def test_a_reload_is_not_a_device_going(hass: HomeAssistant) -> None:
    """Test case 2: an entity restored, or an entry not loaded, is passing through.

    The premise: a reload writes `unavailable` with `restored`, and an entry
    that retries never adds its entities, so they stay restored. The device
    was gone before: what was noted is kept, and no row shows.
    """
    home = _Home(hass)
    lamp = home.device("lamp")
    light = home.entity(lamp, "light", STATE_UNAVAILABLE)
    memory = _Memory(None, {"seen": [lamp], "gone": {lamp: A_MONTH_AGO.isoformat()}})
    availability = _tracker(hass, memory)

    hass.states.async_set(light, STATE_UNAVAILABLE, {"restored": True})
    assert _gone(availability) == set()
    assert memory.gone == {lamp: A_MONTH_AGO}

    hass.states.async_set(light, STATE_UNAVAILABLE)
    home.entry.mock_state(hass, ConfigEntryState.SETUP_RETRY)
    assert _gone(availability) == set()
    assert memory.gone == {lamp: A_MONTH_AGO}

    home.entry.mock_state(hass, ConfigEntryState.LOADED)
    assert _gone(availability) == {lamp}
    assert availability.gone[lamp].since == A_MONTH_AGO


async def test_a_whole_integration_gone_is_one_row(hass: HomeAssistant) -> None:
    """Test case 2: every device of one integration gone is one row, not many.

    Seen live: the MQTT broker going down makes every MQTT entity unavailable,
    not restored, with the entry still loaded.
    """
    home = _Home(hass, "mqtt")
    devices = [home.device(name) for name in ("lamp", "plug", "sensor")]
    entities = [home.entity(device_id, "main") for device_id in devices]
    availability = _tracker(hass)
    availability._async_look()

    for entity_id in entities:
        hass.states.async_set(entity_id, STATE_UNAVAILABLE)
    assert _gone(availability) == set(devices)

    folded = async_unavailable_devices(hass, availability, _everything)
    assert folded["devices"] == []
    assert len(folded["integrations"]) == 1
    assert folded["integrations"][0]["config_entry_id"] == home.entry.entry_id
    assert {
        member["device_id"] for member in folded["integrations"][0]["devices"]
    } == set(devices)

    # One of them back: two devices gone, not the integration.
    hass.states.async_set(entities[0], STATE_ON)
    availability._async_look()
    folded = async_unavailable_devices(hass, availability, _everything)
    assert folded["integrations"] == []
    assert {row["device_id"] for row in folded["devices"]} == set(devices[1:])


async def test_disabled_is_not_gone(hass: HomeAssistant) -> None:
    """Test case 3: a disabled entity does not count, a disabled device is forgotten.

    The premise: a disabled entity has no state at all. Counted, it would
    keep its device from ever being judged.
    """
    home = _Home(hass)
    lamp = home.device("lamp")
    home.entity(lamp, "light", STATE_UNAVAILABLE)
    disabled = home.entity(
        lamp, "spare", None, disabled_by=er.RegistryEntryDisabler.INTEGRATION
    )
    assert hass.states.get(disabled) is None
    memory = _Memory(None, {"seen": [lamp], "gone": {}})
    availability = _tracker(hass, memory)

    assert _gone(availability) == {lamp}

    dr.async_get(hass).async_update_device(
        lamp, disabled_by=dr.DeviceEntryDisabler.USER
    )
    assert _gone(availability) == set()
    assert lamp not in memory.seen
    assert lamp not in memory.gone


async def test_disabled_and_enabled_before_a_look_starts_over(
    hass: HomeAssistant,
) -> None:
    """Test a device disabled and enabled again before the look is forgotten.

    The look comes later: by then the device is enabled again, and would
    keep the moment it went a month ago. Both in one go: by the time Spook
    hears of either, the device is enabled again.
    """
    home = _Home(hass)
    lamp = home.device("lamp")
    home.entity(lamp, "light", STATE_UNAVAILABLE)
    memory = _Memory(None, {"seen": [lamp], "gone": {lamp: A_MONTH_AGO.isoformat()}})
    _tracker(hass, memory)
    assert lamp in memory.gone

    registry = dr.async_get(hass)

    @callback
    def _async_off_and_on(_: Event) -> None:
        registry.async_update_device(lamp, disabled_by=dr.DeviceEntryDisabler.USER)
        registry.async_update_device(lamp, disabled_by=None)

    hass.bus.async_listen_once("off_and_on", _async_off_and_on)
    hass.bus.async_fire("off_and_on")
    await hass.async_block_till_done()

    assert lamp not in memory.seen
    assert lamp not in memory.gone


async def test_an_entity_disabled_is_no_outage_back_in_time(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a device gone because its last reporting entity is disabled went now.

    Its other entity was unavailable for days. The device was there until
    the one that reported went.
    """
    home = _Home(hass)
    sensor = home.device("multisensor")
    temperature = home.entity(sensor, "temperature", "21")
    illuminance = home.entity(sensor, "illuminance", STATE_UNAVAILABLE)
    availability = _tracker(hass)
    availability._async_look()
    assert hass.states.get(illuminance).state == STATE_UNAVAILABLE

    freezer.tick(timedelta(days=2))
    disabled_at = dt_util.utcnow()
    er.async_get(hass).async_update_entity(
        temperature, disabled_by=er.RegistryEntryDisabler.USER
    )
    hass.states.async_remove(temperature)
    await hass.async_block_till_done()

    assert _gone(availability) == {sensor}
    assert availability.gone[sensor].since == disabled_at


async def test_an_entity_disabled_while_the_home_settles_is_no_outage_back_in_time(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test the moment is noted while the home settles too, not only after."""
    home = _Home(hass)
    sensor = home.device("multisensor")
    temperature = home.entity(sensor, "temperature", "21")
    home.entity(sensor, "illuminance", STATE_UNAVAILABLE)
    memory = _Memory(None, {"seen": [sensor], "gone": {}})

    hass.set_state(CoreState.starting)
    availability = DeviceAvailability(hass, memory)
    availability.async_start()
    _STARTED.append(availability)
    hass.bus.async_fire(EVENT_HOMEASSISTANT_STARTED)
    await hass.async_block_till_done()

    freezer.tick(timedelta(minutes=2))
    disabled_at = dt_util.utcnow()
    er.async_get(hass).async_update_entity(
        temperature, disabled_by=er.RegistryEntryDisabler.USER
    )
    hass.states.async_remove(temperature)
    await hass.async_block_till_done()

    freezer.tick(SETTLE_AFTER_START)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()

    assert set(availability.gone) == {sensor}
    assert availability.gone[sensor].since == disabled_at


async def test_back_and_its_entity_disabled_before_a_look_is_no_outage_back_in_time(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a device back, then left with only its long unavailable entity, went now.

    Both before the next look: the last look still has it gone.
    """
    home = _Home(hass)
    sensor = home.device("multisensor")
    temperature = home.entity(sensor, "temperature", STATE_UNAVAILABLE)
    home.entity(sensor, "illuminance", STATE_UNAVAILABLE)
    memory = _Memory(
        None, {"seen": [sensor], "gone": {sensor: A_MONTH_AGO.isoformat()}}
    )
    availability = _tracker(hass, memory)
    availability._async_look()
    assert sensor in availability.gone

    freezer.tick(timedelta(days=2))
    hass.states.async_set(temperature, "21")
    disabled_at = dt_util.utcnow()
    er.async_get(hass).async_update_entity(
        temperature, disabled_by=er.RegistryEntryDisabler.USER
    )
    hass.states.async_remove(temperature)
    await hass.async_block_till_done()

    assert _gone(availability) == {sensor}
    assert availability.gone[sensor].since == disabled_at


async def test_a_device_seen_just_now_and_its_entity_disabled_went_now(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a device Spook first saw since the last look, then left, went now.

    The last look did not judge it: never seen, and nothing reported.
    """
    home = _Home(hass)
    sensor = home.device("multisensor")
    temperature = home.entity(sensor, "temperature", STATE_UNAVAILABLE)
    home.entity(sensor, "illuminance", STATE_UNAVAILABLE)
    availability = _tracker(hass)
    availability._async_look()

    freezer.tick(timedelta(days=2))
    hass.states.async_set(temperature, "21")
    disabled_at = dt_util.utcnow()
    er.async_get(hass).async_update_entity(
        temperature, disabled_by=er.RegistryEntryDisabler.USER
    )
    hass.states.async_remove(temperature)
    await hass.async_block_till_done()

    assert _gone(availability) == {sensor}
    assert availability.gone[sensor].since == disabled_at


async def test_an_entity_moved_to_another_device_went_now(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a device whose last reporting entity moved to another device went now."""
    home = _Home(hass)
    sensor = home.device("multisensor")
    temperature = home.entity(sensor, "temperature", "21")
    home.entity(sensor, "illuminance", STATE_UNAVAILABLE)
    other = home.device("other")
    home.entity(other, "main")
    availability = _tracker(hass)
    availability._async_look()

    freezer.tick(timedelta(days=2))
    moved_at = dt_util.utcnow()
    er.async_get(hass).async_update_entity(temperature, device_id=other)
    await hass.async_block_till_done()

    assert _gone(availability) == {sensor}
    assert availability.gone[sensor].since == moved_at


async def test_an_entity_new_since_the_last_look_that_leaves_went_now(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test an entity registered, reporting and removed between looks is noted."""
    home = _Home(hass)
    sensor = home.device("multisensor")
    home.entity(sensor, "illuminance", STATE_UNAVAILABLE)
    memory = _Memory(None, {"seen": [sensor], "gone": {}})
    availability = _tracker(hass, memory)
    availability._async_look()

    freezer.tick(timedelta(days=2))
    temperature = home.entity(sensor, "temperature", "21")
    removed_at = dt_util.utcnow()
    er.async_get(hass).async_remove(temperature)
    hass.states.async_remove(temperature)
    await hass.async_block_till_done()

    assert _gone(availability) == {sensor}
    assert availability.gone[sensor].since == removed_at


async def test_a_rename_after_a_device_went_does_not_move_its_since(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a rename before the next look leaves the moment the device went."""
    home = _Home(hass)
    lamp = home.device("lamp")
    light = home.entity(lamp, "light")
    power = home.entity(lamp, "power", STATE_UNAVAILABLE)
    availability = _tracker(hass)
    availability._async_look()

    hass.states.async_set(light, STATE_UNAVAILABLE)
    went = hass.states.get(light).last_changed
    freezer.tick(timedelta(seconds=2))
    er.async_get(hass).async_update_entity(power, name="Power use")
    await hass.async_block_till_done()

    assert _gone(availability) == {lamp}
    assert availability.gone[lamp].since == went


async def test_one_entity_unavailable_is_not_a_device_gone(hass: HomeAssistant) -> None:
    """Test case 4: a device with one unavailable entity and the rest fine reports."""
    home = _Home(hass)
    sensor = home.device("multisensor")
    home.entity(sensor, "temperature", "21")
    home.entity(sensor, "illuminance", STATE_UNAVAILABLE)
    availability = _tracker(hass)

    assert _gone(availability) == set()


async def test_a_sleeper_that_comes_back_starts_over(hass: HomeAssistant) -> None:
    """Test case 5: a device back from a sleep is not gone, and its time starts over."""
    home = _Home(hass)
    sleeper = home.device("attic")
    battery = home.entity(sleeper, "battery", "80")
    availability = _tracker(hass)
    availability._async_look()

    hass.states.async_set(battery, STATE_UNAVAILABLE)
    assert _gone(availability) == {sleeper}

    hass.states.async_set(battery, "79")
    assert _gone(availability) == set()
    assert sleeper not in availability._memory.gone


async def test_a_device_behind_a_hub_is_on_the_hubs_row(hass: HomeAssistant) -> None:
    """Test case 6: one hub gone with what is behind it is one row."""
    home = _Home(hass)
    hub = home.device("bridge")
    behind = [home.device(name, via_device_id=hub) for name in ("sensor 1", "sensor 2")]
    entities = [home.entity(device_id, "main") for device_id in (hub, *behind)]
    other = home.device("lamp")
    home.entity(other, "main")
    availability = _tracker(hass)
    availability._async_look()

    for entity_id in entities:
        hass.states.async_set(entity_id, STATE_UNAVAILABLE)
    assert _gone(availability) == {hub, *behind}

    folded = async_unavailable_devices(hass, availability, _everything)
    assert folded["integrations"] == []
    assert [
        (row["device_id"], {member["device_id"] for member in row["behind"]})
        for row in folded["devices"]
    ] == [(hub, set(behind))]


async def _label(hass: HomeAssistant) -> str:
    """Make Spook's label, and follow it, and return its ID."""
    label = lr.async_get(hass).async_create("Excluded from Spook")
    async_get_settings(hass).async_set_exclusion_label_id(label.label_id)
    exclusions = hass.data[DATA_EXCLUSIONS] = Exclusions(hass)
    exclusions.async_update()
    return label.label_id


async def test_the_label_keeps_a_device_out(hass: HomeAssistant) -> None:
    """Test case 7: off on purpose is the label, on the device, its hub or its area.

    A label on only some of its entities changes nothing: the rest still
    tells whether the device is there.
    """
    home = _Home(hass)
    hub = home.device("bridge")
    behind = home.device("sensor", via_device_id=hub)
    tree = home.device("tree")
    lamp = home.device("lamp")
    entities = [home.entity(device_id, "main") for device_id in (hub, behind, tree)]
    lamp_light = home.entity(lamp, "light")
    lamp_power = home.entity(lamp, "power")
    availability = _tracker(hass)
    availability._async_look()
    for entity_id in (*entities, lamp_light, lamp_power):
        hass.states.async_set(entity_id, STATE_UNAVAILABLE)
    availability._async_look()

    label_id = await _label(hass)
    dr.async_get(hass).async_update_device(hub, labels={label_id})
    er.async_get(hass).async_update_entity(lamp_power, labels={label_id})
    area = ar.async_get(hass).async_create("Living room", labels={label_id})
    dr.async_get(hass).async_update_device(tree, area_id=area.id)
    hass.data[DATA_EXCLUSIONS].async_update()

    folded = async_unavailable_devices(hass, availability, _everything)
    assert [row["device_id"] for row in folded["devices"]] == [lamp]
    assert folded["label"] == {"label_id": label_id, "name": "Excluded from Spook"}


async def test_unknown_is_not_unavailable(hass: HomeAssistant) -> None:
    """Test case 8: unknown is there with nothing to tell, not gone, and not seen.

    A sensor that never had a value was never on, so it never dropped off.
    """
    home = _Home(hass)
    quiet = home.device("basement")
    temperature = home.entity(quiet, "temperature", STATE_UNKNOWN)
    availability = _tracker(hass)

    assert _gone(availability) == set()
    hass.states.async_set(temperature, STATE_UNAVAILABLE)
    assert _gone(availability) == set()

    # Seen, then unknown: back, so its time starts over.
    hass.states.async_set(temperature, "12")
    availability._async_look()
    hass.states.async_set(temperature, STATE_UNAVAILABLE)
    assert _gone(availability) == {quiet}
    hass.states.async_set(temperature, STATE_UNKNOWN)
    assert _gone(availability) == set()


async def test_never_seen_is_never_gone(hass: HomeAssistant) -> None:
    """Test a device whose entities were never available did not drop off.

    Seen live: Spook's cloud switches are unavailable, not restored, on a
    loaded entry, in a home without Home Assistant Cloud.
    """
    home = _Home(hass, "cloudy")
    device = home.device("link")
    home.entity(device, "switch", STATE_UNAVAILABLE)
    availability = _tracker(hass)

    assert _gone(availability) == set()


async def test_spooks_own_devices_are_left_alone(hass: HomeAssistant) -> None:
    """Test Spook's own devices are never on the list, whatever they say."""
    home = _Home(hass, DOMAIN)
    link = home.device("link")
    switch = home.entity(link, "cloud")
    availability = _tracker(hass, _Memory(None, {"seen": [link], "gone": {}}))

    hass.states.async_set(switch, STATE_UNAVAILABLE)
    assert _gone(availability) == set()


async def test_a_helper_on_a_device_does_not_keep_it_alive(hass: HomeAssistant) -> None:
    """Test only the device's own entities count, not a helper put on it."""
    home = _Home(hass)
    helpers = MockConfigEntry(domain="template")
    helpers.add_to_hass(hass)
    lamp = home.device("lamp")
    light = home.entity(lamp, "light")
    home.entity(lamp, "template", "42", config_entry=helpers)
    availability = _tracker(hass)
    availability._async_look()

    hass.states.async_set(light, STATE_UNAVAILABLE)
    assert _gone(availability) == {lamp}


async def test_a_user_sees_what_they_may_read(hass: HomeAssistant) -> None:
    """Test a device is only sent to a user who may read one of its entities."""
    home = _Home(hass)
    lamp = home.device("lamp")
    light = home.entity(lamp, "light")
    availability = _tracker(hass)
    availability._async_look()
    hass.states.async_set(light, STATE_UNAVAILABLE)
    availability._async_look()

    assert (
        async_unavailable_devices(hass, availability, lambda _: False)["devices"] == []
    )
    assert [
        row["device_id"]
        for row in async_unavailable_devices(hass, availability, _everything)["devices"]
    ] == [lamp]


async def test_a_device_a_user_may_not_see_still_counts_for_its_integration(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test an integration is not gone as a whole for a user who sees only part.

    The one they may not see still reports. Gone as a whole, it is one row
    for them too, with the devices they may see.
    """
    home = _Home(hass)
    devices = [home.device(name) for name in ("lamp", "plug")]
    entities = [home.entity(device_id, "main") for device_id in devices]
    hidden = home.entity(home.device("safe"), "main")
    availability = _tracker(hass)
    availability._async_look()
    for entity_id in entities:
        hass.states.async_set(entity_id, STATE_UNAVAILABLE)
    availability._async_look()

    def may_read(entity_id: str) -> bool:
        return entity_id != hidden

    folded = async_unavailable_devices(hass, availability, may_read)
    assert folded["integrations"] == []
    assert {row["device_id"] for row in folded["devices"]} == set(devices)

    freezer.tick(timedelta(hours=1))
    hass.states.async_set(hidden, STATE_UNAVAILABLE)
    went = hass.states.get(hidden).last_changed
    availability._async_look()
    folded = async_unavailable_devices(hass, availability, may_read)
    assert folded["devices"] == []
    assert [
        {member["device_id"] for member in row["devices"]}
        for row in folded["integrations"]
    ] == [set(devices)]
    # Gone as a whole once the last went, the one they may not see.
    assert folded["integrations"][0]["since"] == went.isoformat()


@pytest.mark.parametrize("seconds", [0, 4])
async def test_a_blip_is_not_noted(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, seconds: int
) -> None:
    """Test a device unavailable for a moment, like after a reload, is not written down.

    Looked at through the debouncer, the way state changes ask for it.
    """
    home = _Home(hass)
    lamp = home.device("lamp")
    light = home.entity(lamp, "light")
    availability = _tracker(hass)
    await hass.async_block_till_done()

    hass.states.async_set(light, STATE_UNAVAILABLE)
    freezer.tick(timedelta(seconds=seconds))
    hass.states.async_set(light, STATE_ON)
    freezer.tick(timedelta(seconds=10))
    async_fire_time_changed(hass)
    await hass.async_block_till_done()

    assert not availability.gone
    assert lamp not in availability._memory.gone
    availability.async_stop()


async def test_back_and_gone_again_before_a_look_starts_over(
    hass: HomeAssistant,
) -> None:
    """Test a device back for a moment does not keep the moment it went before.

    Back and gone again inside the wait before a look, the look sees it gone
    both times. Only the state change in between says it was back.
    """
    home = _Home(hass)
    lamp = home.device("lamp")
    light = home.entity(lamp, "light", STATE_UNAVAILABLE)
    memory = _Memory(None, {"seen": [lamp], "gone": {lamp: A_MONTH_AGO.isoformat()}})
    availability = _tracker(hass, memory)
    assert _gone(availability) == {lamp}

    hass.states.async_set(light, STATE_ON)
    hass.states.async_set(light, STATE_UNAVAILABLE)
    await hass.async_block_till_done()

    assert _gone(availability) == {lamp}
    assert availability.gone[lamp].since == hass.states.get(light).last_changed


async def test_a_restored_state_is_not_a_device_back(hass: HomeAssistant) -> None:
    """Test a reload is not a recovery: the month stays a month."""
    home = _Home(hass)
    lamp = home.device("lamp")
    light = home.entity(lamp, "light", STATE_UNAVAILABLE)
    memory = _Memory(None, {"seen": [lamp], "gone": {lamp: A_MONTH_AGO.isoformat()}})
    _tracker(hass, memory)

    hass.states.async_set(light, STATE_UNAVAILABLE, {"restored": True})
    await hass.async_block_till_done()

    assert memory.gone == {lamp: A_MONTH_AGO}


async def test_a_device_that_talks_keeps_its_integration_off_one_row(
    hass: HomeAssistant,
) -> None:
    """Test an integration is not gone as a whole while one device still talks.

    Also one Spook never saw a value of: unknown is there, with nothing to
    tell yet. And one with an entity that has no state yet.
    """
    home = _Home(hass)
    devices = [home.device(name) for name in ("lamp", "plug")]
    entities = [home.entity(device_id, "main") for device_id in devices]
    quiet = home.device("basement")
    home.entity(quiet, "temperature", STATE_UNKNOWN)
    halfway = home.device("garage")
    home.entity(halfway, "door")
    home.entity(halfway, "battery", state=None)
    availability = _tracker(hass)
    availability._async_look()

    for entity_id in entities:
        hass.states.async_set(entity_id, STATE_UNAVAILABLE)
    availability._async_look()

    folded = async_unavailable_devices(hass, availability, _everything)
    assert folded["integrations"] == []
    assert {row["device_id"] for row in folded["devices"]} == set(devices)
    assert {
        judged.device_id for judged in availability.judged[home.entry.entry_id]
    } == {
        *devices,
        quiet,
        halfway,
    }


async def test_a_device_not_known_to_be_gone_keeps_its_integration_off_one_row(
    hass: HomeAssistant,
) -> None:
    """Test a seen device with an entity that has no state yet is no device gone.

    Nor is its integration gone as a whole: whether this one is, is not
    known yet.
    """
    home = _Home(hass)
    devices = [home.device(name) for name in ("lamp", "plug")]
    entities = [home.entity(device_id, "main") for device_id in devices]
    garage = home.device("garage")
    door = home.entity(garage, "door")
    availability = _tracker(hass)
    availability._async_look()
    home.entity(garage, "battery", state=None)

    for entity_id in (*entities, door):
        hass.states.async_set(entity_id, STATE_UNAVAILABLE)
    availability._async_look()

    assert garage not in availability.gone
    folded = async_unavailable_devices(hass, availability, _everything)
    assert folded["integrations"] == []
    assert {row["device_id"] for row in folded["devices"]} == set(devices)


async def test_the_label_on_the_area_of_the_device_counts(hass: HomeAssistant) -> None:
    """Test the label on the device's area keeps it out, whatever its entities say.

    The premise: an entity with an area of its own is in that area, so the
    label on the device's area does not reach it.
    """
    home = _Home(hass)
    lamp = home.device("lamp")
    light = home.entity(lamp, "light")
    availability = _tracker(hass)
    availability._async_look()
    hass.states.async_set(light, STATE_UNAVAILABLE)
    availability._async_look()

    label_id = await _label(hass)
    office = ar.async_get(hass).async_create("Office", labels={label_id})
    attic = ar.async_get(hass).async_create("Attic")
    dr.async_get(hass).async_update_device(lamp, area_id=office.id)
    er.async_get(hass).async_update_entity(light, name="Light", area_id=attic.id)
    hass.data[DATA_EXCLUSIONS].async_update()
    assert not hass.data[DATA_EXCLUSIONS].is_excluded("entity", light)

    assert async_unavailable_devices(hass, availability, _everything)["devices"] == []


async def test_a_hub_off_on_purpose_takes_what_is_behind_it(
    hass: HomeAssistant,
) -> None:
    """Test the label on a hub keeps a gone device behind it out, hub gone or not.

    The premise: the label on a device reaches its parts, not what is
    connected through it, so the entity of the device behind it is not
    excluded by itself.
    """
    home = _Home(hass)
    hub = home.device("bridge")
    behind = home.device("sensor", via_device_id=hub)
    home.entity(hub, "main")
    sensor = home.entity(behind, "main")
    availability = _tracker(hass)
    availability._async_look()
    hass.states.async_set(sensor, STATE_UNAVAILABLE)
    availability._async_look()

    label_id = await _label(hass)
    dr.async_get(hass).async_update_device(hub, labels={label_id})
    hass.data[DATA_EXCLUSIONS].async_update()
    assert not hass.data[DATA_EXCLUSIONS].is_excluded("entity", sensor)

    assert async_unavailable_devices(hass, availability, _everything)["devices"] == []


async def test_spooks_own_list_keeps_out_what_is_behind_a_hub(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a hub on Spook's own list keeps out what is behind it, without a label.

    And the list changing makes Spook look again, so a card that is open
    hears of it.
    """
    home = _Home(hass)
    hub = home.device("bridge")
    behind = home.device("sensor", via_device_id=hub)
    home.entity(hub, "main")
    sensor = home.entity(behind, "main")
    availability = _tracker(hass)
    availability._async_look()
    hass.states.async_set(sensor, STATE_UNAVAILABLE)
    availability._async_look()
    exclusions = hass.data[DATA_EXCLUSIONS] = Exclusions(hass)
    freezer.tick(timedelta(seconds=10))
    async_fire_time_changed(hass)
    await hass.async_block_till_done()
    told: list[object] = []
    availability.async_listen(lambda: told.append(True), lambda: None)

    async_get_settings(hass).async_add_exclusion("device", hub)
    exclusions.async_update()
    freezer.tick(timedelta(seconds=10))
    async_fire_time_changed(hass)
    await hass.async_block_till_done()

    assert told
    folded = async_unavailable_devices(hass, availability, _everything)
    assert folded["devices"] == []
    assert folded["label"] is None


async def test_a_device_behind_a_hub_says_its_own_integration(
    hass: HomeAssistant,
) -> None:
    """Test a device of another integration behind a hub keeps its own domain.

    A card that shows it on a row of its own, gone longer than its hub,
    names its integration, not the hub's.
    """
    hub_home = _Home(hass, "hubs")
    hub = hub_home.device("bridge")
    hub_entity = hub_home.entity(hub, "main")
    other = _Home(hass, "others")
    behind = other.device("sensor", via_device_id=hub)
    sensor = other.entity(behind, "main")
    other.entity(other.device("plug"), "main")
    availability = _tracker(hass)
    availability._async_look()

    for entity_id in (hub_entity, sensor):
        hass.states.async_set(entity_id, STATE_UNAVAILABLE)
    availability._async_look()

    folded = async_unavailable_devices(hass, availability, _everything)
    assert [member["domain"] for member in folded["devices"][0]["behind"]] == ["others"]


async def test_hubs_behind_each_other_are_one_row(hass: HomeAssistant) -> None:
    """Test a loop of hubs, each behind the other, puts each device on one row."""
    home = _Home(hass)
    first = home.device("first")
    second = home.device("second", via_device_id=first)
    dr.async_get(hass).async_update_device(first, via_device_id=second)
    sensor = home.device("sensor", via_device_id=second)
    entities = [home.entity(device_id, "main") for device_id in (first, second, sensor)]
    home.entity(home.device("plug"), "main")
    availability = _tracker(hass)
    availability._async_look()

    for entity_id in entities:
        hass.states.async_set(entity_id, STATE_UNAVAILABLE)
    availability._async_look()

    folded = async_unavailable_devices(hass, availability, _everything)
    root = min(first, second)
    assert [
        (row["device_id"], {member["device_id"] for member in row["behind"]})
        for row in folded["devices"]
    ] == [(root, {first, second, sensor} - {root})]


async def test_a_device_is_on_one_row_only(hass: HomeAssistant) -> None:
    """Test a device of another integration behind a hub that went is counted once.

    Its integration gone as a whole takes it: it is not behind the hub too.
    """
    hub_home = _Home(hass, "hubs")
    hub = hub_home.device("bridge")
    hub_entity = hub_home.entity(hub, "main")
    other = _Home(hass, "others")
    behind = [
        other.device(name, via_device_id=hub) for name in ("sensor 1", "sensor 2")
    ]
    entities = [other.entity(device_id, "main") for device_id in behind]
    availability = _tracker(hass)
    availability._async_look()

    for entity_id in (hub_entity, *entities):
        hass.states.async_set(entity_id, STATE_UNAVAILABLE)
    availability._async_look()

    folded = async_unavailable_devices(hass, availability, _everything)
    assert [(row["device_id"], row["behind"]) for row in folded["devices"]] == [
        (hub, [])
    ]
    assert [
        {member["device_id"] for member in row["devices"]}
        for row in folded["integrations"]
    ] == [set(behind)]
