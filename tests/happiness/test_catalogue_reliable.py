"""Tests for how Spook's happiness reads the reliable lens.

Each pins what Home Assistant does, not what the reader does with it: the
states a config entry goes through on a retry, a reload and a restart, the
issues it raises for a login or code that is gone, and which issues a check
with a name reads, so none counts twice.
"""

from __future__ import annotations

from dataclasses import replace
from datetime import timedelta
from typing import TYPE_CHECKING, Any

import pytest
from pytest_homeassistant.common import (
    MockConfigEntry,
    MockModule,
    mock_config_flow,
    mock_integration,
    mock_platform,
)

from homeassistant.config_entries import (
    SIGNAL_CONFIG_ENTRY_CHANGED,
    SOURCE_IGNORE,
    ConfigEntryDisabler,
    ConfigEntryState,
    ConfigFlow,
)
from homeassistant.const import EVENT_HOMEASSISTANT_FINAL_WRITE
from homeassistant.core import CoreState, callback
from homeassistant.exceptions import ConfigEntryError, ConfigEntryNotReady
from homeassistant.helpers import issue_registry as ir
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util

from custom_components.spook.const import DOMAIN
from custom_components.spook.base.core_compat import async_is_issue_hidden
from custom_components.spook.happiness.catalogue import CHECKS_BY_KEY, Lens
from custom_components.spook.happiness.gathering import async_setup_happiness
from custom_components.spook.happiness.lasts import (
    DATA_HAPPINESS_LASTS,
    STORAGE_KEY,
    Lasts,
    async_load_lasts,
    async_remove_lasts,
)
from custom_components.spook.happiness.readings import (
    CheckState,
    Found,
    FoundKind,
    Reading,
)
from custom_components.spook.happiness.sources.claims import CLAIMS, is_claimed
from custom_components.spook.happiness.sources.config_entries import (
    ENTRY_CHECKS,
    async_config_entry_changed,
    async_read_config_entries,
)
from custom_components.spook.happiness.sources.integration_issues import (
    async_read_integration_issues,
)
from custom_components.spook.happiness.sources.issues import async_read_issues
from custom_components.spook.issues.exclusions import async_setup_exclusions
from custom_components.spook.repairs import SpookRepairManager
from custom_components.spook.base.settings import (
    FAILED_INTEGRATIONS_AFTER_MINUTES,
    HAPPINESS_COUNTS_AFTER_HOURS,
    async_get_settings,
)

from .happiness_helpers import (
    StandInRepairManager,
    pass_time,
    raise_issue,
    restart_the_issue_registry,
)

from ..flaky_integration import mock_flaky_integration

if TYPE_CHECKING:
    from collections.abc import Iterator

    from freezegun.api import FrozenDateTimeFactory

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import CALLBACK_TYPE, HomeAssistant

SETUP_FAILED = "integration_setup_failed"
RETRYING = "integration_retrying"
FAILED_UNLOAD = "integration_failed_unload"
NEEDS_REAUTH = "integration_needs_reauth"
MISSING = "integration_missing"
FROM_INTEGRATIONS = "repairs_from_integrations"

# An integration that sets up the way the test tells it to.
FLAKY = "flaky"

# Home Assistant waits ten minutes at most between attempts, so a day of
# retrying is well over a hundred.
MANY_ATTEMPTS = 100

FAILED = Reading(CheckState.FAILED)
PASSED = Reading(CheckState.PASSED)
NOTHING_TO_LOOK_AT = Reading(CheckState.NOTHING_TO_LOOK_AT)


class _Flaky:
    """How the flaky integration sets up, and how often it tried."""

    def __init__(self) -> None:
        """Start out not ready."""
        self.fails_with: Exception | None = ConfigEntryNotReady("Not there yet")
        self.unload_fails_with: Exception | None = None
        self.attempts = 0
        self.lasts: Lasts | None = None
        self.read_while_setting_up: list[dict[str, Reading]] = []

    async def async_setup_entry(self, hass: HomeAssistant, entry: ConfigEntry) -> None:
        """Set up, or fail the way it is told to.

        Reads the home while Home Assistant has the entry setting up, the way
        the gathering can at any moment.
        """
        self.attempts += 1
        assert entry.state is ConfigEntryState.SETUP_IN_PROGRESS
        if self.lasts is not None:
            self.read_while_setting_up.append(_read(hass, self.lasts))

        if self.fails_with is not None:
            raise self.fails_with

    async def async_unload_entry(self, _: HomeAssistant, __: ConfigEntry) -> None:
        """Unload, or fail the way it is told to."""
        if self.unload_fails_with is not None:
            raise self.unload_fails_with


@pytest.fixture(name="flaky")
def fixture_flaky(hass: HomeAssistant) -> Iterator[_Flaky]:
    """Provide an integration that sets up the way the test says."""
    behaviour = _Flaky()
    with mock_flaky_integration(hass, FLAKY, behaviour):
        yield behaviour


def _read(hass: HomeAssistant, lasts: Lasts) -> dict[str, Reading]:
    """Return what the reliable checks found."""
    return async_read_config_entries(hass, lasts) | async_read_integration_issues(
        async_read_issues(hass)
    )


def _follow_entries(hass: HomeAssistant, lasts: Lasts) -> CALLBACK_TYPE:
    """Settle the timers on every entry change, the way the gathering does."""

    @callback
    def _changed(change: Any, entry: ConfigEntry) -> None:
        async_config_entry_changed(hass, lasts, change, entry)

    return async_dispatcher_connect(hass, SIGNAL_CONFIG_ENTRY_CHANGED, _changed)


async def _flaky_entry(hass: HomeAssistant, **kwargs: Any) -> MockConfigEntry:
    """Add an entry of the flaky integration, and set it up."""
    entry = MockConfigEntry(domain=FLAKY, **kwargs)
    entry.add_to_hass(hass)
    await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    return entry


async def _pass_hours(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, hours: float
) -> None:
    """Let hours pass in steps, so every retry Home Assistant plans runs."""
    for _ in range(round(hours * 6)):
        await pass_time(hass, freezer, timedelta(minutes=10))


