"""Tests for starting scripts later, restarts of Home Assistant included."""

# pylint: disable=wrong-import-order
from __future__ import annotations

import asyncio
from datetime import timedelta
import logging
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from homeassistant.const import EVENT_HOMEASSISTANT_STARTED, STATE_UNAVAILABLE
from homeassistant.core import Context, CoreState, ServiceRegistry
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util
from pytest_homeassistant.common import async_fire_time_changed
import pytest

from custom_components.spook.runs.scheduled_runs import (
    STORAGE_KEY,
    ScheduledRun,
    async_get_scheduled_runs,
)
from tests.runs.scheduled_run_helpers import (
    DRYER,
    SCRIPTS,
    WARM_UP,
    Spook,
    async_pass,
    async_schedule,
    async_set_up_actions,
    async_set_up_scripts,
    async_stop_waiting,
    on_disk,
    ran,
    record,
)

# Importing Spook puts it in `sys.modules`, which is what lets Home Assistant's
# loader resolve the integration.
import custom_components.spook  # noqa: F401  # pylint: disable=unused-import

if TYPE_CHECKING:
    from collections.abc import AsyncIterator

    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import entity_registry as er

AN_HOUR = timedelta(hours=1)
A_MINUTE = timedelta(minutes=1)


@pytest.fixture(autouse=True)
async def stop_waiting(hass: HomeAssistant) -> AsyncIterator[None]:
    """Stop the waits a test leaves armed."""
    yield
    async_stop_waiting(hass)


async def _async_reload_scripts(hass: HomeAssistant, scripts: dict[str, Any]) -> None:
    """Reload the scripts from a configuration.yaml that now says this."""
    with patch(
        "homeassistant.config.load_yaml_config_file",
        return_value={"script": scripts},
    ):
        await hass.services.async_call("script", "reload", blocking=True)
    await hass.async_block_till_done()


async def test_a_run_survives_a_restart(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_storage: dict[str, Any],
    hass_admin_user: MockUser,
) -> None:
    """Test the whole point: written down, read back, and started on time."""
    events = await async_set_up_scripts(hass)
    spook = await async_set_up_actions(hass)

    await async_schedule(
        hass,
        "run_in",
        Context(user_id=hass_admin_user.id),
        entity_id=DRYER,
        duration="01:00:00",
        variables={"message": "Still full"},
    )
    assert DRYER in hass_storage[STORAGE_KEY]["data"]

    await spook.async_restart(hass)

    await async_pass(hass, freezer, AN_HOUR - A_MINUTE)
    assert not events

    await async_pass(hass, freezer, A_MINUTE)
    assert ran(events) == [("dryer_reminder", "Still full", hass_admin_user.id)]
    assert hass_storage[STORAGE_KEY]["data"] == {}


async def test_missed_runs_start_once_in_the_order_of_their_times(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
) -> None:
    """Test runs whose time passed while Home Assistant was down start now.

    Each once, and in the order they would have started in.
    """
    now = dt_util.utcnow()
    on_disk(
        hass_storage,
        {
            WARM_UP: record(now - A_MINUTE, variables={"message": "second"}),
            DRYER: record(now - AN_HOUR, variables={"message": "first"}),
        },
    )
    events = await async_set_up_scripts(hass)

    await Spook().async_start(hass)
    await hass.async_block_till_done()

    assert ran(events) == [
        ("dryer_reminder", "first", None),
        ("warm_up", "second", None),
    ]
    assert hass_storage[STORAGE_KEY]["data"] == {}


