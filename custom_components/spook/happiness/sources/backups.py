"""Spook - Your homie. Whether the home can be brought back from a backup.

Read from what the backup manager holds in memory, and from the issue it
raises. Never from its list of backups: getting that asks every location
for its own, the cloud and the network included
(`components/backup/manager.py:730-743`).
"""

from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Final

from homeassistant.core import callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.util import dt as dt_util
from homeassistant.util.hass_dict import HassKey

from ...base.settings import async_get_settings
from ...const import DOMAIN
from ..readings import CheckState, Reading
from .claims import CLAIMS

if TYPE_CHECKING:
    from datetime import datetime, time

    from homeassistant.components.backup.manager import BackupManager
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import issue_registry as ir

    from .issues import Issues

AUTOMATIC_BACKUP_ON: Final = "automatic_backup_on"
AUTOMATIC_BACKUP_WORKS: Final = "automatic_backup_works"
BACKUP_REACHED_EVERY_LOCATION: Final = "backup_reached_every_location"
BACKUP_LEAVES_MACHINE: Final = "backup_leaves_machine"

BACKUP: Final = "backup"

# By value: importing the backup integration needs its libraries, and those
# are only there once it is set up (`components/backup/manager.py:127-134`,
# `config.py:515-520`).
_IDLE: Final = "idle"
_NEVER: Final = "never"
_DAILY: Final = "daily"
_CUSTOM_DAYS: Final = "custom_days"

# The two locations on the disk of this machine. A location is its domain
# and its own ID (`components/backup/agent.py:36-39`): the one of Core
# (`backup.py:28-33`), and the Supervisor's local storage, next to which every
# other location of the Supervisor is a network mount
# (`components/hassio/backup.py:88-95`).
ON_THIS_MACHINE: Final = frozenset({"backup.local", "hassio.local"})

# The Home Assistant Google Drive Backup app uploads by itself, so Drive is
# not a location Home Assistant knows about. It writes this state, without an
# entity, with the date of the newest backup it has in Drive, or "Never"
# (`backup/ha/haupdater.py` in sabeechen/hassio-google-drive-backup).
_DRIVE_APP_STATE: Final = "sensor.backup_state"
_DRIVE_APP_NEWEST: Final = "last_uploaded"

# The failed issue says what went wrong in its translation key. These two
# name the locations, the second with a dash when none failed
# (`components/backup/manager.py:1587-1625`).
_LOCATIONS_FAILED: Final = "automatic_backup_failed_upload_agents"
_SEVERAL_FAILED: Final = "automatic_backup_failed_agents_addons_folders"
_NOTHING_FAILED: Final = "-"

# A backup that was not made at all (`components/backup/manager.py:1563-1567`).
_NOT_MADE: Final = "automatic_backup_failed_create"

# A run that was missed, by a home that was off at the time, is caught up
# at the next daily time after a start, up to an hour of jitter later
# (`components/backup/config.py:582-600`, `:615-618`, `:37`). The same goes
# for a schedule that just changed. So a schedule is judged once it has run
# as it is for that long in this run of Home Assistant.
_SCHEDULE_SETTLED: Final = timedelta(hours=25)

# The most a schedule leaves between two runs. Custom days are days of the
# week, so a week. Overdue is later than that, by the days somebody set.
# Without a schedule, the widest one Home Assistant has stands in: a week.
_DAILY_GAP: Final = timedelta(days=1)
_CUSTOM_DAYS_GAP: Final = timedelta(days=7)

type _Schedule = tuple[str, tuple[str, ...], time | None, tuple[str, ...]]

# The schedule as it was first read in this run, and since when. Gone with a
# restart, the way the catch up starts over at one. Kept over a reload of
# Spook, which leaves the schedule where it was.
DATA_SCHEDULE_SEEN: HassKey[tuple[_Schedule, datetime]] = HassKey(
    f"{DOMAIN}_happiness_backup_schedule_seen"
)


@callback
def _async_manager(hass: HomeAssistant) -> BackupManager | None:
    """Return the backup manager, or None when it is not there to read.

    The manager is in place before it loaded what it stored, and only set up
    once that is done (`components/backup/__init__.py:112-114`). So set up is
    asked first.
    """
    if BACKUP not in hass.config.components:
        return None

    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components.backup import async_get_manager  # noqa: PLC0415

    # It raises without one (`components/backup/__init__.py:147-156`).
    try:
        return async_get_manager(hass)
    except HomeAssistantError:
        return None