async def _write_down(hass: HomeAssistant) -> None:
    """Have every store write what it is waiting to write, as on a stop."""
    hass.bus.async_fire(EVENT_HOMEASSISTANT_FINAL_WRITE)
    await hass.async_block_till_done()


def test_every_reliable_check_of_the_catalogue_is_read() -> None:
    """Test the readers cover the reliable checks they are for, in the lens."""
    read = {check.key for check in ENTRY_CHECKS} | {
        NEEDS_REAUTH,
        MISSING,
        FROM_INTEGRATIONS,
    }

    assert read == {
        SETUP_FAILED,
        RETRYING,
        FAILED_UNLOAD,
        NEEDS_REAUTH,
        MISSING,
        FROM_INTEGRATIONS,
    }
    assert all(CHECKS_BY_KEY[key].lens is Lens.RELIABLE for key in read)


def test_every_claim_is_a_check_of_the_catalogue() -> None:
    """Test nothing claims an issue for a check that does not exist."""
    assert set(CLAIMS) <= set(CHECKS_BY_KEY)


async def test_no_entries_is_nothing_to_look_at(hass: HomeAssistant) -> None:
    """Test a home without config entries has none to judge."""
    readings = _read(hass, Lasts(hass))

    for check in ENTRY_CHECKS:
        assert readings[check.key] == NOTHING_TO_LOOK_AT


async def test_a_disabled_entry_does_not_fail(
    hass: HomeAssistant, flaky: _Flaky
) -> None:
    """Test Home Assistant never sets up a disabled entry, it stays not loaded.

    So there is nothing to judge, not a pass.
    """
    flaky.fails_with = ConfigEntryError("Broken")
    entry = await _flaky_entry(hass, disabled_by=ConfigEntryDisabler.USER)

    assert entry.state is ConfigEntryState.NOT_LOADED
    assert flaky.attempts == 0
    readings = _read(hass, Lasts(hass))
    for check in ENTRY_CHECKS:
        assert readings[check.key] == NOTHING_TO_LOOK_AT


async def test_an_ignored_entry_does_not_fail(
    hass: HomeAssistant, flaky: _Flaky
) -> None:
    """Test Home Assistant never sets up an ignored discovery either."""
    flaky.fails_with = ConfigEntryError("Broken")
    entry = await _flaky_entry(hass, source=SOURCE_IGNORE)

    assert entry.state is ConfigEntryState.NOT_LOADED
    assert flaky.attempts == 0
    readings = _read(hass, Lasts(hass))
    for check in ENTRY_CHECKS:
        assert readings[check.key] == NOTHING_TO_LOOK_AT


async def test_a_loaded_entry_passes(hass: HomeAssistant, flaky: _Flaky) -> None:
    """Test an integration that set up passes every check."""
    flaky.fails_with = None
    entry = await _flaky_entry(hass)

    assert entry.state is ConfigEntryState.LOADED
    readings = _read(hass, Lasts(hass))
    for check in ENTRY_CHECKS:
        assert readings[check.key] == PASSED


@pytest.mark.parametrize(
    "fails_with",
    [ConfigEntryError("Broken"), RuntimeError("Oops")],
    ids=["said it failed", "raised"],
)
async def test_setup_failed_after_a_quarter_of_an_hour(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    flaky: _Flaky,
    fails_with: Exception,
) -> None:
    """Test a setup error counts once it has been there for 15 minutes."""
    flaky.fails_with = fails_with
    entry = await _flaky_entry(hass)
    lasts = Lasts(hass)

    assert entry.state is ConfigEntryState.SETUP_ERROR
    assert _read(hass, lasts)[SETUP_FAILED] == PASSED

    await pass_time(hass, freezer, timedelta(minutes=14))
    assert _read(hass, lasts)[SETUP_FAILED] == PASSED

    await pass_time(hass, freezer, timedelta(minutes=1))
    readings = _read(hass, lasts)
    assert readings[SETUP_FAILED] == FAILED
    assert readings[RETRYING] == PASSED
    assert readings[FAILED_UNLOAD] == PASSED


async def test_setup_failed_after_the_minutes_somebody_set(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, flaky: _Flaky
) -> None:
    """Test a setup error counts after the minutes set, not a quarter of an hour."""
    async_get_settings(hass).async_set_numbers({FAILED_INTEGRATIONS_AFTER_MINUTES: 45})
    flaky.fails_with = ConfigEntryError("Broken")
    entry = await _flaky_entry(hass)
    lasts = Lasts(hass)

    assert entry.state is ConfigEntryState.SETUP_ERROR
    assert _read(hass, lasts)[SETUP_FAILED] == PASSED

    await pass_time(hass, freezer, timedelta(minutes=44))
    assert _read(hass, lasts)[SETUP_FAILED] == PASSED

    await pass_time(hass, freezer, timedelta(minutes=1))
    assert _read(hass, lasts)[SETUP_FAILED] == FAILED


async def test_a_migration_error_is_setup_failed(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, flaky: _Flaky
) -> None:
    """Test an entry from a newer version of the integration fails to migrate."""
    flaky.fails_with = None
    entry = await _flaky_entry(hass, version=2)
    lasts = Lasts(hass)

    assert entry.state is ConfigEntryState.MIGRATION_ERROR
    assert flaky.attempts == 0

    _read(hass, lasts)
    await pass_time(hass, freezer, timedelta(minutes=15))
    assert _read(hass, lasts)[SETUP_FAILED] == FAILED


async def test_retrying_counts_after_a_day_of_attempts(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, flaky: _Flaky
) -> None:
    """Test an entry that keeps retrying counts after 24 hours, not before.

    Home Assistant tries again on its own, and every attempt passes through
    setting up. Read in the middle of one, the timer must not start over.
    """
    lasts = flaky.lasts = Lasts(hass)
    _follow_entries(hass, lasts)
    entry = await _flaky_entry(hass)

    assert entry.state is ConfigEntryState.SETUP_RETRY
    assert _read(hass, lasts)[RETRYING] == PASSED

    await _pass_hours(hass, freezer, 23.5)
    assert entry.state is ConfigEntryState.SETUP_RETRY
    assert _read(hass, lasts)[RETRYING] == PASSED
    assert flaky.attempts > MANY_ATTEMPTS
    assert all(reading[RETRYING] == PASSED for reading in flaky.read_while_setting_up)

    await _pass_hours(hass, freezer, 0.5)
    readings = _read(hass, lasts)
    assert readings[RETRYING] == FAILED
    assert readings[SETUP_FAILED] == PASSED

    # In the middle of an attempt it does not count, and after it does again
    # at once: the timer was kept.
    flaky.read_while_setting_up.clear()
    await _pass_hours(hass, freezer, 0.5)
    assert flaky.read_while_setting_up
    assert all(reading[RETRYING] == PASSED for reading in flaky.read_while_setting_up)
    assert _read(hass, lasts)[RETRYING] == FAILED


