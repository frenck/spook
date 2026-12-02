"""Tests for the recurring task helper."""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

import pytest
from pytest_homeassistant.common import MockConfigEntry, async_fire_time_changed

from homeassistant.components.button import DOMAIN as BUTTON_DOMAIN, SERVICE_PRESS
from homeassistant.config_entries import SOURCE_USER
from homeassistant.const import (
    ATTR_ENTITY_ID,
    ATTR_UNIT_OF_MEASUREMENT,
    CONF_NAME,
    STATE_OFF,
    STATE_ON,
    STATE_UNAVAILABLE,
    STATE_UNKNOWN,
)
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers import storage
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util

from custom_components.spook.integrations.spook_recurring_task.const import (
    ATTR_LAST_DONE,
    CONF_INTERVAL,
    CONF_LAST_DONE,
    CONF_REPEAT,
    CONF_SOURCE,
    DOMAIN,
    REPEAT_AFTER_DONE,
    REPEAT_EVERY,
)

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import device_registry as dr

_DUE = "binary_sensor.air_filter_due"
_NEXT_DUE = "sensor.air_filter_next_due"
_REMAINING = "sensor.air_filter_remaining"
_DONE = "button.air_filter_done"
_SOURCE = "sensor.heat_pump_runtime"


@pytest.fixture(autouse=True)
async def _amsterdam(hass: HomeAssistant, freezer: FrozenDateTimeFactory) -> None:
    """Live in a time zone with summer time, on a known day.

    Wednesday 24 March 2027, ten in the morning. The clocks go forward in
    the night to Sunday 28 March.
    """
    await hass.config.async_set_time_zone("Europe/Amsterdam")
    freezer.move_to(_local(2027, 3, 24, 10))


def _local(year: int, month: int, day: int, hour: int = 0) -> datetime:
    """Return a moment on the wall clock of the home."""
    return datetime(year, month, day, hour, tzinfo=dt_util.get_default_time_zone())


async def _set_up(hass: HomeAssistant, **options: Any) -> MockConfigEntry:
    """Set a task up for real: the air filter, every 90 days after done."""
    entry = MockConfigEntry(
        domain=DOMAIN,
        title="Air filter",
        options={
            CONF_NAME: "Air filter",
            CONF_INTERVAL: 90.0,
            CONF_REPEAT: REPEAT_AFTER_DONE,
            **options,
        },
    )
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    return entry


async def _press_done(hass: HomeAssistant) -> None:
    """Press the done button."""
    await hass.services.async_call(
        BUTTON_DOMAIN, SERVICE_PRESS, {ATTR_ENTITY_ID: _DONE}, blocking=True
    )
    await hass.async_block_till_done()


async def _move_to(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, moment: datetime
) -> None:
    """Let the clock run to a moment, firing what was waiting for it."""
    freezer.move_to(moment)
    async_fire_time_changed(hass, moment)
    await hass.async_block_till_done()


def _next_due(hass: HomeAssistant) -> datetime:
    """Return the moment the next due sensor holds."""
    return dt_util.parse_datetime(hass.states.get(_NEXT_DUE).state)


async def test_a_new_task_is_due_right_away(hass: HomeAssistant) -> None:
    """Test a task never done is due now, not one interval from now.

    Nobody knows when the filter was changed last. Due now asks for it to be
    done, and a press of done sets the count going. Counting from the day the
    helper was made would claim a filter changed that never was.
    """
    await _set_up(hass)

    assert hass.states.get(_DUE).state == STATE_ON
    assert _next_due(hass) == _local(2027, 3, 24)
    assert hass.states.get(_NEXT_DUE).attributes[ATTR_LAST_DONE] is None


async def test_done_counts_from_today(hass: HomeAssistant) -> None:
    """Test a press of done makes it due again, one interval later."""
    await _set_up(hass)

    await _press_done(hass)

    assert hass.states.get(_DUE).state == STATE_OFF
    assert _next_due(hass) == _local(2027, 6, 22)
    assert hass.states.get(_NEXT_DUE).attributes[ATTR_LAST_DONE] == dt_util.utcnow()