def _has_schedule(manager: BackupManager) -> bool:
    """Return whether Home Assistant itself runs the automatic backup.

    A schedule of never, or of custom days without a day, schedules nothing
    (`components/backup/config.py:543-547`).
    """
    schedule = manager.config.data.schedule
    if schedule.recurrence == _CUSTOM_DAYS:
        return bool(schedule.days)

    return schedule.recurrence != _NEVER


@callback
def _async_is_on(hass: HomeAssistant, manager: BackupManager) -> bool:
    """Return whether something makes the automatic backup.

    Home Assistant's own schedule, or something else that runs it, like an
    automation with the `backup.create_automatic` action. Nothing says that
    one is there but the stamp every attempt leaves, whoever asked for it
    (`components/backup/manager.py:1174-1176`). So the newest attempt has to
    be as recent as a weekly schedule would have it.

    An attempt, not a completed one: one that keeps failing is on and does
    not work, which weighs more than being off.

    Without a location there is nowhere to put one.
    """
    config = manager.config.data
    if not config.create_backup.agent_ids:
        return False

    if _has_schedule(manager):
        return True

    if (attempted := config.last_attempted_automatic_backup) is None:
        return False

    allowed = _CUSTOM_DAYS_GAP + async_get_settings(hass).backup_late
    return dt_util.utcnow() - attempted <= allowed


@callback
def _async_schedule_seen_since(hass: HomeAssistant, manager: BackupManager) -> datetime:
    """Return since when the schedule, as it is now, was read in this run.

    Noted on every read, so a schedule changed between two reads starts
    over at the read that finds it.
    """
    config = manager.config.data
    schedule: _Schedule = (
        config.schedule.recurrence,
        tuple(config.schedule.days),
        config.schedule.time,
        tuple(config.create_backup.agent_ids),
    )

    now = dt_util.utcnow()
    seen = hass.data.get(DATA_SCHEDULE_SEEN)
    if seen is None or seen[0] != schedule:
        seen = hass.data[DATA_SCHEDULE_SEEN] = (schedule, now)

    return seen[1]


@callback
def _async_is_overdue(hass: HomeAssistant, manager: BackupManager) -> bool:
    """Return whether the automatic backup is overdue.

    A busy manager skips a run without a trace: it refuses before the attempt
    is stamped, and before any issue (`components/backup/manager.py:1171-1175`,
    `config.py:602-613`). Only the last completed one tells. That is stamped
    only when no location it was sent to failed; one that was not there does
    not stop it (`manager.py:1349-1357`).

    A location that keeps failing never gets that stamp either, so it ends
    up overdue too. A location that is not there leaves the
    backup completed on the others: that stays the location check's alone.

    A running backup is not overdue, it is on its way. Without any completed
    one, the schedule as Spook first read it in this run stands in: that is
    as late as it can have been made, so it only ever judges later.
    """
    seen_since = _async_schedule_seen_since(hass, manager)
    if dt_util.utcnow() - seen_since < _SCHEDULE_SETTLED:
        return False

    if manager.state != _IDLE:
        return False

    config = manager.config.data
    last_completed = config.last_completed_automatic_backup or seen_since

    gap = _DAILY_GAP if config.schedule.recurrence == _DAILY else _CUSTOM_DAYS_GAP
    return (
        dt_util.utcnow() - last_completed > gap + async_get_settings(hass).backup_late
    )


@callback
def _async_drive_app_has_a_copy(hass: HomeAssistant) -> bool:
    """Return whether the Google Drive Backup app has a recent backup in Drive.

    As recent as a weekly schedule would have it, like an attempt that counts
    as the automatic backup being on. An app that stopped, or can no longer
    reach Drive, leaves a date that ages out.
    """
    if (state := hass.states.get(_DRIVE_APP_STATE)) is None:
        return False

    newest = state.attributes.get(_DRIVE_APP_NEWEST)
    if not isinstance(newest, str):
        return False

    if (uploaded := dt_util.parse_datetime(newest)) is None:
        return False

    allowed = _CUSTOM_DAYS_GAP + async_get_settings(hass).backup_late
    age = dt_util.utcnow() - dt_util.as_utc(uploaded)
    return timedelta(0) <= age <= allowed


def _is_failed_for_a_location(issue: ir.IssueEntry) -> bool:
    """Return whether the failed issue says a location did not get the backup.

    A location that failed or was not there counts alike: Home Assistant
    names both (`components/backup/manager.py:1576-1578`), and puts both in
    the failed locations of the backup (`:1719-1720`).
    """
    if not CLAIMS[AUTOMATIC_BACKUP_WORKS](issue):
        return False

    if issue.translation_key == _LOCATIONS_FAILED:
        return True

    placeholders = issue.translation_placeholders or {}
    return (
        issue.translation_key == _SEVERAL_FAILED
        and placeholders.get("failed_agents", _NOTHING_FAILED) != _NOTHING_FAILED
    )