async def test_retrying_shows_with_the_card_and_says_when_it_counts(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, flaky: _Flaky
) -> None:
    """Test an entry that keeps retrying shows when the card shows it.

    After the quarter of an hour of the failed integrations card, not before:
    one that loads after a slow start is no finding. From then on it says it
    counts a day after it was first seen.
    """
    lasts = flaky.lasts = Lasts(hass)
    _follow_entries(hass, lasts)
    entry = await _flaky_entry(hass)
    counts_at = dt_util.utcnow() + timedelta(days=1)

    await pass_time(hass, freezer, timedelta(minutes=14))
    assert entry.state is ConfigEntryState.SETUP_RETRY
    assert not _read(hass, lasts)[RETRYING].waiting

    assert not _read(hass, lasts)[RETRYING].found

    await pass_time(hass, freezer, timedelta(minutes=1))
    reading = _read(hass, lasts)[RETRYING]
    assert reading.waiting == (counts_at,)
    first_seen = counts_at - timedelta(days=1)
    waits = Found(
        FoundKind.CONFIG_ENTRY, entry.entry_id, counts=False, first_seen=first_seen
    )
    assert reading.found == (waits,)

    await _pass_hours(hass, freezer, 24)
    readings = _read(hass, lasts)
    assert readings[RETRYING] == FAILED
    assert not readings[RETRYING].waiting
    assert readings[RETRYING].found == (replace(waits, counts=True),)


async def test_retrying_stays_shown_while_it_tries_again(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, flaky: _Flaky
) -> None:
    """Test a read during the next attempt keeps the entry that keeps retrying.

    It is setting up then, not retrying, and keeps its first sighting. The
    card keeps its row too.
    """
    lasts = flaky.lasts = Lasts(hass)
    _follow_entries(hass, lasts)
    await _flaky_entry(hass)
    counts_at = dt_util.utcnow() + timedelta(days=1)
    await pass_time(hass, freezer, timedelta(minutes=15))
    flaky.read_while_setting_up.clear()

    await _pass_hours(hass, freezer, 1)

    assert flaky.read_while_setting_up
    for readings in flaky.read_while_setting_up:
        assert readings[RETRYING].waiting == (counts_at,)


async def test_a_retry_that_then_did_not_load_is_no_retry_waiting(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, flaky: _Flaky
) -> None:
    """Test an entry that kept retrying, and then did not load, waits no more.

    Not loaded is a state every entry passes through, so it keeps its first
    sighting. Its integration did not load though: that is a failure to set
    up now, not a retry in progress.
    """
    lasts = flaky.lasts = Lasts(hass)
    _follow_entries(hass, lasts)
    entry = await _flaky_entry(hass)
    await pass_time(hass, freezer, timedelta(minutes=15))
    assert _read(hass, lasts)[RETRYING].waiting

    await hass.config_entries.async_unload(entry.entry_id)
    hass.config.components.remove(FLAKY)

    assert entry.state is ConfigEntryState.NOT_LOADED
    assert not _read(hass, lasts)[RETRYING].waiting


async def test_retrying_counts_after_the_hours_somebody_set(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, flaky: _Flaky
) -> None:
    """Test an entry that keeps retrying counts after the hours set."""
    async_get_settings(hass).async_set_numbers({HAPPINESS_COUNTS_AFTER_HOURS: 2})
    lasts = flaky.lasts = Lasts(hass)
    _follow_entries(hass, lasts)
    entry = await _flaky_entry(hass)

    await _pass_hours(hass, freezer, 1.5)
    assert entry.state is ConfigEntryState.SETUP_RETRY
    assert _read(hass, lasts)[RETRYING] == PASSED

    await _pass_hours(hass, freezer, 0.5)
    assert _read(hass, lasts)[RETRYING] == FAILED