async def test_a_missed_run_that_says_so_is_skipped(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Test `skip_if_missed` drops a missed run, and says so."""
    now = dt_util.utcnow()
    on_disk(
        hass_storage,
        {
            DRYER: record(now - AN_HOUR, skip_if_missed=True),
            WARM_UP: record(now - AN_HOUR),
        },
    )
    events = await async_set_up_scripts(hass)

    with caplog.at_level(logging.INFO):
        await Spook().async_start(hass)
        await hass.async_block_till_done()

    assert ran(events) == [("warm_up", "nothing", None)]
    assert f"Spook skipped the run of {DRYER}" in caplog.text
    assert hass_storage[STORAGE_KEY]["data"] == {}


async def test_skipping_a_missed_run_leaves_one_still_ahead(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_storage: dict[str, Any],
) -> None:
    """Test `skip_if_missed` is about missed runs only."""
    on_disk(
        hass_storage,
        {DRYER: record(dt_util.utcnow() + AN_HOUR, skip_if_missed=True)},
    )
    events = await async_set_up_scripts(hass)
    await Spook().async_start(hass)

    await async_pass(hass, freezer, AN_HOUR)

    assert ran(events) == [("dryer_reminder", "nothing", None)]


async def test_missed_runs_wait_for_home_assistant_to_finish_starting(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
) -> None:
    """Test nothing starts before the scripts are there."""
    on_disk(hass_storage, {DRYER: record(dt_util.utcnow() - AN_HOUR)})
    hass.set_state(CoreState.starting)

    scheduled_runs = await Spook().async_start(hass, running=False)
    assert DRYER in scheduled_runs.async_runs()

    events = await async_set_up_scripts(hass)
    assert not events

    hass.bus.async_fire(EVENT_HOMEASSISTANT_STARTED)
    await hass.async_block_till_done()

    assert ran(events) == [("dryer_reminder", "nothing", None)]


async def test_the_run_is_carried_out_under_the_user_who_scheduled_it(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    hass_read_only_user: MockUser,
) -> None:
    """Test a missed run is still theirs, after a restart."""
    on_disk(
        hass_storage,
        {DRYER: record(dt_util.utcnow() - AN_HOUR, user_id=hass_read_only_user.id)},
    )
    events = await async_set_up_scripts(hass)

    await Spook().async_start(hass)
    await hass.async_block_till_done()

    assert ran(events) == [("dryer_reminder", "nothing", hass_read_only_user.id)]


async def test_a_renamed_script_keeps_its_run(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_storage: dict[str, Any],
    entity_registry: er.EntityRegistry,
) -> None:
    """Test the run follows the script, not the name it had that day."""
    events = await async_set_up_scripts(hass)
    await async_set_up_actions(hass)
    await async_schedule(hass, "run_in", entity_id=DRYER, duration="01:00:00")

    renamed = "script.laundry"
    entity_registry.async_update_entity(DRYER, new_entity_id=renamed)
    await hass.async_block_till_done()

    assert list(hass_storage[STORAGE_KEY]["data"]) == [renamed]

    await async_pass(hass, freezer, AN_HOUR)

    assert ran(events) == [("dryer_reminder", "nothing", None)]
    assert hass_storage[STORAGE_KEY]["data"] == {}


async def test_a_script_renamed_while_it_starts_runs_once(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_storage: dict[str, Any],
    entity_registry: er.EntityRegistry,
) -> None:
    """Test a rename while the script starts does not start it a second time.

    A record still there in that moment would follow the rename, and wait
    again at a time that already passed.
    """
    events = await async_set_up_scripts(hass)
    await async_set_up_actions(hass)
    await async_schedule(hass, "run_in", entity_id=DRYER, duration="01:00:00")

    start = ServiceRegistry.async_call

    async def _async_rename_while_starting(
        services: ServiceRegistry, domain: str, service: str, *args: Any, **kwargs: Any
    ) -> Any:
        result = await start(services, domain, service, *args, **kwargs)
        if (domain, service) == ("script", "turn_on"):
            entity_registry.async_update_entity(DRYER, new_entity_id="script.laundry")
            await asyncio.sleep(0)
        return result

    with patch.object(ServiceRegistry, "async_call", _async_rename_while_starting):
        await async_pass(hass, freezer, AN_HOUR)
        await async_pass(hass, freezer, A_MINUTE)

    assert ran(events) == [("dryer_reminder", "nothing", None)]
    assert async_get_scheduled_runs(hass).async_runs() == {}
    assert hass_storage[STORAGE_KEY]["data"] == {}


async def test_a_run_starts_before_its_save_is_done(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_storage: dict[str, Any],
) -> None:
    """Test an unload while the record is saved cannot start it afterwards.

    The script starts first, and the unload lands after: never the other
    way round.
    """
    events = await async_set_up_scripts(hass)
    await async_set_up_actions(hass)
    await async_schedule(hass, "run_in", entity_id=DRYER, duration="01:00:00")

    save = Store.async_save
    saving = asyncio.Event()
    saved = asyncio.Event()

    async def _async_save_slowly(store: Store[Any], data: Any) -> None:
        if store.key == STORAGE_KEY:
            saving.set()
            await saved.wait()
        await save(store, data)

    with patch.object(Store, "async_save", _async_save_slowly):
        try:
            freezer.tick(AN_HOUR)
            async_fire_time_changed(hass)
            for _ in range(100):
                if events:
                    break
                await asyncio.sleep(0)

            assert saving.is_set()
            assert ran(events) == [("dryer_reminder", "nothing", None)]

            async_get_scheduled_runs(hass).async_stop()
        finally:
            saved.set()

        await hass.async_block_till_done()

    assert ran(events) == [("dryer_reminder", "nothing", None)]
    assert hass_storage[STORAGE_KEY]["data"] == {}


async def test_a_run_on_its_way_when_stopped_stays_written_down(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
) -> None:
    """Test a wait already on its way at an unload starts nothing.

    Stopping cancels the waits, which does not recall a callback that is
    already on its way. The run is left for the next start.
    """
    events = await async_set_up_scripts(hass)
    spook = Spook()
    scheduled_runs = await spook.async_start(hass)
    run = ScheduledRun(
        at=dt_util.utcnow() + AN_HOUR, variables={}, user_id=None, skip_if_missed=False
    )
    await scheduled_runs.async_schedule(DRYER, run)
    on_its_way = scheduled_runs._async_due(DRYER, run)  # noqa: SLF001  # pylint: disable=protected-access

    scheduled_runs.async_stop()
    await on_its_way(dt_util.utcnow())
    await hass.async_block_till_done()

    assert not events
    assert DRYER in hass_storage[STORAGE_KEY]["data"]

    restarted = await spook.async_restart(hass)
    assert DRYER in restarted.async_runs()


@pytest.mark.parametrize(
    ("skip_if_missed", "expected"),
    [
        pytest.param(True, [], id="skipped"),
        pytest.param(False, [("dryer_reminder", "nothing", None)], id="started"),
    ],
)
async def test_a_script_renamed_while_starting_up_is_caught_up_on_start(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    entity_registry: er.EntityRegistry,
    skip_if_missed: bool,  # noqa: FBT001
    expected: list[tuple[str, str, str | None]],
) -> None:
    """Test a rename before Home Assistant has started arms nothing yet.

    A missed run is skipped or started once Home Assistant has started, the
    same as one that was not renamed.
    """
    on_disk(
        hass_storage,
        {DRYER: record(dt_util.utcnow() - AN_HOUR, skip_if_missed=skip_if_missed)},
    )
    hass.set_state(CoreState.starting)
    events = await async_set_up_scripts(hass)
    scheduled_runs = await Spook().async_start(hass, running=False)

    renamed = "script.laundry"
    entity_registry.async_update_entity(DRYER, new_entity_id=renamed)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()

    assert not events
    assert list(scheduled_runs.async_runs()) == [renamed]

    hass.bus.async_fire(EVENT_HOMEASSISTANT_STARTED)
    await hass.async_block_till_done()

    assert ran(events) == expected
    assert scheduled_runs.async_runs() == {}
    assert hass_storage[STORAGE_KEY]["data"] == {}


@pytest.mark.parametrize(
    ("skip_if_missed", "expected"),
    [
        pytest.param(True, [("warm_up", "nothing", None)], id="skipped"),
        pytest.param(
            False,
            [("warm_up", "nothing", None), ("dryer_reminder", "nothing", None)],
            id="started",
        ),
    ],
)
async def test_a_script_renamed_while_catching_up_is_judged_like_the_rest(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    entity_registry: er.EntityRegistry,
    skip_if_missed: bool,  # noqa: FBT001
    expected: list[tuple[str, str, str | None]],
) -> None:
    """Test a rename while an earlier missed run starts arms nothing early.

    The renamed run is skipped or started by catching up, once, and never
    by a wait that fires right away because its time already passed.
    """
    now = dt_util.utcnow()
    on_disk(
        hass_storage,
        {
            WARM_UP: record(now - 2 * AN_HOUR),
            DRYER: record(now - AN_HOUR, skip_if_missed=skip_if_missed),
        },
    )
    events = await async_set_up_scripts(hass)

    start = ServiceRegistry.async_call

    async def _async_rename_while_warming_up(
        services: ServiceRegistry, domain: str, service: str, *args: Any, **kwargs: Any
    ) -> Any:
        result = await start(services, domain, service, *args, **kwargs)
        if (domain, service) == ("script", "turn_on") and len(events) == 1:
            entity_registry.async_update_entity(DRYER, new_entity_id="script.laundry")
            async_fire_time_changed(hass)
            await asyncio.sleep(0)
        return result

    with patch.object(ServiceRegistry, "async_call", _async_rename_while_warming_up):
        scheduled_runs = await Spook().async_start(hass)
        await hass.async_block_till_done()

    assert ran(events) == expected
    assert scheduled_runs.async_runs() == {}
    assert hass_storage[STORAGE_KEY]["data"] == {}


async def test_a_removed_script_loses_its_run(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_storage: dict[str, Any],
    entity_registry: er.EntityRegistry,
) -> None:
    """Test the run goes with the script."""
    events = await async_set_up_scripts(hass)
    await async_set_up_actions(hass)
    await async_schedule(hass, "run_in", entity_id=DRYER, duration="01:00:00")

    entity_registry.async_remove(DRYER)
    await hass.async_block_till_done()

    assert hass_storage[STORAGE_KEY]["data"] == {}

    await async_pass(hass, freezer, AN_HOUR)
    assert not events


async def test_a_script_removed_while_down_loses_its_run(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
) -> None:
    """Test a run for a script that is gone after the restart is dropped."""
    on_disk(hass_storage, {"script.gone": record(dt_util.utcnow() + AN_HOUR)})
    await async_set_up_scripts(hass)

    scheduled_runs = await Spook().async_start(hass)
    await hass.async_block_till_done()

    assert scheduled_runs.async_runs() == {}
    assert hass_storage[STORAGE_KEY]["data"] == {}


async def test_a_script_unavailable_at_its_time_is_dropped_out_loud(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_storage: dict[str, Any],
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Test a script that failed to set up is not started, and is named."""
    events = await async_set_up_scripts(hass)
    await async_set_up_actions(hass)
    await async_schedule(hass, "run_in", entity_id=DRYER, duration="01:00:00")

    # Broken in the meantime: Home Assistant keeps it, unavailable.
    await _async_reload_scripts(
        hass,
        {
            **SCRIPTS["script"],
            "dryer_reminder": {"sequence": [{"wait_template": "{{ broken"}]},
        },
    )
    assert hass.states.get(DRYER).state == STATE_UNAVAILABLE

    await async_pass(hass, freezer, AN_HOUR)

    assert not events
    assert f"Spook did not start {DRYER} as scheduled" in caplog.text
    assert hass_storage[STORAGE_KEY]["data"] == {}


async def test_a_script_gone_at_its_time_is_dropped_out_loud(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_storage: dict[str, Any],
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Test a script taken out of the configuration is not started.

    Its registry entry stays, so Home Assistant leaves an unavailable state
    behind where the script was, rather than none.
    """
    events = await async_set_up_scripts(hass)
    await async_set_up_actions(hass)
    await async_schedule(hass, "run_in", entity_id=DRYER, duration="01:00:00")

    await _async_reload_scripts(hass, {"warm_up": SCRIPTS["script"]["warm_up"]})
    assert hass.states.get(DRYER).state == STATE_UNAVAILABLE

    await async_pass(hass, freezer, AN_HOUR)

    assert not events
    assert f"Spook did not start {DRYER} as scheduled" in caplog.text
    assert hass_storage[STORAGE_KEY]["data"] == {}


async def test_stopping_leaves_the_run_written_down(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_storage: dict[str, Any],
) -> None:
    """Test unloading Spook neither starts nor forgets anything."""
    events = await async_set_up_scripts(hass)
    spook = await async_set_up_actions(hass)
    await async_schedule(hass, "run_in", entity_id=DRYER, duration="01:00:00")

    assert spook.stop is not None
    spook.stop()
    await async_pass(hass, freezer, AN_HOUR)

    assert not events
    assert DRYER in hass_storage[STORAGE_KEY]["data"]


async def test_a_stale_wait_leaves_the_new_run_alone(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a wait already on its way when its run was replaced does nothing.

    Cancelling a wait does not recall a callback that is already on its way.
    """
    events = await async_set_up_scripts(hass)
    scheduled_runs = await Spook().async_start(hass)
    first = ScheduledRun(
        at=dt_util.utcnow() + AN_HOUR, variables={}, user_id=None, skip_if_missed=False
    )
    await scheduled_runs.async_schedule(DRYER, first)
    stale = scheduled_runs._async_due(DRYER, first)  # noqa: SLF001  # pylint: disable=protected-access

    second = ScheduledRun(
        at=dt_util.utcnow() + 2 * AN_HOUR,
        variables={"message": "second"},
        user_id=None,
        skip_if_missed=False,
    )
    await scheduled_runs.async_schedule(DRYER, second)

    await stale(dt_util.utcnow())
    await hass.async_block_till_done()
    assert not events

    await async_pass(hass, freezer, 2 * AN_HOUR)
    assert ran(events) == [("dryer_reminder", "second", None)]


@pytest.mark.parametrize(
    ("stored", "kept"),
    [
        pytest.param({"version": 1, "data": ["script.a"]}, [], id="a-list"),
        pytest.param({"version": 1, "data": "nonsense"}, [], id="text"),
        pytest.param(
            {
                "version": 1,
                "data": {
                    WARM_UP: "tomorrow",
                    "light.porch": "2099-12-01T00:00:00+00:00",
                    DRYER: {"at": "2099-12-01T00:00:00+00:00"},
                },
            },
            [DRYER],
            id="records-that-are-not-records",
        ),
        pytest.param(
            {
                "version": 1,
                "data": {
                    WARM_UP: {"at": "2026-02-30T00:00:00+00:00"},
                    DRYER: {"at": "2099-12-01T00:00:00+00:00"},
                },
            },
            [DRYER],
            id="the-thirtieth-of-february",
        ),
        pytest.param(
            {
                "version": 1,
                "data": {
                    WARM_UP: {"at": "2099-12-01T00:00:00+00:00", "variables": [1]},
                    DRYER: {"at": "2099-12-01T00:00:00+00:00", "user_id": 5},
                    "script.third": {
                        "at": "2099-12-01T00:00:00+00:00",
                        "skip_if_missed": "yes",
                    },
                },
            },
            [],
            id="fields-of-the-wrong-kind",
        ),
        pytest.param({"version": "one", "data": {}}, [], id="a-version-no-number"),
        pytest.param({"version": 0, "data": {}}, [], id="version-zero"),
        pytest.param({"version": 2, "data": {}}, [], id="a-version-from-later"),
    ],
)
async def test_a_damaged_file_does_not_stop_setting_up(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    caplog: pytest.LogCaptureFixture,
    stored: dict[str, Any],
    kept: list[str],
) -> None:
    """Test whatever is in the file, the register starts, out loud.

    What still reads is kept, and what could not be read is not written back.
    """
    hass_storage[STORAGE_KEY] = {"key": STORAGE_KEY, **stored}
    await async_set_up_scripts(hass)

    scheduled_runs = await Spook().async_start(hass)
    await hass.async_block_till_done()

    assert list(scheduled_runs.async_runs()) == kept
    assert "Spook could not read" in caplog.text
    assert "scheduled" in caplog.text
    assert list(hass_storage[STORAGE_KEY]["data"]) == kept