async def test_due_at_midnight_of_the_due_day(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test it turns due at midnight, local time, and not a second earlier."""
    await _set_up(hass, **{CONF_INTERVAL: 2.0})
    await _press_done(hass)
    assert _next_due(hass) == _local(2027, 3, 26)

    await _move_to(hass, freezer, _local(2027, 3, 26) - timedelta(seconds=1))
    assert hass.states.get(_DUE).state == STATE_OFF

    await _move_to(hass, freezer, _local(2027, 3, 26))
    assert hass.states.get(_DUE).state == STATE_ON


async def test_every_seven_days_keeps_midnight_across_summer_time(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a week over the night the clocks change is still due at midnight.

    Seven times 24 hours from Wednesday midnight lands on Wednesday 01:00
    after the clocks go forward. Counting days on the calendar does not.
    """
    await _set_up(hass, **{CONF_INTERVAL: 7.0})
    await _press_done(hass)

    assert _next_due(hass) == _local(2027, 3, 31)
    # Midnight in summer time: 22:00 UTC, where the week before it was 23:00.
    assert _next_due(hass) == datetime(2027, 3, 30, 22, tzinfo=UTC)

    await _move_to(hass, freezer, _local(2027, 3, 31) - timedelta(seconds=1))
    assert hass.states.get(_DUE).state == STATE_OFF
    await _move_to(hass, freezer, _local(2027, 3, 31))
    assert hass.states.get(_DUE).state == STATE_ON


async def test_after_done_counts_from_when_it_was_done(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test done three days late moves the next time three days along too."""
    await _set_up(hass, **{CONF_INTERVAL: 7.0})
    await _press_done(hass)

    await _move_to(hass, freezer, _local(2027, 4, 3, 9))
    await _press_done(hass)

    assert _next_due(hass) == _local(2027, 4, 10)


async def test_every_interval_keeps_the_rhythm(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test done late, the next time stays where it would have been."""
    await _set_up(hass, **{CONF_INTERVAL: 7.0, CONF_REPEAT: REPEAT_EVERY})
    await _press_done(hass)
    assert _next_due(hass) == _local(2027, 3, 31)

    # Three days late.
    await _move_to(hass, freezer, _local(2027, 4, 3, 9))
    await _press_done(hass)
    assert _next_due(hass) == _local(2027, 4, 7)

    # A day early counts for that round.
    await _move_to(hass, freezer, _local(2027, 4, 6, 9))
    await _press_done(hass)
    assert _next_due(hass) == _local(2027, 4, 14)


async def test_every_interval_does_not_skip_a_round_on_a_second_press(
    hass: HomeAssistant,
) -> None:
    """Test pressing done twice does not push the task two rounds along."""
    await _set_up(hass, **{CONF_INTERVAL: 7.0, CONF_REPEAT: REPEAT_EVERY})
    await _press_done(hass)
    await _press_done(hass)

    assert _next_due(hass) == _local(2027, 3, 31)


async def test_every_interval_skips_rounds_missed_altogether(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test three weeks late makes it due on the next day of the rhythm."""
    await _set_up(hass, **{CONF_INTERVAL: 7.0, CONF_REPEAT: REPEAT_EVERY})
    await _press_done(hass)

    await _move_to(hass, freezer, _local(2027, 4, 20, 9))
    await _press_done(hass)

    assert _next_due(hass) == _local(2027, 4, 21)


async def test_it_comes_back_after_a_restart(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """Test the last done and next due come back from what was kept.

    The Store, not restored states: a press of done is on disk at once.
    """
    entry = MockConfigEntry(
        domain=DOMAIN,
        title="Air filter",
        options={
            CONF_NAME: "Air filter",
            CONF_INTERVAL: 90.0,
            CONF_REPEAT: REPEAT_AFTER_DONE,
        },
    )
    done = _local(2027, 3, 1, 18)
    hass_storage[f"{DOMAIN}.{entry.entry_id}"] = {
        "version": 1,
        "minor_version": 1,
        "key": f"{DOMAIN}.{entry.entry_id}",
        "data": {
            "basis": {"interval": 90, "repeat": REPEAT_AFTER_DONE, "source": None},
            "done_reading": None,
            "due": _local(2027, 5, 30).date().toordinal(),
            "last_done": done.isoformat(),
        },
    }
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()

    assert hass.states.get(_DUE).state == STATE_OFF
    assert _next_due(hass) == _local(2027, 5, 30)
    assert hass.states.get(_NEXT_DUE).attributes[ATTR_LAST_DONE] == done


async def test_done_is_on_disk_at_once(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """Test a press of done is written right away, not at the next save."""
    entry = await _set_up(hass)
    await _press_done(hass)

    data = hass_storage[f"{DOMAIN}.{entry.entry_id}"]["data"]
    assert data["due"] == _local(2027, 6, 22).date().toordinal()
    assert dt_util.parse_datetime(data["last_done"]) == dt_util.utcnow()


async def test_it_survives_a_reload(hass: HomeAssistant) -> None:
    """Test a reload keeps the last done and the next due."""
    entry = await _set_up(hass)
    await _press_done(hass)

    assert await hass.config_entries.async_reload(entry.entry_id)
    await hass.async_block_till_done()

    assert hass.states.get(_DUE).state == STATE_OFF
    assert _next_due(hass) == _local(2027, 6, 22)


async def test_a_new_interval_counts_from_the_last_done(hass: HomeAssistant) -> None:
    """Test changing the interval moves the next due, from when it was done."""
    entry = await _set_up(hass)
    await _press_done(hass)

    result = await hass.config_entries.options.async_init(entry.entry_id)
    result = await hass.config_entries.options.async_configure(
        result["flow_id"], {CONF_INTERVAL: 30.0, CONF_REPEAT: REPEAT_AFTER_DONE}
    )
    await hass.async_block_till_done()

    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert _next_due(hass) == _local(2027, 4, 23)
    assert hass.states.get(_NEXT_DUE).attributes[ATTR_LAST_DONE] is not None


async def test_the_options_take_a_day_it_was_done_on(hass: HomeAssistant) -> None:
    """Test forgot to press done: the day given counts, and leaves the options.

    It is a moment, not a setting. Kept in the options, it would be applied
    again on every reload, over the presses of done in between.
    """
    entry = await _set_up(hass)

    result = await hass.config_entries.options.async_init(entry.entry_id)
    result = await hass.config_entries.options.async_configure(
        result["flow_id"],
        {
            CONF_INTERVAL: 90.0,
            CONF_REPEAT: REPEAT_AFTER_DONE,
            CONF_LAST_DONE: "2027-03-20",
        },
    )
    await hass.async_block_till_done()

    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert CONF_LAST_DONE not in entry.options
    assert hass.states.get(_DUE).state == STATE_OFF
    assert _next_due(hass) == _local(2027, 6, 18)
    assert hass.states.get(_NEXT_DUE).attributes[ATTR_LAST_DONE] == _local(2027, 3, 20)

    # A press of done after that is not undone by a reload.
    await _press_done(hass)
    assert await hass.config_entries.async_reload(entry.entry_id)
    await hass.async_block_till_done()
    assert _next_due(hass) == _local(2027, 6, 22)


async def test_the_flow_creates_a_task(hass: HomeAssistant) -> None:
    """Test the config flow, with the day it was last done."""
    result = await hass.config_entries.flow.async_init(
        DOMAIN, context={"source": SOURCE_USER}
    )
    assert result["type"] is FlowResultType.FORM

    result = await hass.config_entries.flow.async_configure(
        result["flow_id"],
        {
            CONF_NAME: "Air filter",
            CONF_INTERVAL: 90,
            CONF_REPEAT: REPEAT_AFTER_DONE,
            CONF_LAST_DONE: "2027-01-01",
        },
    )
    await hass.async_block_till_done()

    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert result["title"] == "Air filter"
    entry = hass.config_entries.async_get_entry(result["result"].entry_id)
    assert CONF_LAST_DONE not in entry.options
    assert hass.states.get(_DUE).state == STATE_OFF
    assert _next_due(hass) == _local(2027, 4, 1)
    assert hass.states.get(_DONE) is not None


async def test_the_flow_refuses_a_day_yet_to_come(hass: HomeAssistant) -> None:
    """Test a last done tomorrow is an error, not a task due in 91 days."""
    result = await hass.config_entries.flow.async_init(
        DOMAIN, context={"source": SOURCE_USER}
    )
    result = await hass.config_entries.flow.async_configure(
        result["flow_id"],
        {
            CONF_NAME: "Air filter",
            CONF_INTERVAL: 90,
            CONF_REPEAT: REPEAT_AFTER_DONE,
            CONF_LAST_DONE: "2027-03-25",
        },
    )

    assert result["type"] is FlowResultType.FORM
    assert result["errors"] == {"base": "last_done_in_the_future"}


async def test_removing_the_task_forgets_it(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """Test a deleted helper leaves nothing behind on disk."""
    entry = await _set_up(hass)
    await _press_done(hass)
    assert f"{DOMAIN}.{entry.entry_id}" in hass_storage

    assert await hass.config_entries.async_remove(entry.entry_id)
    await hass.async_block_till_done()

    assert f"{DOMAIN}.{entry.entry_id}" not in hass_storage


async def test_removing_the_task_during_a_save_forgets_it(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """Test a save still on its way does not bring a deleted task back."""
    entry = await _set_up(hass, **{CONF_INTERVAL: 500.0, CONF_SOURCE: _SOURCE})

    # Hold the next write halfway, the way a slow disk does.
    write_started = asyncio.Event()
    release_write = asyncio.Event()
    # The disk under every Store. Private, but the one place to hold a write.
    file_io = storage._FileStoreIO  # noqa: SLF001  # pylint: disable=protected-access
    write = file_io.async_write

    async def _slow_write(io: Any, *args: Any) -> None:
        write_started.set()
        await release_write.wait()
        await write(io, *args)

    with patch.object(file_io, "async_write", _slow_write):
        # The first reading there is: the task keeps its unit.
        hass.states.async_set(_SOURCE, "1200", {ATTR_UNIT_OF_MEASUREMENT: "h"})
        async_fire_time_changed(hass)
        await write_started.wait()

        removal = hass.async_create_task(
            hass.config_entries.async_remove(entry.entry_id)
        )
        await asyncio.sleep(0)
        release_write.set()
        assert await removal
        await hass.async_block_till_done()

    assert f"{DOMAIN}.{entry.entry_id}" not in hass_storage


async def test_reloading_the_task_during_a_save_keeps_the_count(
    hass: HomeAssistant,
) -> None:
    """Test a reload while a save is on its way picks up where it was."""
    entry = await _set_up(hass, **{CONF_INTERVAL: 500.0, CONF_SOURCE: _SOURCE})
    await _press_done(hass)

    write_started = asyncio.Event()
    release_write = asyncio.Event()
    # The disk under every Store. Private, but the one place to hold a write.
    file_io = storage._FileStoreIO  # noqa: SLF001  # pylint: disable=protected-access
    write = file_io.async_write

    async def _slow_write(io: Any, *args: Any) -> None:
        write_started.set()
        await release_write.wait()
        await write(io, *args)

    with patch.object(file_io, "async_write", _slow_write):
        # Done while the source could not tell: it counts from this reading.
        hass.states.async_set(_SOURCE, "1200", {ATTR_UNIT_OF_MEASUREMENT: "h"})
        async_fire_time_changed(hass)
        await write_started.wait()
        hass.states.async_set(_SOURCE, "1250", {ATTR_UNIT_OF_MEASUREMENT: "h"})

        reload = hass.async_create_task(
            hass.config_entries.async_reload(entry.entry_id)
        )
        # Let the reload get as far as it gets while the write waits.
        for _ in range(20):
            await asyncio.sleep(0)
        release_write.set()
        assert await reload
        await hass.async_block_till_done()

    hass.states.async_set(_SOURCE, "1300", {ATTR_UNIT_OF_MEASUREMENT: "h"})
    await hass.async_block_till_done()
    assert hass.states.get(_REMAINING).state == "400.0"


async def test_a_source_counts_instead_of_the_calendar(
    hass: HomeAssistant,
) -> None:
    """Test hours of runtime: due once the source counted the interval."""
    hass.states.async_set(_SOURCE, "1200", {ATTR_UNIT_OF_MEASUREMENT: "h"})
    await _set_up(hass, **{CONF_INTERVAL: 500.0, CONF_SOURCE: _SOURCE})

    assert hass.states.get(_NEXT_DUE) is None
    assert hass.states.get(_DUE).state == STATE_ON

    await _press_done(hass)
    state = hass.states.get(_REMAINING)
    assert state.state == "500.0"
    assert state.attributes[ATTR_UNIT_OF_MEASUREMENT] == "h"
    assert hass.states.get(_DUE).state == STATE_OFF

    hass.states.async_set(_SOURCE, "1699.5", {ATTR_UNIT_OF_MEASUREMENT: "h"})
    await hass.async_block_till_done()
    assert hass.states.get(_REMAINING).state == "0.5"
    assert hass.states.get(_DUE).state == STATE_OFF

    hass.states.async_set(_SOURCE, "1750", {ATTR_UNIT_OF_MEASUREMENT: "h"})
    await hass.async_block_till_done()
    assert hass.states.get(_REMAINING).state == "-50.0"
    assert hass.states.get(_DUE).state == STATE_ON


async def test_a_source_away_cannot_tell(hass: HomeAssistant) -> None:
    """Test an unavailable source makes the task unknown, not done or due."""
    hass.states.async_set(_SOURCE, "1200")
    await _set_up(hass, **{CONF_INTERVAL: 500.0, CONF_SOURCE: _SOURCE})
    await _press_done(hass)

    hass.states.async_set(_SOURCE, STATE_UNAVAILABLE)
    await hass.async_block_till_done()

    assert hass.states.get(_REMAINING).state == STATE_UNAVAILABLE
    assert hass.states.get(_DUE).state == STATE_UNKNOWN


async def test_done_while_the_source_is_away_counts_from_its_return(
    hass: HomeAssistant,
) -> None:
    """Test a press of done without a reading counts from the next one."""
    hass.states.async_set(_SOURCE, STATE_UNAVAILABLE)
    await _set_up(hass, **{CONF_INTERVAL: 500.0, CONF_SOURCE: _SOURCE})
    await _press_done(hass)

    hass.states.async_set(_SOURCE, "1200")
    await hass.async_block_till_done()

    assert hass.states.get(_REMAINING).state == "500.0"
    assert hass.states.get(_DUE).state == STATE_OFF


async def test_a_source_keeps_counting_across_a_reload(hass: HomeAssistant) -> None:
    """Test the reading at done is kept, so a reload counts on from it."""
    hass.states.async_set(_SOURCE, "1200")
    entry = await _set_up(hass, **{CONF_INTERVAL: 500.0, CONF_SOURCE: _SOURCE})
    await _press_done(hass)
    hass.states.async_set(_SOURCE, "1300")
    await hass.async_block_till_done()

    assert await hass.config_entries.async_reload(entry.entry_id)
    await hass.async_block_till_done()

    assert hass.states.get(_REMAINING).state == "400.0"


async def test_a_new_interval_counts_from_the_reading_at_done(
    hass: HomeAssistant,
) -> None:
    """Test changing the interval of a source task counts from the done reading."""
    hass.states.async_set(_SOURCE, "1200")
    entry = await _set_up(hass, **{CONF_INTERVAL: 500.0, CONF_SOURCE: _SOURCE})
    await _press_done(hass)
    hass.states.async_set(_SOURCE, "1300")
    await hass.async_block_till_done()

    result = await hass.config_entries.options.async_init(entry.entry_id)
    await hass.config_entries.options.async_configure(
        result["flow_id"],
        {CONF_INTERVAL: 250.0, CONF_REPEAT: REPEAT_AFTER_DONE, CONF_SOURCE: _SOURCE},
    )
    await hass.async_block_till_done()

    assert hass.states.get(_REMAINING).state == "150.0"


async def test_switching_to_a_source_leaves_no_sensor_behind(
    hass: HomeAssistant, entity_registry: er.EntityRegistry
) -> None:
    """Test the next due sensor goes when a source takes over, and comes back."""
    hass.states.async_set(_SOURCE, "1200")
    entry = await _set_up(hass)
    await _press_done(hass)
    assert entity_registry.async_get(_NEXT_DUE) is not None

    result = await hass.config_entries.options.async_init(entry.entry_id)
    await hass.config_entries.options.async_configure(
        result["flow_id"],
        {CONF_INTERVAL: 500.0, CONF_REPEAT: REPEAT_AFTER_DONE, CONF_SOURCE: _SOURCE},
    )
    await hass.async_block_till_done()

    assert entity_registry.async_get(_NEXT_DUE) is None
    assert hass.states.get(_NEXT_DUE) is None
    # Another counter: it counts from the first reading it finds.
    assert hass.states.get(_REMAINING).state == "500.0"

    result = await hass.config_entries.options.async_init(entry.entry_id)
    await hass.config_entries.options.async_configure(
        result["flow_id"], {CONF_INTERVAL: 90.0, CONF_REPEAT: REPEAT_AFTER_DONE}
    )
    await hass.async_block_till_done()

    assert entity_registry.async_get(_REMAINING) is None
    assert _next_due(hass) == _local(2027, 6, 22)


async def test_it_follows_a_renamed_source(
    hass: HomeAssistant, entity_registry: er.EntityRegistry
) -> None:
    """Test a renamed source is the same counter: the count goes on."""
    registry_entry = entity_registry.async_get_or_create(
        "sensor", "test", "runtime", suggested_object_id="heat_pump_runtime"
    )
    hass.states.async_set(_SOURCE, "1200")
    entry = await _set_up(hass, **{CONF_INTERVAL: 500.0, CONF_SOURCE: _SOURCE})
    await _press_done(hass)

    entity_registry.async_update_entity(
        registry_entry.entity_id, new_entity_id="sensor.compressor_runtime"
    )
    hass.states.async_set("sensor.compressor_runtime", "1300")
    await hass.async_block_till_done()

    assert entry.options[CONF_SOURCE] == "sensor.compressor_runtime"
    assert hass.states.get(_REMAINING).state == "400.0"


async def test_the_task_keeps_its_device_whatever_the_source_does(
    hass: HomeAssistant,
    device_registry: dr.DeviceRegistry,
    entity_registry: er.EntityRegistry,
) -> None:
    """Test the entities stay on the device of the task.

    Moving the source to another device, or removing it, is no reason to
    move the task. It is not a part of the heat pump, it is a chore.
    """
    source_entry = MockConfigEntry(domain="test")
    source_entry.add_to_hass(hass)
    heat_pump = device_registry.async_get_or_create(
        config_entry_id=source_entry.entry_id, identifiers={("test", "heat_pump")}
    )
    other = device_registry.async_get_or_create(
        config_entry_id=source_entry.entry_id, identifiers={("test", "other")}
    )
    registry_entry = entity_registry.async_get_or_create(
        "sensor",
        "test",
        "runtime",
        suggested_object_id="heat_pump_runtime",
        device_id=heat_pump.id,
    )
    hass.states.async_set(_SOURCE, "1200")
    entry = await _set_up(hass, **{CONF_INTERVAL: 500.0, CONF_SOURCE: _SOURCE})

    def _devices() -> set[str | None]:
        return {
            entity.device_id
            for entity in er.async_entries_for_config_entry(
                entity_registry, entry.entry_id
            )
        }

    task_devices = _devices()
    assert len(task_devices) == 1
    assert heat_pump.id not in task_devices

    entity_registry.async_update_entity(registry_entry.entity_id, device_id=other.id)
    await hass.async_block_till_done()
    assert _devices() == task_devices

    entity_registry.async_remove(registry_entry.entity_id)
    await hass.async_block_till_done()
    assert _devices() == task_devices


async def test_a_source_renamed_before_its_first_reading_is_saved(
    hass: HomeAssistant, entity_registry: er.EntityRegistry
) -> None:
    """Test a rename right after the first reading keeps counting from it.

    The first reading is saved a moment later. A rename in that moment
    reloads the task, and the new one picks up that save: it is still the
    same counter, so the count goes on.
    """
    registry_entry = entity_registry.async_get_or_create(
        "sensor", "test", "runtime", suggested_object_id="heat_pump_runtime"
    )
    await _set_up(hass, **{CONF_INTERVAL: 500.0, CONF_SOURCE: _SOURCE})
    await _press_done(hass)

    # Done while the source could not tell: it counts from the first reading.
    hass.states.async_set(_SOURCE, "1200", {ATTR_UNIT_OF_MEASUREMENT: "h"})
    entity_registry.async_update_entity(
        registry_entry.entity_id, new_entity_id="sensor.compressor_runtime"
    )
    hass.states.async_set(
        "sensor.compressor_runtime", "1300", {ATTR_UNIT_OF_MEASUREMENT: "h"}
    )
    await hass.async_block_till_done()

    assert hass.states.get(_REMAINING).state == "400.0"


async def test_every_interval_a_second_press_after_a_late_one_skips_nothing(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test done late, then pressed again the same day, stays on the rhythm.

    After a late press the next round is less than an interval away, so the
    second press would look like that round done early. It is not.
    """
    await _set_up(hass, **{CONF_INTERVAL: 7.0, CONF_REPEAT: REPEAT_EVERY})
    await _press_done(hass)

    await _move_to(hass, freezer, _local(2027, 4, 3, 9))
    await _press_done(hass)
    await _move_to(hass, freezer, _local(2027, 4, 3, 18))
    await _press_done(hass)

    assert _next_due(hass) == _local(2027, 4, 7)


async def test_every_interval_skipping_rounds_of_a_source_is_never_due_at_once(
    hass: HomeAssistant,
) -> None:
    """Test readings with decimals do not land the next round on the press.

    Done at 0.1, due at 1.1, done again at 4.1: the rounds missed in between
    come to a hair under 2 in floating point. Without care, the next round
    lands on 4.1 itself, and the task is due again right away.
    """
    hass.states.async_set(_SOURCE, "0.1", {ATTR_UNIT_OF_MEASUREMENT: "h"})
    await _set_up(
        hass, **{CONF_INTERVAL: 1.0, CONF_REPEAT: REPEAT_EVERY, CONF_SOURCE: _SOURCE}
    )
    await _press_done(hass)

    hass.states.async_set(_SOURCE, "4.1", {ATTR_UNIT_OF_MEASUREMENT: "h"})
    await hass.async_block_till_done()
    await _press_done(hass)

    assert hass.states.get(_DUE).state == STATE_OFF
    assert hass.states.get(_REMAINING).state == "1.0"


async def test_a_source_given_by_its_registry_id_is_followed(
    hass: HomeAssistant, entity_registry: er.EntityRegistry
) -> None:
    """Test a source stored as a registry ID is read by its entity ID."""
    registry_entry = entity_registry.async_get_or_create(
        "sensor", "test", "runtime", suggested_object_id="heat_pump_runtime"
    )
    hass.states.async_set(_SOURCE, "1200")
    await _set_up(hass, **{CONF_INTERVAL: 500.0, CONF_SOURCE: registry_entry.id})
    await _press_done(hass)

    hass.states.async_set(_SOURCE, "1300")
    await hass.async_block_till_done()

    assert hass.states.get(_REMAINING).state == "400.0"
    assert hass.states.get(_DUE).state == STATE_OFF


async def test_midnight_moves_with_the_time_zone(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a new time zone moves both the next due and the moment it fires."""
    await _set_up(hass, **{CONF_INTERVAL: 2.0})
    await _press_done(hass)
    assert _next_due(hass) == _local(2027, 3, 26)

    await hass.config.async_update(time_zone="Asia/Tokyo")
    await hass.async_block_till_done()
    tokyo_midnight = _local(2027, 3, 26)

    assert _next_due(hass) == tokyo_midnight
    await _move_to(hass, freezer, tokyo_midnight - timedelta(seconds=1))
    assert hass.states.get(_DUE).state == STATE_OFF
    await _move_to(hass, freezer, tokyo_midnight)
    assert hass.states.get(_DUE).state == STATE_ON


async def test_a_source_shown_in_another_unit_keeps_counting(
    hass: HomeAssistant,
) -> None:
    """Test hours shown as minutes are converted back to the unit counted in."""
    duration = {ATTR_UNIT_OF_MEASUREMENT: "h", "device_class": "duration"}
    hass.states.async_set(_SOURCE, "1200", duration)
    await _set_up(hass, **{CONF_INTERVAL: 500.0, CONF_SOURCE: _SOURCE})
    await _press_done(hass)

    hass.states.async_set(
        _SOURCE, "78000", {**duration, ATTR_UNIT_OF_MEASUREMENT: "min"}
    )
    await hass.async_block_till_done()

    state = hass.states.get(_REMAINING)
    assert state.state == "400.0"
    assert state.attributes[ATTR_UNIT_OF_MEASUREMENT] == "h"


async def test_a_source_in_a_unit_with_no_way_back_cannot_tell(
    hass: HomeAssistant,
) -> None:
    """Test a reading in a unit that cannot be converted is no reading at all."""
    hass.states.async_set(_SOURCE, "1200", {ATTR_UNIT_OF_MEASUREMENT: "cycles"})
    await _set_up(hass, **{CONF_INTERVAL: 500.0, CONF_SOURCE: _SOURCE})
    await _press_done(hass)

    hass.states.async_set(_SOURCE, "1300", {ATTR_UNIT_OF_MEASUREMENT: "washes"})
    await hass.async_block_till_done()

    assert hass.states.get(_REMAINING).state == STATE_UNAVAILABLE
    assert hass.states.get(_DUE).state == STATE_UNKNOWN


async def test_a_source_is_due_on_the_exact_reading(hass: HomeAssistant) -> None:
    """Test due turns on when remaining reads 0, decimals and all.

    Done at 0.14, every 1, is due at 1.1400000000000001 in floating point.
    A reading of 1.14 is due all the same.
    """
    hass.states.async_set(_SOURCE, "0.14", {ATTR_UNIT_OF_MEASUREMENT: "h"})
    await _set_up(hass, **{CONF_INTERVAL: 1.0, CONF_SOURCE: _SOURCE})
    await _press_done(hass)

    hass.states.async_set(_SOURCE, "1.14", {ATTR_UNIT_OF_MEASUREMENT: "h"})
    await hass.async_block_till_done()

    assert hass.states.get(_REMAINING).state == "0.0"
    assert hass.states.get(_DUE).state == STATE_ON


async def test_every_interval_done_on_a_decimal_round_is_not_due_at_once(
    hass: HomeAssistant,
) -> None:
    """Test done on the reading a round is due, the next round is a full one.

    Done at 0.14, every 2, the round after 2.14 is at 4.140000000000001 in
    floating point. Done at 4.14 is done for that round, not ahead of it.
    """
    hass.states.async_set(_SOURCE, "0.14", {ATTR_UNIT_OF_MEASUREMENT: "h"})
    await _set_up(
        hass, **{CONF_INTERVAL: 2.0, CONF_REPEAT: REPEAT_EVERY, CONF_SOURCE: _SOURCE}
    )
    await _press_done(hass)

    hass.states.async_set(_SOURCE, "4.14", {ATTR_UNIT_OF_MEASUREMENT: "h"})
    await hass.async_block_till_done()
    await _press_done(hass)

    assert hass.states.get(_DUE).state == STATE_OFF
    assert hass.states.get(_REMAINING).state == "2.0"


async def test_every_interval_skips_no_round_that_is_not_reached(
    hass: HomeAssistant,
) -> None:
    """Test done just short of a round, that round is still the next one.

    Every 10000, done at 0, then at 29999.999: the round at 20000 was
    missed, the one at 30000 is not reached yet, by 0.001.
    """
    hass.states.async_set(_SOURCE, "0", {ATTR_UNIT_OF_MEASUREMENT: "h"})
    await _set_up(
        hass,
        **{CONF_INTERVAL: 10000.0, CONF_REPEAT: REPEAT_EVERY, CONF_SOURCE: _SOURCE},
    )
    await _press_done(hass)

    hass.states.async_set(_SOURCE, "29999.999", {ATTR_UNIT_OF_MEASUREMENT: "h"})
    await hass.async_block_till_done()
    await _press_done(hass)

    assert hass.states.get(_DUE).state == STATE_OFF
    assert hass.states.get(_REMAINING).state == "0.001"


async def test_a_source_without_a_unit_is_not_saved_on_every_reading(
    hass: HomeAssistant,
) -> None:
    """Test a counter without a unit only reaches the disk when it is done."""
    hass.states.async_set(_SOURCE, "10")
    await _set_up(hass, **{CONF_INTERVAL: 5.0, CONF_SOURCE: _SOURCE})
    await _press_done(hass)

    with patch.object(Store, "async_delay_save") as delay_save:
        for reading in ("11", "12", "13"):
            hass.states.async_set(_SOURCE, reading)
            await hass.async_block_till_done()

    delay_save.assert_not_called()
    assert hass.states.get(_REMAINING).state == "2.0"