@pytest.mark.usefixtures("flaky")
async def test_a_reload_does_not_start_retrying_over(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a reload of a retrying entry passes through, and keeps the timer."""
    lasts = Lasts(hass)
    _follow_entries(hass, lasts)
    entry = await _flaky_entry(hass)
    _read(hass, lasts)

    await _pass_hours(hass, freezer, 12)
    seen: list[ConfigEntryState] = []

    @callback
    def _seen(_: Any, changed: ConfigEntry) -> None:
        seen.append(changed.state)

    async_dispatcher_connect(hass, SIGNAL_CONFIG_ENTRY_CHANGED, _seen)
    await hass.config_entries.async_reload(entry.entry_id)
    await hass.async_block_till_done()

    assert seen == [
        ConfigEntryState.NOT_LOADED,
        ConfigEntryState.SETUP_IN_PROGRESS,
        ConfigEntryState.SETUP_RETRY,
    ]
    assert _read(hass, lasts)[RETRYING] == PASSED

    await _pass_hours(hass, freezer, 12)
    assert _read(hass, lasts)[RETRYING] == FAILED


async def test_loaded_starts_retrying_over(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, flaky: _Flaky
) -> None:
    """Test an entry that loaded in between is a new finding when it fails again."""
    lasts = Lasts(hass)
    _follow_entries(hass, lasts)
    entry = await _flaky_entry(hass)
    _read(hass, lasts)
    await _pass_hours(hass, freezer, 12)

    # It loads on the next attempt, and fails again on a reload right after,
    # before anything read the home.
    flaky.fails_with = None
    await _pass_hours(hass, freezer, 0.5)
    assert entry.state is ConfigEntryState.LOADED

    flaky.fails_with = ConfigEntryNotReady("Gone again")
    await hass.config_entries.async_reload(entry.entry_id)
    await hass.async_block_till_done()
    assert entry.state is ConfigEntryState.SETUP_RETRY

    await _pass_hours(hass, freezer, 12)
    assert _read(hass, lasts)[RETRYING] == PASSED

    await _pass_hours(hass, freezer, 12)
    assert _read(hass, lasts)[RETRYING] == FAILED


async def test_a_setup_error_after_retrying_is_another_finding(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, flaky: _Flaky
) -> None:
    """Test failing in another way starts over, both ways round."""
    lasts = Lasts(hass)
    _follow_entries(hass, lasts)
    flaky.fails_with = ConfigEntryError("Broken")
    entry = await _flaky_entry(hass)
    _read(hass, lasts)
    await pass_time(hass, freezer, timedelta(minutes=10))

    # Retrying for a moment, then the same setup error as before.
    flaky.fails_with = ConfigEntryNotReady("Not there yet")
    await hass.config_entries.async_reload(entry.entry_id)
    await hass.async_block_till_done()
    assert entry.state is ConfigEntryState.SETUP_RETRY

    flaky.fails_with = ConfigEntryError("Broken")
    await hass.config_entries.async_reload(entry.entry_id)
    await hass.async_block_till_done()
    assert entry.state is ConfigEntryState.SETUP_ERROR

    await pass_time(hass, freezer, timedelta(minutes=10))
    assert _read(hass, lasts)[SETUP_FAILED] == PASSED

    await pass_time(hass, freezer, timedelta(minutes=5))
    assert _read(hass, lasts)[SETUP_FAILED] == FAILED


async def test_a_reload_of_a_failed_entry_reads_the_same_after(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, flaky: _Flaky
) -> None:
    """Test a reload that fails the same way leaves the check where it was."""
    lasts = Lasts(hass)
    _follow_entries(hass, lasts)
    flaky.fails_with = ConfigEntryError("Broken")
    entry = await _flaky_entry(hass)
    _read(hass, lasts)
    await pass_time(hass, freezer, timedelta(minutes=15))
    before = _read(hass, lasts)
    assert before[SETUP_FAILED] == FAILED

    assert not await hass.config_entries.async_reload(entry.entry_id)
    await hass.async_block_till_done()

    assert entry.state is ConfigEntryState.SETUP_ERROR
    assert _read(hass, lasts) == before


async def test_a_reload_of_a_loaded_entry_reads_the_same_after(
    hass: HomeAssistant, flaky: _Flaky
) -> None:
    """Test a loaded entry is loaded again after a reload, and still passes."""
    lasts = Lasts(hass)
    _follow_entries(hass, lasts)
    flaky.fails_with = None
    entry = await _flaky_entry(hass)
    before = _read(hass, lasts)

    assert await hass.config_entries.async_reload(entry.entry_id)
    await hass.async_block_till_done()

    assert entry.state is ConfigEntryState.LOADED
    assert _read(hass, lasts) == before


@pytest.mark.usefixtures("flaky")
async def test_a_restart_keeps_how_long_it_retried(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_storage: dict[str, Any],
) -> None:
    """Test the first sighting is written down, and read back at a start.

    A restart sets the entry up from not loaded again, which is passing
    through.
    """
    lasts = await async_load_lasts(hass)
    stop_following = _follow_entries(hass, lasts)
    entry = await _flaky_entry(hass)
    _read(hass, lasts)
    await _pass_hours(hass, freezer, 12)
    await _write_down(hass)
    stop_following()

    assert set(hass_storage[STORAGE_KEY]["data"][RETRYING]) == {entry.entry_id}

    # A new run: what is in memory is gone, the entry starts over not loaded.
    del hass.data[DATA_HAPPINESS_LASTS]
    restarted = await async_load_lasts(hass)
    assert restarted is not lasts
    _follow_entries(hass, restarted)
    await hass.config_entries.async_unload(entry.entry_id)
    await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    assert entry.state is ConfigEntryState.SETUP_RETRY

    await _pass_hours(hass, freezer, 11.5)
    assert _read(hass, restarted)[RETRYING] == PASSED

    await _pass_hours(hass, freezer, 0.5)
    assert _read(hass, restarted)[RETRYING] == FAILED


async def test_an_entry_loaded_before_spook_starts_over(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    flaky: _Flaky,
    hass_storage: dict[str, Any],
) -> None:
    """Test a timer from before a restart goes, for an entry that loaded since.

    Spook sets up while the other entries do, so one can be loaded before
    the gathering listens, and never send it a change again.
    """
    flaky.fails_with = None
    entry = await _flaky_entry(hass)
    assert entry.state is ConfigEntryState.LOADED

    hass_storage[STORAGE_KEY] = {
        "version": 1,
        "key": STORAGE_KEY,
        "data": {RETRYING: {entry.entry_id: "2026-01-01T00:00:00+00:00"}},
    }
    stop = await async_setup_happiness(hass, StandInRepairManager(hass))
    lasts = hass.data[DATA_HAPPINESS_LASTS]

    flaky.fails_with = ConfigEntryNotReady("Gone again")
    await hass.config_entries.async_reload(entry.entry_id)
    await hass.async_block_till_done()
    assert entry.state is ConfigEntryState.SETUP_RETRY

    await _pass_hours(hass, freezer, 1)
    assert _read(hass, lasts)[RETRYING] == PASSED

    stop()


@pytest.mark.usefixtures("flaky")
async def test_an_entry_that_is_gone_is_forgotten(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_storage: dict[str, Any],
) -> None:
    """Test removing an entry takes its timer along, on disk too."""
    lasts = await async_load_lasts(hass)
    _follow_entries(hass, lasts)
    entry = await _flaky_entry(hass)
    _read(hass, lasts)
    await _pass_hours(hass, freezer, 1)

    await hass.config_entries.async_remove(entry.entry_id)
    await hass.async_block_till_done()
    await _write_down(hass)

    assert _read(hass, lasts)[RETRYING] == NOTHING_TO_LOOK_AT
    assert hass_storage[STORAGE_KEY]["data"] == {}


@pytest.mark.usefixtures("flaky")
async def test_a_disabled_entry_is_forgotten(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test disabling settles the finding: enabled again, it starts over.

    Home Assistant unloads an entry it disables, to not loaded.
    """
    lasts = Lasts(hass)
    _follow_entries(hass, lasts)
    entry = await _flaky_entry(hass)
    _read(hass, lasts)
    await _pass_hours(hass, freezer, 12)

    await hass.config_entries.async_set_disabled_by(
        entry.entry_id, ConfigEntryDisabler.USER
    )
    await hass.async_block_till_done()
    assert entry.state is ConfigEntryState.NOT_LOADED
    assert _read(hass, lasts)[RETRYING] == NOTHING_TO_LOOK_AT

    await hass.config_entries.async_set_disabled_by(entry.entry_id, None)
    await hass.async_block_till_done()
    assert entry.state is ConfigEntryState.SETUP_RETRY

    await _pass_hours(hass, freezer, 12)
    assert _read(hass, lasts)[RETRYING] == PASSED


async def test_a_skipped_entry_is_not_looked_at(
    hass: HomeAssistant, flaky: _Flaky
) -> None:
    """Test an entry on Spook's skip list is left out of every check, until it is off.

    With only that entry, there is nothing to look at.
    """
    await async_setup_exclusions(hass, SpookRepairManager(hass))
    flaky.fails_with = None
    flaky.unload_fails_with = RuntimeError("Stuck")
    entry = await _flaky_entry(hass)
    assert not await hass.config_entries.async_unload(entry.entry_id)
    assert entry.state is ConfigEntryState.FAILED_UNLOAD
    settings = async_get_settings(hass)
    lasts = Lasts(hass)

    settings.async_add_exclusion("config_entry", entry.entry_id)
    await hass.async_block_till_done()
    readings = _read(hass, lasts)
    for check in ENTRY_CHECKS:
        assert readings[check.key] == NOTHING_TO_LOOK_AT

    settings.async_remove_exclusion("config_entry", entry.entry_id)
    await hass.async_block_till_done()
    assert _read(hass, lasts)[FAILED_UNLOAD] == FAILED


async def test_a_skipped_retry_keeps_its_timer(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, flaky: _Flaky
) -> None:
    """Test a skipped entry that keeps retrying counts at once when taken off.

    Like a TV box that is off most of the day. Spook still sees it in
    trouble, it only does not count it.
    """
    await async_setup_exclusions(hass, SpookRepairManager(hass))
    lasts = Lasts(hass)
    _follow_entries(hass, lasts)
    settings = async_get_settings(hass)
    skipped = await _flaky_entry(hass)
    settings.async_add_exclusion("config_entry", skipped.entry_id)
    await hass.async_block_till_done()

    assert skipped.state is ConfigEntryState.SETUP_RETRY
    assert _read(hass, lasts)[RETRYING] == NOTHING_TO_LOOK_AT

    await _pass_hours(hass, freezer, 24)
    assert skipped.state is ConfigEntryState.SETUP_RETRY
    assert flaky.attempts > MANY_ATTEMPTS
    assert _read(hass, lasts)[RETRYING] == NOTHING_TO_LOOK_AT

    settings.async_remove_exclusion("config_entry", skipped.entry_id)
    await hass.async_block_till_done()
    assert _read(hass, lasts)[RETRYING] == FAILED


async def test_a_failed_unload_counts_at_once(
    hass: HomeAssistant, flaky: _Flaky
) -> None:
    """Test an unload that raised fails the check, with no wait."""
    flaky.fails_with = None
    flaky.unload_fails_with = RuntimeError("Stuck")
    entry = await _flaky_entry(hass)

    assert not await hass.config_entries.async_unload(entry.entry_id)

    assert entry.state is ConfigEntryState.FAILED_UNLOAD
    readings = _read(hass, Lasts(hass))
    assert readings[FAILED_UNLOAD] == FAILED
    assert readings[SETUP_FAILED] == PASSED


async def test_an_unload_not_supported_is_a_failed_unload(
    hass: HomeAssistant,
) -> None:
    """Test Home Assistant sets it for an integration that cannot unload."""

    async def async_setup_entry(_: HomeAssistant, __: ConfigEntry) -> None:
        """Set up fine."""

    class _Flow(ConfigFlow, domain="stuck"):
        """A config flow, for the version of its entries."""

    mock_integration(hass, MockModule("stuck", async_setup_entry=async_setup_entry))
    mock_platform(hass, "stuck.config_flow", None)
    with mock_config_flow("stuck", _Flow):
        entry = MockConfigEntry(domain="stuck")
        entry.add_to_hass(hass)
        assert await hass.config_entries.async_setup(entry.entry_id)

        assert not await hass.config_entries.async_unload(entry.entry_id)

    assert entry.state is ConfigEntryState.FAILED_UNLOAD
    assert _read(hass, Lasts(hass))[FAILED_UNLOAD] == FAILED
    # It counts at once, so since when is not kept.
    assert _read(hass, Lasts(hass))[FAILED_UNLOAD].found == (
        Found(FoundKind.CONFIG_ENTRY, entry.entry_id),
    )


async def test_needs_reauth(hass: HomeAssistant, flaky: _Flaky) -> None:
    """Test a login asked for raises Home Assistant's issue, and fails the check.

    Also for an entry that is loaded: that is why the issue is read, not the
    entry state.
    """
    flaky.fails_with = None
    entry = await _flaky_entry(hass)
    lasts = Lasts(hass)
    assert _read(hass, lasts)[NEEDS_REAUTH] == PASSED

    entry.async_start_reauth(hass)
    await hass.async_block_till_done()

    issue = ir.async_get(hass).async_get_issue(
        "homeassistant", f"config_entry_reauth_{FLAKY}_{entry.entry_id}"
    )
    assert issue is not None
    assert issue.severity is ir.IssueSeverity.ERROR
    assert entry.state is ConfigEntryState.LOADED
    readings = _read(hass, lasts)
    assert readings[NEEDS_REAUTH] == FAILED
    assert readings[NEEDS_REAUTH].found == (
        Found(FoundKind.CONFIG_ENTRY, entry.entry_id, first_seen=issue.created),
    )
    assert readings[FROM_INTEGRATIONS] == PASSED


async def test_an_ignored_reauth_is_not_open(
    hass: HomeAssistant, flaky: _Flaky
) -> None:
    """Test ignoring the login issue keeps it out of the sum, not passed."""
    flaky.fails_with = None
    entry = await _flaky_entry(hass)
    entry.async_start_reauth(hass)
    await hass.async_block_till_done()

    ir.async_ignore_issue(
        hass,
        "homeassistant",
        f"config_entry_reauth_{FLAKY}_{entry.entry_id}",
        ignore=True,
    )

    reading = _read(hass, Lasts(hass))[NEEDS_REAUTH]
    assert reading == Reading(CheckState.IGNORED, findings_ignored=1)
    assert not reading.found


async def test_a_reauth_from_before_a_restart_is_not_open(
    hass: HomeAssistant, flaky: _Flaky, hass_storage: dict[str, Any]
) -> None:
    """Test the login issue is not persistent: inactive until asked again."""
    flaky.fails_with = None
    entry = await _flaky_entry(hass)
    entry.async_start_reauth(hass)
    await hass.async_block_till_done()

    await restart_the_issue_registry(hass, hass_storage)

    issue = ir.async_get(hass).async_get_issue(
        "homeassistant", f"config_entry_reauth_{FLAKY}_{entry.entry_id}"
    )
    assert issue is not None
    assert not issue.active
    assert _read(hass, Lasts(hass))[NEEDS_REAUTH] == PASSED


async def test_a_reauth_of_a_disabled_entry_is_not_open(
    hass: HomeAssistant, flaky: _Flaky
) -> None:
    """Test disabling the entry ends the login it asked for, its issue out of sight.

    Disabling reloads the entry, and a reload aborts its reauth flows
    (`config_entries.py:2694`). Home Assistant Core 2026.12 keeps the issue
    of a disabled entry for when it is enabled again (`:1504-1511`), but
    hidden, as Home Assistant Core 2026.11 hides every issue of one.
    """
    flaky.fails_with = None
    entry = await _flaky_entry(hass)
    entry.async_start_reauth(hass)
    await hass.async_block_till_done()

    await hass.config_entries.async_set_disabled_by(
        entry.entry_id, ConfigEntryDisabler.USER
    )
    await hass.async_block_till_done()

    issue_registry = ir.async_get(hass)
    issue = issue_registry.async_get_issue(
        "homeassistant", f"config_entry_reauth_{FLAKY}_{entry.entry_id}"
    )
    assert issue is None or async_is_issue_hidden(issue_registry, issue)
    assert _read(hass, Lasts(hass))[NEEDS_REAUTH] == PASSED


async def test_integration_missing(hass: HomeAssistant) -> None:
    """Test entries of an integration whose code is gone raise Home Assistant's issue."""
    MockConfigEntry(domain="gone_for_good").add_to_hass(hass)

    assert not await async_setup_component(hass, "gone_for_good", {})

    issue = ir.async_get(hass).async_get_issue(
        "homeassistant", "integration_not_found.gone_for_good"
    )
    assert issue is not None
    assert issue.severity is ir.IssueSeverity.ERROR
    readings = _read(hass, Lasts(hass))
    assert readings[MISSING] == FAILED
    assert readings[FROM_INTEGRATIONS] == PASSED


async def _entry_that_did_not_load(hass: HomeAssistant) -> MockConfigEntry:
    """Add an entry of an integration that does not load at all.

    Like a custom integration that raises on import: Home Assistant leaves
    the entry not loaded, with no reason and no issue.
    """

    async def async_setup(_: HomeAssistant, __: Any) -> bool:
        """Fail to set up the integration itself."""
        return False

    mock_integration(hass, MockModule("did_not_load", async_setup=async_setup))
    entry = MockConfigEntry(domain="did_not_load")
    entry.add_to_hass(hass)
    assert not await hass.config_entries.async_setup(entry.entry_id)
    assert entry.state is ConfigEntryState.NOT_LOADED
    return entry


async def test_an_entry_whose_integration_did_not_load_failed_to_set_up(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test an entry left not loaded by its integration counts as a setup failure.

    After the same quarter of an hour as any other, not as an entry that
    keeps retrying.
    """
    await _entry_that_did_not_load(hass)
    lasts = Lasts(hass)

    assert _read(hass, lasts)[SETUP_FAILED] == PASSED

    await pass_time(hass, freezer, timedelta(minutes=15))
    readings = _read(hass, lasts)
    assert readings[SETUP_FAILED] == FAILED
    assert readings[RETRYING] == PASSED
    assert readings[MISSING] == PASSED


async def test_a_skipped_entry_that_did_not_load_keeps_its_timer(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a skipped entry whose integration did not load counts at once when taken off.

    It changes no state after the start, so only the read ever sees it.
    """
    await async_setup_exclusions(hass, SpookRepairManager(hass))
    entry = await _entry_that_did_not_load(hass)
    settings = async_get_settings(hass)
    settings.async_add_exclusion("config_entry", entry.entry_id)
    await hass.async_block_till_done()
    lasts = Lasts(hass)

    assert _read(hass, lasts)[SETUP_FAILED] == NOTHING_TO_LOOK_AT
    await pass_time(hass, freezer, timedelta(minutes=15))
    assert _read(hass, lasts)[SETUP_FAILED] == NOTHING_TO_LOOK_AT

    settings.async_remove_exclusion("config_entry", entry.entry_id)
    await hass.async_block_till_done()
    assert _read(hass, lasts)[SETUP_FAILED] == FAILED


async def test_an_entry_not_loaded_while_home_assistant_starts_is_passing_through(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test every entry is not loaded while Home Assistant starts, and that is fine."""
    await _entry_that_did_not_load(hass)
    lasts = Lasts(hass)
    hass.set_state(CoreState.starting)

    _read(hass, lasts)
    await pass_time(hass, freezer, timedelta(minutes=15))
    assert _read(hass, lasts)[SETUP_FAILED] == PASSED

    hass.set_state(CoreState.running)


async def test_an_integration_that_is_gone_is_only_missing(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test entries of code that is gone are the missing check's, not a setup failure."""
    MockConfigEntry(domain="gone_for_good").add_to_hass(hass)
    assert not await async_setup_component(hass, "gone_for_good", {})
    lasts = Lasts(hass)

    _read(hass, lasts)
    await pass_time(hass, freezer, timedelta(minutes=15))
    readings = _read(hass, lasts)
    assert readings[MISSING] == FAILED
    assert readings[SETUP_FAILED] == PASSED


async def test_an_integration_gone_before_a_restart_that_is_back_and_broken(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_storage: dict[str, Any],
) -> None:
    """Test the missing issue of an earlier start hides no failure to set up.

    Home Assistant brings that issue back inactive. The code is back now,
    and fails to load.
    """
    ir.async_create_issue(
        hass,
        "homeassistant",
        "integration_not_found.did_not_load",
        is_fixable=True,
        is_persistent=False,
        severity=ir.IssueSeverity.ERROR,
        translation_key="integration_not_found",
    )
    await restart_the_issue_registry(hass, hass_storage)
    issue = ir.async_get(hass).async_get_issue(
        "homeassistant", "integration_not_found.did_not_load"
    )
    assert issue is not None
    assert not issue.active

    await _entry_that_did_not_load(hass)
    lasts = Lasts(hass)

    _read(hass, lasts)
    await pass_time(hass, freezer, timedelta(minutes=15))
    assert _read(hass, lasts)[SETUP_FAILED] == FAILED


async def test_integration_not_missing(hass: HomeAssistant) -> None:
    """Test code that is gone without entries of it is nobody's problem."""
    assert not await async_setup_component(hass, "gone_for_good", {})

    assert _read(hass, Lasts(hass))[MISSING] == PASSED


@pytest.mark.parametrize(
    "severity", [ir.IssueSeverity.ERROR, ir.IssueSeverity.CRITICAL]
)
async def test_a_repair_from_an_integration(
    hass: HomeAssistant, severity: ir.IssueSeverity
) -> None:
    """Test an error or a critical issue nobody named fails the check."""
    raise_issue(hass, "test", "something_broke", severity=severity)

    assert _read(hass, Lasts(hass))[FROM_INTEGRATIONS] == FAILED


async def test_an_action_that_was_not_there_is_a_repair_from_an_integration(
    hass: HomeAssistant,
) -> None:
    """Test the other error of the automation domain lands here, on purpose.

    It is not an automation that did not load, so that check leaves it.
    """
    raise_issue(
        hass,
        "automation",
        "automation.fine_service_not_found_light.on",
        translation_key="service_not_found",
        is_persistent=True,
    )

    assert _read(hass, Lasts(hass))[FROM_INTEGRATIONS] == FAILED


@pytest.mark.parametrize(
    ("domain", "kwargs"),
    [
        ("test", {"severity": ir.IssueSeverity.WARNING}),
        ("test", {"breaks_in_ha_version": "2027.1.0"}),
        (DOMAIN, {}),
        ("kitchen_sink", {}),
    ],
    ids=["a warning", "a deprecation", "Spook's own", "the demo"],
)
async def test_not_a_repair_from_an_integration(
    hass: HomeAssistant, domain: str, kwargs: dict[str, Any]
) -> None:
    """Test what the check leaves out."""
    raise_issue(hass, domain, "not_this_one", **kwargs)

    assert _read(hass, Lasts(hass))[FROM_INTEGRATIONS] == PASSED


async def test_an_ignored_repair_from_an_integration(hass: HomeAssistant) -> None:
    """Test an ignored error leaves the sum."""
    raise_issue(hass, "test", "something_broke")
    ir.async_ignore_issue(hass, "test", "something_broke", ignore=True)

    assert _read(hass, Lasts(hass))[FROM_INTEGRATIONS] == Reading(
        CheckState.IGNORED, findings_ignored=1
    )


# One issue each check with a name reads, the way Home Assistant raises it.
# All raised as errors, so the claim is what keeps each one out.
_CLAIMED: dict[str, tuple[str, str, str | None, ir.IssueSeverity]] = {
    "automations_not_loading": (
        "automation",
        "automation.broken_validation_failed_triggers",
        "validation_failed_triggers",
        ir.IssueSeverity.ERROR,
    ),
    "scripts_not_loading": (
        "script",
        "script.broken_validation_failed_schema",
        "validation_failed_schema",
        ir.IssueSeverity.ERROR,
    ),
    "integration_needs_reauth": (
        "homeassistant",
        "config_entry_reauth_hue_01J000",
        "config_entry_reauth",
        ir.IssueSeverity.ERROR,
    ),
    "integration_missing": (
        "homeassistant",
        "integration_not_found.hue",
        "integration_not_found",
        ir.IssueSeverity.ERROR,
    ),
    "leaked_password": (
        "hassio",
        "3c4d5e6f708192a3b4c5d6e7f8091a2b",
        "issue_addon_pwned",
        ir.IssueSeverity.WARNING,
    ),
    "docker_exposed": (
        "hassio",
        "unhealthy_system_docker_gateway_unprotected",
        "unhealthy_docker_gateway_unprotected",
        ir.IssueSeverity.CRITICAL,
    ),
    "apps_unprotected": (
        "hassio",
        "unsupported_system_apparmor",
        "unsupported_apparmor",
        ir.IssueSeverity.WARNING,
    ),
    "thread_default_passphrase": (
        "otbr",
        "insecure_thread_network_01JOTBR",
        "insecure_thread_network",
        ir.IssueSeverity.WARNING,
    ),
    "outdated_encryption": (
        "http",
        "ssl_profile_outdated",
        "ssl_profile_outdated",
        ir.IssueSeverity.WARNING,
    ),
    "supervisor_unhealthy": (
        "hassio",
        "unhealthy_system_docker",
        "unhealthy_docker",
        ir.IssueSeverity.CRITICAL,
    ),
    "low_disk_space": (
        "hassio",
        "1234abcd",
        "issue_system_free_space",
        ir.IssueSeverity.ERROR,
    ),
    "disk_wearing_out": (
        "hassio",
        "5678abcd",
        "issue_system_disk_lifetime",
        ir.IssueSeverity.ERROR,
    ),
    "app_failed_to_start": (
        "hassio",
        "9abcdef0",
        "issue_addon_boot_fail",
        ir.IssueSeverity.ERROR,
    ),
    "under_voltage": (
        "rpi_power",
        "under_voltage_detected",
        "under_voltage_detected",
        ir.IssueSeverity.CRITICAL,
    ),
    "storage_corruption": (
        "homeassistant",
        "storage_corruption_core.restore_state_2026-11-29T10:00:00",
        "storage_corruption",
        ir.IssueSeverity.CRITICAL,
    ),
    "database": (
        "recorder",
        "maria_db_range_index_regression",
        "maria_db_range_index_regression",
        ir.IssueSeverity.CRITICAL,
    ),
    "deprecated_installation": (
        "homeassistant",
        "deprecated_method",
        "deprecated_method",
        ir.IssueSeverity.WARNING,
    ),
    "time_not_synchronised": (
        "hassio",
        "708192a3b4c5d6e7f8091a2b3c4d5e6f",
        "issue_system_ntp_sync_failed",
        ir.IssueSeverity.WARNING,
    ),
    "automatic_backup_works": (
        "backup",
        "automatic_backup_failed",
        "automatic_backup_failed_create",
        ir.IssueSeverity.ERROR,
    ),
    "unsupported_versions": (
        "hassio",
        "unsupported_system_home_assistant_core_version",
        "unsupported_home_assistant_core_version",
        ir.IssueSeverity.WARNING,
    ),
    "firmware_rejected": (
        "shelly",
        "firmware_unsupported_shellyplus1-a8032ab12345",
        "unsupported_firmware",
        ir.IssueSeverity.ERROR,
    ),
    "restart_waiting": (
        "marketplace",
        "restart_required_hacs_main",
        "restart_required",
        ir.IssueSeverity.ERROR,
    ),
    "reboot_waiting": (
        "hassio",
        "1b2c3d4e5f60718293a4b5c6d7e8f901",
        "issue_system_reboot_required",
        ir.IssueSeverity.WARNING,
    ),
}


def test_every_claim_has_an_issue_to_test() -> None:
    """Test every claim is tested below, so none can go unnoticed."""
    assert set(_CLAIMED) == set(CLAIMS)


@pytest.mark.parametrize("check", sorted(_CLAIMED))
async def test_a_claimed_issue_is_not_a_repair_from_an_integration(
    hass: HomeAssistant, check: str
) -> None:
    """Test an issue a check with a name reads is counted there, not here too."""
    domain, issue_id, translation_key, severity = _CLAIMED[check]
    raise_issue(
        hass, domain, issue_id, translation_key=translation_key, severity=severity
    )
    issue = ir.async_get(hass).async_get_issue(domain, issue_id)
    assert issue is not None

    assert CLAIMS[check](issue)
    assert is_claimed(issue)
    assert _read(hass, Lasts(hass))[FROM_INTEGRATIONS] == PASSED


@pytest.mark.parametrize("check", sorted(_CLAIMED))
async def test_a_claimed_issue_belongs_to_one_check(
    hass: HomeAssistant, check: str
) -> None:
    """Test no issue is claimed by two checks, so none counts twice."""
    domain, issue_id, translation_key, severity = _CLAIMED[check]
    raise_issue(
        hass, domain, issue_id, translation_key=translation_key, severity=severity
    )
    issue = ir.async_get(hass).async_get_issue(domain, issue_id)
    assert issue is not None

    assert {key for key, claim in CLAIMS.items() if claim(issue)} == {check}


async def test_a_database_warning_is_not_the_database_check(
    hass: HomeAssistant,
) -> None:
    """Test only the recorder's critical issues are claimed for the database."""
    raise_issue(
        hass,
        "recorder",
        "database_engine_too_old",
        severity=ir.IssueSeverity.WARNING,
    )
    issue = ir.async_get(hass).async_get_issue("recorder", "database_engine_too_old")
    assert issue is not None

    assert not CLAIMS["database"](issue)


async def test_a_restart_of_something_else_is_not_restart_waiting(
    hass: HomeAssistant,
) -> None:
    """Test the restart claim is the marketplace's, not every same-named key.

    An integration can raise an error that its own device needs a restart,
    and that is a repair from an integration.
    """
    raise_issue(
        hass,
        "hvac_bridge",
        "controller_offline",
        translation_key="restart_required",
        severity=ir.IssueSeverity.ERROR,
    )
    issue = ir.async_get(hass).async_get_issue("hvac_bridge", "controller_offline")
    assert issue is not None

    assert not CLAIMS["restart_waiting"](issue)
    assert _read(hass, Lasts(hass))[FROM_INTEGRATIONS] == FAILED


async def test_lasts_read_back_only_what_makes_sense(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """Test a file edited by hand or from an old backup still sets up.

    What is dropped starts over, which counts a finding later, never sooner.
    """
    hass_storage[STORAGE_KEY] = {
        "version": 1,
        "key": STORAGE_KEY,
        "data": {
            RETRYING: {
                "kept": "2026-11-01T00:00:00+00:00",
                "no_zone": "2026-11-01T00:00:00",
                "not_a_time": "yesterday",
                "not_a_day": "2026-02-30T00:00:00+00:00",
                "not_a_string": 5,
            },
            SETUP_FAILED: ["not", "a", "mapping"],
        },
    }

    lasts = await async_load_lasts(hass)

    assert lasts.async_has_lasted(RETRYING, "kept", timedelta(days=1))
    for finding in ("no_zone", "not_a_time", "not_a_day", "not_a_string"):
        assert not lasts.async_has_lasted(RETRYING, finding, timedelta(days=1))


async def test_lasts_survive_a_store_that_is_not_a_mapping(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """Test a file that holds something else entirely starts from nothing."""
    hass_storage[STORAGE_KEY] = {"version": 1, "key": STORAGE_KEY, "data": ["no"]}

    lasts = await async_load_lasts(hass)

    assert not lasts.async_has_lasted(RETRYING, "any", timedelta(days=1))


async def test_lasts_are_removed_for_good(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """Test removing Spook takes the file, also with a write still waiting."""
    lasts = await async_load_lasts(hass)
    lasts.async_has_lasted(RETRYING, "entry", timedelta(days=1))

    await async_remove_lasts(hass)
    await _write_down(hass)

    assert STORAGE_KEY not in hass_storage
    assert DATA_HAPPINESS_LASTS not in hass.data