def _is_failed_for_the_backup(issue: ir.IssueEntry) -> bool:
    """Return whether the failed issue says something else than a location failed.

    One fault counts once. A location that failed only is the location
    check's. A backup not made, or made without an app or a folder, is this
    one's. A location and an app or a folder are two faults, and count for
    both (`components/backup/manager.py:1587-1625`).
    """
    return (
        CLAIMS[AUTOMATIC_BACKUP_WORKS](issue)
        and issue.translation_key != _LOCATIONS_FAILED
    )


def _is_not_made(issue: ir.IssueEntry) -> bool:
    """Return whether the failed issue says no backup was made at all."""
    return CLAIMS[AUTOMATIC_BACKUP_WORKS](issue) and issue.translation_key == _NOT_MADE


def _is_missing_somewhere(issue: ir.IssueEntry) -> bool:
    """Return whether the newest backup is missing from a location.

    A backup not made reached none of them. Counting it here too keeps a
    backup that missed one location from ever scoring below it.
    """
    return _is_failed_for_a_location(issue) or _is_not_made(issue)


@callback
def _async_read_reached_every_location(
    manager: BackupManager, issues: Issues
) -> Reading:
    """Return whether the newest automatic backup reached every location.

    The issue is the only record of it that needs no location asked: it is
    raised again or cleared after every automatic backup
    (`components/backup/manager.py:1209-1210`, `:1313-1314`, `:1360-1362`,
    `:1583-1586`), and kept over a restart (`:1556`). The known backups also
    hold what failed where, but not which of them is the newest automatic
    one: no date, no kind (`:1681-1722`, `:1760-1766`).
    """
    reading = issues.reading(_is_missing_somewhere)
    if reading.state is not CheckState.PASSED:
        return reading

    # Stamped at every attempt (`components/backup/manager.py:1174-1176`).
    if manager.config.data.last_attempted_automatic_backup is None:
        return Reading(CheckState.NOTHING_TO_LOOK_AT)

    return reading


@callback
def async_read_backups(hass: HomeAssistant, issues: Issues) -> dict[str, Reading]:
    """Return whether the home can be brought back, by the key of the check.

    Without the backup integration none of these could look. Any home can
    have it, so none has nothing to look at for lack of it. Without anything
    that makes an automatic backup, the three that judge it have nothing to
    look at: they do not fail along with it. That also leaves out a failed
    issue from long before the schedule was switched off, which stays forever.
    """
    if (manager := _async_manager(hass)) is None:
        return dict.fromkeys(
            (
                AUTOMATIC_BACKUP_ON,
                AUTOMATIC_BACKUP_WORKS,
                BACKUP_REACHED_EVERY_LOCATION,
                BACKUP_LEAVES_MACHINE,
            ),
            Reading(CheckState.COULD_NOT_LOOK),
        )

    if not _async_is_on(hass, manager):
        # Switched on again later, it waits for its first run again.
        hass.data.pop(DATA_SCHEDULE_SEEN, None)
        return {AUTOMATIC_BACKUP_ON: Reading(CheckState.FAILED)} | dict.fromkeys(
            (
                AUTOMATIC_BACKUP_WORKS,
                BACKUP_REACHED_EVERY_LOCATION,
                BACKUP_LEAVES_MACHINE,
            ),
            Reading(CheckState.NOTHING_TO_LOOK_AT),
        )

    # Overdue is a finding nobody can ignore: there is no issue for it.
    works = issues.reading(_is_failed_for_the_backup)
    if _async_is_overdue(hass, manager):
        works = Reading(CheckState.FAILED, findings_ignored=works.findings_ignored)

    on_this_machine = set(manager.config.data.create_backup.agent_ids) <= (
        ON_THIS_MACHINE
    ) and not _async_drive_app_has_a_copy(hass)

    return {
        AUTOMATIC_BACKUP_ON: Reading(CheckState.PASSED),
        AUTOMATIC_BACKUP_WORKS: works,
        BACKUP_REACHED_EVERY_LOCATION: _async_read_reached_every_location(
            manager, issues
        ),
        BACKUP_LEAVES_MACHINE: Reading(
            CheckState.FAILED if on_this_machine else CheckState.PASSED
        ),
    }
