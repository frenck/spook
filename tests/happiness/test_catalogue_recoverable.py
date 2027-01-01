"""Tests for how Spook's happiness reads the recoverable lens.

Each pins what Home Assistant does, not only what the reader does with it:
where the backup manager keeps its schedule and its locations, when it
stamps a backup as completed, and the issue it raises when one fails.

The backup integration sets up for real here, with its own manager. Its
failed issue is raised by the manager's own code for it, and the schedule is
changed the way its settings do. Only a backup itself is not made: that
writes the whole configuration to disk. So the clock stays where it is, and
nothing fires the scheduled run. The 25 hours pass on the moment Spook
noted the schedule instead.
"""

# ruff: noqa: SLF001
# pylint: disable=protected-access

from __future__ import annotations

import dataclasses
from datetime import timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any

import pytest

import homeassistant
from homeassistant.components.backup import (
    CreateBackupEvent,
    CreateBackupState,
    async_get_manager,
)
from homeassistant.components.backup.config import Day, ScheduleRecurrence
from homeassistant.components.backup.manager import BackupManagerState, KnownBackup
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import issue_registry as ir
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util

from custom_components.spook.happiness.catalogue import (
    CAP_NOT_OKAY,
    CHECKS,
    CHECKS_BY_KEY,
    WEIGHT_AMISS,
    WEIGHT_BROKEN,
    WEIGHT_LOSS,
    Lens,
)
from custom_components.spook.happiness.gathering import async_read_home
from custom_components.spook.happiness.lasts import Lasts
from custom_components.spook.happiness.model import Cap, measure_happiness
from custom_components.spook.happiness.readings import CheckState, Reading
from custom_components.spook.happiness.sources.backups import (
    AUTOMATIC_BACKUP_ON,
    AUTOMATIC_BACKUP_WORKS,
    BACKUP,
    BACKUP_LEAVES_MACHINE,
    BACKUP_REACHED_EVERY_LOCATION,
    DATA_SCHEDULE_SEEN,
    async_read_backups,
)
from custom_components.spook.happiness.sources.issues import async_read_issues
from custom_components.spook.base.settings import BACKUP_LATE_DAYS, async_get_settings

from .happiness_helpers import restart_the_issue_registry, set_up_rules

if TYPE_CHECKING:
    from collections.abc import AsyncIterator

    from freezegun.api import FrozenDateTimeFactory

    from homeassistant.components.backup.manager import BackupManager
    from homeassistant.core import HomeAssistant

CORE = Path(homeassistant.__file__).parent

FAILED = Reading(CheckState.FAILED)
PASSED = Reading(CheckState.PASSED)
IGNORED = Reading(CheckState.IGNORED, findings_ignored=1)
NOTHING_TO_LOOK_AT = Reading(CheckState.NOTHING_TO_LOOK_AT)
COULD_NOT_LOOK = Reading(CheckState.COULD_NOT_LOOK)

RECOVERABLE = {
    AUTOMATIC_BACKUP_ON,
    AUTOMATIC_BACKUP_WORKS,
    BACKUP_REACHED_EVERY_LOCATION,
    BACKUP_LEAVES_MACHINE,
}

# The three that judge an automatic backup that can run.
JUDGING = RECOVERABLE - {AUTOMATIC_BACKUP_ON}

# A location that leaves the machine, as Home Assistant Cloud names its own.
CLOUD = "cloud.cloud"

SETTLED = timedelta(hours=25)


@pytest.fixture(autouse=True)
async def _no_run_left_scheduled(hass: HomeAssistant) -> AsyncIterator[None]:
    """Switch the schedule off after a test, and write the settings down."""
    yield

    if (manager := hass.data.get(BACKUP)) is not None:
        manager.config.data.schedule._unschedule_next(manager)


def _read(hass: HomeAssistant) -> dict[str, Reading]:
    """Return what the recoverable checks found."""
    return async_read_backups(hass, async_read_issues(hass))


def _core(path: str) -> str:
    """Return the source of a file of the installed Home Assistant."""
    return (CORE / path).read_text()


async def _set_up_backup(hass: HomeAssistant) -> BackupManager:
    """Set the backup integration up, the way a start does, and return its manager."""
    assert await async_setup_component(hass, BACKUP, {})
    # Its config entry comes from a discovery flow, in a task of its own.
    await hass.async_block_till_done(wait_background_tasks=True)
    return async_get_manager(hass)


def _schedule(
    manager: BackupManager,
    recurrence: ScheduleRecurrence = ScheduleRecurrence.DAILY,
    *,
    days: tuple[str, ...] = (),
    agent_ids: tuple[str, ...] = ("backup.local", CLOUD),
) -> None:
    """Set the automatic backup up, the way its settings do."""
    manager.config.update(
        create_backup={"agent_ids": list(agent_ids)},
        schedule={"recurrence": recurrence, "days": [Day(day) for day in days]},
    )


def _completed(manager: BackupManager, ago: timedelta) -> None:
    """Have the last automatic backup completed this long ago, and attempted then."""
    when = dt_util.now() - ago
    manager.config.data.last_attempted_automatic_backup = when
    manager.config.data.last_completed_automatic_backup = when


def _not_made(manager: BackupManager) -> None:
    """Have an automatic backup fail before it was made, with the manager's own code."""
    manager.config.data.last_attempted_automatic_backup = dt_util.now()
    manager._update_issue_backup_failed()


def _uploaded(
    manager: BackupManager,
    *,
    agent_errors: dict[str, Exception] | None = None,
    unavailable_agents: list[str] | None = None,
    addon_errors: dict[str, Any] | None = None,
    folder_errors: dict[str, Any] | None = None,
) -> None:
    """Have an automatic backup made and uploaded, with the manager's own code."""
    manager.config.data.last_attempted_automatic_backup = dt_util.now()
    manager._update_issue_after_agent_upload(
        SimpleNamespace(
            addon_errors=addon_errors or {}, folder_errors=folder_errors or {}
        ),
        agent_errors or {},
        unavailable_agents or [],
    )


def _ignore_the_failed_issue(hass: HomeAssistant) -> None:
    """Ignore the failed issue, the way the Repairs dashboard does."""
    ir.async_ignore_issue(hass, BACKUP, "automatic_backup_failed", ignore=True)


def _time_passes(hass: HomeAssistant, passing: timedelta) -> None:
    """Have the schedule been read this much longer ago.

    Not by moving the clock: the stores of Home Assistant write on a delay,
    and a clock moved a day leaves those writes waiting after the test.
    """
    schedule, since = hass.data[DATA_SCHEDULE_SEEN]
    hass.data[DATA_SCHEDULE_SEEN] = (schedule, since - passing)


def _settled(hass: HomeAssistant, manager: BackupManager) -> None:
    """Have the schedule as it is now been read, and run for 25 hours since."""
    _schedule(manager)
    _read(hass)
    _time_passes(hass, SETTLED)


def test_the_checks_are_the_recoverable_lens_of_the_catalogue() -> None:
    """Test the readers are for exactly the recoverable checks, at their weights."""
    assert {check.key for check in CHECKS if check.lens is Lens.RECOVERABLE} == (
        RECOVERABLE
    )
    assert {key: CHECKS_BY_KEY[key].weight for key in RECOVERABLE} == {
        AUTOMATIC_BACKUP_ON: WEIGHT_BROKEN,
        AUTOMATIC_BACKUP_WORKS: WEIGHT_LOSS,
        BACKUP_REACHED_EVERY_LOCATION: WEIGHT_BROKEN,
        BACKUP_LEAVES_MACHINE: WEIGHT_AMISS,
    }


async def test_every_recoverable_check_reads(hass: HomeAssistant) -> None:
    """Test the reader hands back every check of the lens, and nothing else."""
    assert set(_read(hass)) == RECOVERABLE

    await _set_up_backup(hass)

    assert set(_read(hass)) == RECOVERABLE


async def test_the_home_is_read_recoverable_too(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test the gathering reads the recoverable lens with the rest of the home."""
    repairs = await set_up_rules(hass, freezer)
    await _set_up_backup(hass)

    home = async_read_home(hass, repairs, Lasts(hass))

    assert {key: home[key] for key in RECOVERABLE} == _read(hass)


# Where the backup manager is.


async def test_without_the_backup_integration_nothing_could_look(
    hass: HomeAssistant,
) -> None:
    """Test a home without the backup integration is not judged on a guess."""
    assert _read(hass) == dict.fromkeys(RECOVERABLE, COULD_NOT_LOOK)


async def test_a_manager_that_is_not_there_could_not_look(
    hass: HomeAssistant,
) -> None:
    """Test the backup integration set up without its manager could not look."""
    await _set_up_backup(hass)
    manager = hass.data.pop(BACKUP)

    assert _read(hass) == dict.fromkeys(RECOVERABLE, COULD_NOT_LOOK)

    hass.data[BACKUP] = manager


async def test_a_manager_still_setting_up_could_not_look(hass: HomeAssistant) -> None:
    """Test a manager handed out before the integration set up is not read.

    Until it loaded what it stored, its schedule is the default of never.
    """
    await _set_up_backup(hass)
    hass.config.components.remove(BACKUP)

    assert _read(hass) == dict.fromkeys(RECOVERABLE, COULD_NOT_LOOK)

    hass.config.components.add(BACKUP)


def test_the_manager_is_in_place_before_it_loaded_its_settings() -> None:
    """Test the manager is handed out before it read what it stored.

    That is why Spook asks whether the integration set up first.
    """
    assert (
        "hass.data[DATA_MANAGER] = backup_manager\n"
        "    await backup_manager.async_setup()"
    ) in _core("components/backup/__init__.py")
    assert "DATA_MANAGER: HassKey[BackupManager] = HassKey(DOMAIN)\n" in _core(
        "components/backup/const.py"
    )


async def test_home_assistant_raises_without_a_manager(hass: HomeAssistant) -> None:
    """Test asking for the manager without the integration raises."""
    with pytest.raises(HomeAssistantError):
        async_get_manager(hass)


def test_the_values_spook_compares_by() -> None:
    """Test the states and recurrences Spook spells out are Home Assistant's."""
    assert BackupManagerState.IDLE == "idle"
    assert {recurrence.value for recurrence in ScheduleRecurrence} == {
        "never",
        "daily",
        "custom_days",
    }


# Automatic backups are on.


async def test_a_new_home_has_no_automatic_backup(hass: HomeAssistant) -> None:
    """Test the backup integration starts with nothing scheduled and nowhere to go.

    The three that judge the automatic backup have nothing to look at: they
    do not fail along with it.
    """
    await _set_up_backup(hass)

    assert _read(hass) == {AUTOMATIC_BACKUP_ON: FAILED} | dict.fromkeys(
        JUDGING, NOTHING_TO_LOOK_AT
    )


async def test_automatic_backups_are_on(hass: HomeAssistant) -> None:
    """Test a daily schedule with a location is on."""
    manager = await _set_up_backup(hass)
    _schedule(manager)

    assert _read(hass)[AUTOMATIC_BACKUP_ON] == PASSED


@pytest.mark.parametrize(
    ("recurrence", "days", "agent_ids", "reading"),
    [
        (ScheduleRecurrence.NEVER, (), ("backup.local",), FAILED),
        (ScheduleRecurrence.DAILY, (), (), FAILED),
        (ScheduleRecurrence.CUSTOM_DAYS, (), ("backup.local",), FAILED),
        (ScheduleRecurrence.CUSTOM_DAYS, ("mon", "thu"), ("backup.local",), PASSED),
        (ScheduleRecurrence.DAILY, (), ("backup.local",), PASSED),
    ],
)
async def test_automatic_backups_are_on_with_a_schedule_and_a_location(  # pylint: disable=too-many-arguments,too-many-positional-arguments
    hass: HomeAssistant,
    recurrence: ScheduleRecurrence,
    days: tuple[str, ...],
    agent_ids: tuple[str, ...],
    reading: Reading,
) -> None:
    """Test a schedule that runs nothing, or goes nowhere, is not on."""
    manager = await _set_up_backup(hass)
    _schedule(manager, recurrence, days=days, agent_ids=agent_ids)

    assert _read(hass)[AUTOMATIC_BACKUP_ON] == reading


@pytest.mark.parametrize(
    "recurrence", [ScheduleRecurrence.NEVER, ScheduleRecurrence.CUSTOM_DAYS]
)
async def test_an_automation_makes_the_automatic_backup(
    hass: HomeAssistant, recurrence: ScheduleRecurrence
) -> None:
    """Test backups made without a schedule are on, until they stop coming.

    A week, plus the day a backup can be late. Once none came for longer, it
    is off, and that alone: the other three have nothing to look at.
    """
    manager = await _set_up_backup(hass)
    _schedule(manager, recurrence)

    _completed(manager, timedelta(days=8, minutes=-1))
    assert _read(hass) == dict.fromkeys(RECOVERABLE, PASSED)

    _completed(manager, timedelta(days=8, minutes=1))
    assert _read(hass) == {AUTOMATIC_BACKUP_ON: FAILED} | dict.fromkeys(
        JUDGING, NOTHING_TO_LOOK_AT
    )

    async_get_settings(hass).async_set_numbers({BACKUP_LATE_DAYS: 3})
    assert _read(hass)[AUTOMATIC_BACKUP_ON] == PASSED


async def test_an_automation_without_a_location_makes_no_backup(
    hass: HomeAssistant,
) -> None:
    """Test an attempt with nowhere to put the backup does not count."""
    manager = await _set_up_backup(hass)
    _schedule(manager, ScheduleRecurrence.NEVER, agent_ids=())
    _completed(manager, timedelta(hours=1))

    assert _read(hass)[AUTOMATIC_BACKUP_ON] == FAILED


async def test_an_automation_that_keeps_failing_is_on_and_does_not_work(
    hass: HomeAssistant,
) -> None:
    """Test attempts without a schedule that never complete end up overdue."""
    manager = await _set_up_backup(hass)
    _schedule(manager, ScheduleRecurrence.NEVER)
    _completed(manager, timedelta(days=8, minutes=1))
    manager.config.data.last_attempted_automatic_backup = dt_util.now()
    _read(hass)
    _time_passes(hass, SETTLED)

    found = _read(hass)
    assert found[AUTOMATIC_BACKUP_ON] == PASSED
    assert found[AUTOMATIC_BACKUP_WORKS] == FAILED


def test_a_schedule_of_custom_days_without_a_day_runs_nothing() -> None:
    """Test Home Assistant schedules nothing for never, or custom days without one."""
    assert (
        "if self.recurrence is ScheduleRecurrence.NEVER or (\n"
        "            self.recurrence is ScheduleRecurrence.CUSTOM_DAYS and not self.days\n"
        "        ):\n"
        "            self._unschedule_next(manager)\n"
        "            return"
    ) in _core("components/backup/config.py")


# The automatic backup works.


async def test_an_automatic_backup_that_did_not_fail_works(
    hass: HomeAssistant,
) -> None:
    """Test a schedule without a failed issue, and without any backup yet, works."""
    manager = await _set_up_backup(hass)
    _schedule(manager)

    assert _read(hass)[AUTOMATIC_BACKUP_WORKS] == PASSED


async def test_an_automatic_backup_that_failed(hass: HomeAssistant) -> None:
    """Test the issue Home Assistant raises for a failed automatic backup fails it."""
    manager = await _set_up_backup(hass)
    _schedule(manager)
    _not_made(manager)

    assert _read(hass)[AUTOMATIC_BACKUP_WORKS] == FAILED


async def test_an_ignored_failed_automatic_backup(hass: HomeAssistant) -> None:
    """Test a failed automatic backup the user ignored is ignored, not open."""
    manager = await _set_up_backup(hass)
    _schedule(manager)
    _not_made(manager)
    _ignore_the_failed_issue(hass)

    assert _read(hass)[AUTOMATIC_BACKUP_WORKS] == IGNORED


async def test_a_clean_automatic_backup_clears_the_failure(
    hass: HomeAssistant,
) -> None:
    """Test the next clean automatic backup clears the failed issue."""
    manager = await _set_up_backup(hass)
    _schedule(manager)
    _not_made(manager)
    _uploaded(manager)

    assert _read(hass)[AUTOMATIC_BACKUP_WORKS] == PASSED


async def test_a_failure_from_before_the_schedule_was_switched_off(
    hass: HomeAssistant,
) -> None:
    """Test a failed issue left from a schedule that is off now is not judged.

    Only a clean automatic backup clears it, and none comes any more. Right
    after, the attempt could be an automation's: then it did fail.
    """
    manager = await _set_up_backup(hass)
    _schedule(manager)
    _not_made(manager)
    _schedule(manager, ScheduleRecurrence.NEVER)
    assert _read(hass)[AUTOMATIC_BACKUP_WORKS] == FAILED

    manager.config.data.last_attempted_automatic_backup -= timedelta(days=9)
    assert _read(hass)[AUTOMATIC_BACKUP_WORKS] == NOTHING_TO_LOOK_AT


async def test_a_failed_automatic_backup_is_kept_over_a_restart(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """Test the failed issue comes back from a restart by itself."""
    manager = await _set_up_backup(hass)
    _schedule(manager)
    _not_made(manager)
    await restart_the_issue_registry(hass, hass_storage)

    assert _read(hass)[AUTOMATIC_BACKUP_WORKS] == FAILED


async def test_a_failed_automatic_backup_holds_the_home_at_74(
    hass: HomeAssistant,
) -> None:
    """Test a failed automatic backup holds the home at 74, from the reader on."""
    manager = await _set_up_backup(hass)
    _schedule(manager)
    _not_made(manager)

    home = {check.key: PASSED for check in CHECKS} | _read(hass)
    happiness = measure_happiness(home)

    assert happiness.number == CAP_NOT_OKAY
    assert happiness.cap == Cap(CAP_NOT_OKAY, AUTOMATIC_BACKUP_WORKS)


def test_home_assistant_raises_one_issue_for_a_failed_automatic_backup() -> None:
    """Test the failed issue is one, kept over a restart, and cleared in one place.

    What went wrong is in its translation key.
    """
    manager = _core("components/backup/manager.py")
    assert (
        "            DOMAIN,\n"
        '            "automatic_backup_failed",\n'
        "            is_fixable=False,\n"
        "            is_persistent=True,\n"
    ) in manager
    assert (
        manager.count(
            "# No issues to report, clear previous error\n"
            '            ir.async_delete_issue(self.hass, DOMAIN, "automatic_backup_failed")'
        )
        == 1
    )
    assert manager.count("ir.async_delete_issue(") == 1


# Overdue.


@pytest.mark.parametrize(
    ("recurrence", "days", "allowed"),
    [
        (ScheduleRecurrence.DAILY, (), timedelta(days=2)),
        (ScheduleRecurrence.CUSTOM_DAYS, ("mon",), timedelta(days=8)),
    ],
)
async def test_an_overdue_automatic_backup(
    hass: HomeAssistant,
    recurrence: ScheduleRecurrence,
    days: tuple[str, ...],
    allowed: timedelta,
) -> None:
    """Test an automatic backup fails once its last completed is too old.

    Two days on a daily schedule, eight on custom days.
    """
    manager = await _set_up_backup(hass)
    _schedule(manager, recurrence, days=days)
    _read(hass)
    _time_passes(hass, SETTLED)

    _completed(manager, allowed - timedelta(minutes=1))
    assert _read(hass)[AUTOMATIC_BACKUP_WORKS] == PASSED

    _completed(manager, allowed + timedelta(minutes=1))
    assert _read(hass)[AUTOMATIC_BACKUP_WORKS] == FAILED


async def test_custom_days_get_longer_than_daily(hass: HomeAssistant) -> None:
    """Test three days without a backup is overdue for daily, not for custom days."""
    manager = await _set_up_backup(hass)
    _schedule(manager, ScheduleRecurrence.CUSTOM_DAYS, days=("mon",))
    _read(hass)
    _time_passes(hass, SETTLED)
    _completed(manager, timedelta(days=3))

    assert _read(hass)[AUTOMATIC_BACKUP_WORKS] == PASSED


@pytest.mark.parametrize(
    ("recurrence", "days", "allowed"),
    [
        (ScheduleRecurrence.DAILY, (), timedelta(days=4)),
        (ScheduleRecurrence.CUSTOM_DAYS, ("mon",), timedelta(days=10)),
    ],
)
async def test_overdue_after_the_days_late_somebody_set(
    hass: HomeAssistant,
    recurrence: ScheduleRecurrence,
    days: tuple[str, ...],
    allowed: timedelta,
) -> None:
    """Test three days late set lets a backup be three days later than its schedule."""
    async_get_settings(hass).async_set_numbers({BACKUP_LATE_DAYS: 3})
    manager = await _set_up_backup(hass)
    _schedule(manager, recurrence, days=days)
    _read(hass)
    _time_passes(hass, SETTLED)

    _completed(manager, allowed - timedelta(minutes=1))
    assert _read(hass)[AUTOMATIC_BACKUP_WORKS] == PASSED

    _completed(manager, allowed + timedelta(minutes=1))
    assert _read(hass)[AUTOMATIC_BACKUP_WORKS] == FAILED


async def test_overdue_waits_25_hours_after_a_start(hass: HomeAssistant) -> None:
    """Test a backup too old right after a start is not overdue yet.

    The home may have been off at the time of the run: it is caught up at
    the next daily time, up to an hour later.
    """
    manager = await _set_up_backup(hass)
    _schedule(manager)
    _completed(manager, timedelta(days=5))

    assert _read(hass)[AUTOMATIC_BACKUP_WORKS] == PASSED

    _time_passes(hass, SETTLED - timedelta(minutes=1))
    assert _read(hass)[AUTOMATIC_BACKUP_WORKS] == PASSED

    _time_passes(hass, timedelta(minutes=1))
    assert _read(hass)[AUTOMATIC_BACKUP_WORKS] == FAILED


async def test_a_restart_starts_the_25_hours_over(hass: HomeAssistant) -> None:
    """Test a start counts from itself, since the catch up starts over at it."""
    manager = await _set_up_backup(hass)
    _settled(hass, manager)
    _completed(manager, timedelta(days=5))
    hass.data.pop(DATA_SCHEDULE_SEEN)

    assert _read(hass)[AUTOMATIC_BACKUP_WORKS] == PASSED


async def test_a_changed_schedule_waits_25_hours(hass: HomeAssistant) -> None:
    """Test a schedule switched on, or changed, gets its first run first."""
    manager = await _set_up_backup(hass)
    _settled(hass, manager)
    _completed(manager, timedelta(days=30))
    _schedule(manager, agent_ids=("backup.local",))

    assert _read(hass)[AUTOMATIC_BACKUP_WORKS] == PASSED

    _time_passes(hass, SETTLED)
    assert _read(hass)[AUTOMATIC_BACKUP_WORKS] == FAILED


async def test_a_running_backup_is_not_overdue(hass: HomeAssistant) -> None:
    """Test a manager busy with a backup is on its way, not overdue."""
    manager = await _set_up_backup(hass)
    _settled(hass, manager)
    _completed(manager, timedelta(days=5))
    manager.async_on_backup_event(
        CreateBackupEvent(reason=None, stage=None, state=CreateBackupState.IN_PROGRESS)
    )

    assert manager.state is BackupManagerState.CREATE_BACKUP
    assert _read(hass)[AUTOMATIC_BACKUP_WORKS] == PASSED


async def test_no_completed_backup_counts_from_the_first_read(
    hass: HomeAssistant,
) -> None:
    """Test a schedule that never completed a backup counts from Spook's first read.

    Nobody knows when it was made, but it was not after that read. Location
    failures from the start keep it from ever being stamped.
    """
    manager = await _set_up_backup(hass)
    _schedule(manager)
    _read(hass)
    _uploaded(manager, agent_errors={"backup.local": OSError("Disk full")})

    assert manager.config.data.last_completed_automatic_backup is None
    _time_passes(hass, timedelta(days=2) - timedelta(minutes=1))
    assert _read(hass)[AUTOMATIC_BACKUP_WORKS] == PASSED

    _time_passes(hass, timedelta(minutes=2))
    assert _read(hass)[AUTOMATIC_BACKUP_WORKS] == FAILED


async def test_a_schedule_switched_off_and_on_waits_25_hours(
    hass: HomeAssistant,
) -> None:
    """Test a schedule switched on again, as it was, waits for its first run."""
    manager = await _set_up_backup(hass)
    _settled(hass, manager)
    _completed(manager, timedelta(days=30))
    _schedule(manager, ScheduleRecurrence.NEVER)
    _read(hass)
    _schedule(manager)

    assert _read(hass)[AUTOMATIC_BACKUP_WORKS] == PASSED


async def test_overdue_cannot_be_ignored(hass: HomeAssistant) -> None:
    """Test an overdue backup fails, with an ignored failed issue counted."""
    manager = await _set_up_backup(hass)
    _settled(hass, manager)
    _not_made(manager)
    _ignore_the_failed_issue(hass)
    _completed(manager, timedelta(days=5))

    assert _read(hass)[AUTOMATIC_BACKUP_WORKS] == Reading(
        CheckState.FAILED, findings_ignored=1
    )


def test_a_busy_manager_skips_a_run_without_a_trace() -> None:
    """Test the manager refuses before it stamps an attempt, or raises an issue.

    And the schedule only logs it. That is why overdue exists.
    """
    manager = _core("components/backup/manager.py")
    busy = manager.index(
        'raise BackupManagerError(f"Backup manager busy: {self.state}")'
    )
    stamped = manager.index(
        "self.config.data.last_attempted_automatic_backup = dt_util.now()"
    )
    assert busy < stamped

    assert (
        "            except BackupManagerError as err:\n"
        '                LOGGER.error("Error creating backup: %s", err)'
    ) in _core("components/backup/config.py")


def test_a_backup_is_completed_only_when_every_location_took_it() -> None:
    """Test the last completed is stamped only without a location that failed."""
    assert (
        "            if not agent_errors:\n"
        "                if with_automatic_settings:\n"
        "                    # create backup was successful, update\n"
        "                    # last_completed_automatic_backup\n"
        "                    self.config.data.last_completed_automatic_backup = dt_util.now()"
    ) in _core("components/backup/manager.py")


def test_a_missed_run_is_caught_up_at_the_next_daily_time() -> None:
    """Test a run missed is caught up once, at the next daily time, with jitter.

    That is where the 25 hours come from: a day, and an hour of jitter.
    """
    config = _core("components/backup/config.py")
    assert (
        "            # schedule a backup at next daily time once\n"
        "            # if we missed the last scheduled backup\n"
    ) in config
    assert "BACKUP_START_TIME_JITTER = 60 * 60\n" in config
    # Home Assistant Core 2027.2 leaves out the part of the hour that passed.
    # That moves the start of the hour, never the end.
    in_one_line = "".join(config.split())
    assert any(
        f"next_time+=timedelta(seconds=random.randint({bounds}))" in in_one_line
        for bounds in (
            "0,BACKUP_START_TIME_JITTER",
            "earliest,max(earliest,BACKUP_START_TIME_JITTER)",
        )
    )


# It reached every location.


async def test_no_automatic_backup_yet_has_no_locations_to_judge(
    hass: HomeAssistant,
) -> None:
    """Test a schedule that never made an automatic backup has nothing to look at."""
    manager = await _set_up_backup(hass)
    _schedule(manager)

    assert _read(hass)[BACKUP_REACHED_EVERY_LOCATION] == NOTHING_TO_LOOK_AT


async def test_a_backup_that_reached_every_location(hass: HomeAssistant) -> None:
    """Test a clean automatic backup reached every location."""
    manager = await _set_up_backup(hass)
    _schedule(manager)
    _uploaded(manager)

    assert _read(hass)[BACKUP_REACHED_EVERY_LOCATION] == PASSED


_AN_APP = {"core_ssh": SimpleNamespace(addon=SimpleNamespace(name="SSH"))}


@pytest.mark.parametrize(
    ("failed", "works"),
    [
        ({"agent_errors": {"backup.local": OSError("Disk full")}}, PASSED),
        ({"unavailable_agents": [CLOUD]}, PASSED),
        (
            {
                "agent_errors": {"backup.local": OSError("Disk full")},
                "addon_errors": _AN_APP,
            },
            FAILED,
        ),
    ],
    ids=["failed", "not_there", "with_an_app"],
)
async def test_a_backup_that_missed_a_location(
    hass: HomeAssistant, failed: dict[str, Any], works: Reading
) -> None:
    """Test a location that failed, or was not there, did not get the backup.

    One fault counts once: a location missed is the location check's alone.
    A location and an app left out are two faults, one for each check.
    """
    manager = await _set_up_backup(hass)
    _schedule(manager)
    _uploaded(manager, **failed)

    reading = _read(hass)
    assert reading[BACKUP_REACHED_EVERY_LOCATION] == FAILED
    assert reading[AUTOMATIC_BACKUP_WORKS] == works


async def test_a_location_that_keeps_failing_ends_up_overdue(
    hass: HomeAssistant,
) -> None:
    """Test a backup that never reaches every location is overdue after two days.

    It is never stamped as completed, so it does not stay at the 3 points of
    the location check.
    """
    manager = await _set_up_backup(hass)
    _settled(hass, manager)
    _completed(manager, timedelta(days=3))
    _uploaded(manager, agent_errors={"backup.local": OSError("Disk full")})

    reading = _read(hass)
    assert reading[BACKUP_REACHED_EVERY_LOCATION] == FAILED
    assert reading[AUTOMATIC_BACKUP_WORKS] == FAILED


@pytest.mark.parametrize(
    "failed",
    [
        {"agent_errors": {"backup.local": OSError("Disk full")}},
        {"unavailable_agents": [CLOUD]},
    ],
    ids=["failed", "not_there"],
)
async def test_a_partly_failed_backup_never_scores_below_one_not_made(
    hass: HomeAssistant, failed: dict[str, Any]
) -> None:
    """Test a backup that missed a location costs less than one never made.

    Neither the lens nor the home scores lower, and only the one not made
    holds the home at 74.
    """
    manager = await _set_up_backup(hass)
    _schedule(manager)
    others = {check.key: PASSED for check in CHECKS}

    _uploaded(manager, **failed)
    partly = measure_happiness(others | _read(hass))

    _not_made(manager)
    not_made = measure_happiness(others | _read(hass))

    assert (
        partly.lenses[Lens.RECOVERABLE].score > not_made.lenses[Lens.RECOVERABLE].score
    )
    assert partly.number > not_made.number
    assert partly.cap is None
    assert not_made.cap == Cap(CAP_NOT_OKAY, AUTOMATIC_BACKUP_WORKS)


@pytest.mark.parametrize(
    "failed",
    [
        {"agent_errors": {"backup.local": OSError("Disk full")}},
        {
            "agent_errors": {"backup.local": OSError("Disk full")},
            "folder_errors": {"media": [("error", "Gone")]},
        },
    ],
    ids=["a_location", "a_location_and_a_folder"],
)
async def test_an_overdue_partly_failed_backup_never_scores_below_one_not_made(
    hass: HomeAssistant, failed: dict[str, Any]
) -> None:
    """Test a backup that missed a location, overdue as well, is no worse off."""
    manager = await _set_up_backup(hass)
    _settled(hass, manager)
    _completed(manager, timedelta(days=5))
    others = {check.key: PASSED for check in CHECKS}

    _uploaded(manager, **failed)
    partly = measure_happiness(others | _read(hass))
    assert partly.lenses[Lens.RECOVERABLE].score is not None

    _not_made(manager)
    not_made = measure_happiness(others | _read(hass))

    assert (
        partly.lenses[Lens.RECOVERABLE].score >= not_made.lenses[Lens.RECOVERABLE].score
    )
    assert partly.number >= not_made.number


@pytest.mark.parametrize(
    "failed",
    [
        {
            "addon_errors": {
                "core_ssh": SimpleNamespace(addon=SimpleNamespace(name="SSH"))
            }
        },
        {"folder_errors": {"media": [("error", "Gone")]}},
        {
            "addon_errors": {
                "core_ssh": SimpleNamespace(addon=SimpleNamespace(name="SSH"))
            },
            "folder_errors": {"media": [("error", "Gone")]},
        },
    ],
    ids=["an_app", "a_folder", "both"],
)
async def test_a_backup_that_missed_only_a_part_reached_every_location(
    hass: HomeAssistant, failed: dict[str, Any]
) -> None:
    """Test an app or a folder left out is not a location missed."""
    manager = await _set_up_backup(hass)
    _schedule(manager)
    _uploaded(manager, **failed)

    reading = _read(hass)
    assert reading[BACKUP_REACHED_EVERY_LOCATION] == PASSED
    assert reading[AUTOMATIC_BACKUP_WORKS] == FAILED


async def test_an_ignored_location_missed(hass: HomeAssistant) -> None:
    """Test a location missed that the user ignored is ignored, not open.

    It was never the automatic backup's fault, so that one passes.
    """
    manager = await _set_up_backup(hass)
    _schedule(manager)
    _uploaded(manager, unavailable_agents=[CLOUD])
    _ignore_the_failed_issue(hass)

    reading = _read(hass)
    assert reading[BACKUP_REACHED_EVERY_LOCATION] == IGNORED
    assert reading[AUTOMATIC_BACKUP_WORKS] == PASSED


async def test_a_backup_not_made_reached_no_location(hass: HomeAssistant) -> None:
    """Test a backup that was not made at all is missing from every location."""
    manager = await _set_up_backup(hass)
    _schedule(manager)
    _uploaded(manager, unavailable_agents=[CLOUD])
    _not_made(manager)

    reading = _read(hass)
    assert reading[BACKUP_REACHED_EVERY_LOCATION] == FAILED
    assert reading[AUTOMATIC_BACKUP_WORKS] == FAILED


def test_the_known_backups_do_not_say_which_is_the_newest_automatic_one() -> None:
    """Test what the manager keeps of each backup has no date and no kind.

    So the newest automatic backup cannot be found in it without asking
    every location for its list.
    """
    assert {field.name for field in dataclasses.fields(KnownBackup)} == {
        "backup_id",
        "failed_addons",
        "failed_agent_ids",
        "failed_folders",
    }
    assert "failed_agent_ids=list(chain(agent_errors, unavailable_agents))" in _core(
        "components/backup/manager.py"
    )


def test_home_assistant_names_the_locations_that_failed_in_the_issue() -> None:
    """Test the issue names a location that failed or was not there, or a dash."""
    manager = _core("components/backup/manager.py")
    assert (
        "        failed_agents = unavailable_agents + [\n"
        "            self.backup_agents[agent_id].name for agent_id in agent_errors\n"
        "        ]"
    ) in manager
    assert '"failed_agents": ", ".join(failed_agents) or "-",' in manager


# A copy leaves the machine.


@pytest.mark.parametrize(
    ("agent_ids", "reading"),
    [
        (("backup.local",), FAILED),
        (("hassio.local",), FAILED),
        (("backup.local", "hassio.local"), FAILED),
        (("backup.local", CLOUD), PASSED),
        (("hassio.my_nas",), PASSED),
    ],
)
async def test_a_copy_leaves_the_machine(
    hass: HomeAssistant, agent_ids: tuple[str, ...], reading: Reading
) -> None:
    """Test a backup only on this machine's disk is amiss."""
    manager = await _set_up_backup(hass)
    _schedule(manager, agent_ids=agent_ids)

    assert _read(hass)[BACKUP_LEAVES_MACHINE] == reading


@pytest.mark.parametrize(
    ("uploaded_ago", "reading"),
    [
        (timedelta(hours=1), PASSED),
        (timedelta(days=7, hours=23), PASSED),
        (timedelta(days=8, hours=1), FAILED),
        # A date ahead of the clock says nothing about a recent upload.
        (timedelta(hours=-1), FAILED),
    ],
)
async def test_the_google_drive_backup_app_takes_a_copy_off_this_machine(
    hass: HomeAssistant, uploaded_ago: timedelta, reading: Reading
) -> None:
    """Test a recent backup the app has in Drive counts as a copy elsewhere."""
    manager = await _set_up_backup(hass)
    _schedule(manager, agent_ids=("hassio.local",))
    # The way the app writes it: a state without an entity behind it.
    hass.states.async_set(
        "sensor.backup_state",
        "backed_up",
        {"last_uploaded": (dt_util.utcnow() - uploaded_ago).isoformat()},
    )

    assert _read(hass)[BACKUP_LEAVES_MACHINE] == reading


@pytest.mark.parametrize(
    "attributes",
    [{}, {"last_uploaded": "Never"}, {"last_uploaded": None}],
)
async def test_a_backup_state_without_an_upload_takes_no_copy_elsewhere(
    hass: HomeAssistant, attributes: dict[str, Any]
) -> None:
    """Test the app with nothing in Drive, or a sensor of the same name."""
    manager = await _set_up_backup(hass)
    _schedule(manager, agent_ids=("hassio.local",))
    hass.states.async_set("sensor.backup_state", "waiting", attributes)

    assert _read(hass)[BACKUP_LEAVES_MACHINE] == FAILED


async def test_core_names_its_local_location_this_way(hass: HomeAssistant) -> None:
    """Test the location on Core's own disk is `backup.local`."""
    manager = await _set_up_backup(hass)

    assert set(manager.backup_agents) == {"backup.local"}


def test_the_supervisor_names_its_local_location_this_way() -> None:
    """Test the Supervisor's local storage is `hassio.local`, every other a mount."""
    backup = _core("components/hassio/backup.py")
    assert 'SupervisorBackupAgent(hass, "local", LOCATION_LOCAL_STORAGE)' in backup
    assert "agents.append(SupervisorBackupAgent(hass, mount.name, mount.name))" in (
        backup
    )
    assert "self.name = self.unique_id = name" in backup
    assert 'DOMAIN = "hassio"\n' in _core("components/hassio/const.py")
    assert 'return f"{self.domain}.{self.unique_id}"' in _core(
        "components/backup/agent.py"
    )
