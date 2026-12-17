"""Tests for how Spook's happiness reads the system lens.

Each pins what Home Assistant does, not only what the reader does with it:
the issues the Supervisor, the recorder, the storage helper, the power
supply checker and Home Assistant's own deprecation checks raise, under
which ID and key, how severe, whether they come back from a start, and
when there is nothing to raise them about.

The Supervisor is stood in for the way the up to date tests do. So is the
config entry of the power supply checker: the reader only asks whether it
is loaded.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import TYPE_CHECKING, Any, Final

import pytest

import homeassistant
from homeassistant.config_entries import ConfigEntryDisabler, ConfigEntryState
from homeassistant.core import CoreState
from homeassistant.helpers import issue_registry as ir

from custom_components.spook.happiness.catalogue import (
    CAP_NOT_OKAY,
    CHECKS,
    CHECKS_BY_KEY,
    WEIGHT_AMISS,
    WEIGHT_BROKEN,
    WEIGHT_LOSS,
    WEIGHT_NOTICED,
    Lens,
)
from custom_components.spook.happiness.gathering import async_read_home
from custom_components.spook.happiness.lasts import Lasts
from custom_components.spook.happiness.readings import CheckState, Reading
from custom_components.spook.happiness.sources.issues import async_read_issues
from custom_components.spook.happiness.sources.system import (
    APP_FAILED_TO_START,
    DATABASE,
    DEPRECATED_INSTALLATION,
    DISK_WEARING_OUT,
    LOW_DISK_SPACE,
    RECORDER,
    RPI_POWER,
    STORAGE_CORRUPTION,
    SUPERVISOR_UNHEALTHY,
    TIME_NOT_SYNCHRONISED,
    UNDER_VOLTAGE,
    async_read_system,
)

from ..happiness_helpers import (
    raise_issue,
    restart_the_issue_registry,
    set_up_rules,
    stand_in_entry,
    with_supervisor,
)

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory

    from homeassistant.core import HomeAssistant

CORE = Path(homeassistant.__file__).parent

FAILED = Reading(CheckState.FAILED)
PASSED = Reading(CheckState.PASSED)
IGNORED = Reading(CheckState.IGNORED, findings_ignored=1)
NOTHING_TO_LOOK_AT = Reading(CheckState.NOTHING_TO_LOOK_AT)
COULD_NOT_LOOK = Reading(CheckState.COULD_NOT_LOOK)

SYSTEM = {
    SUPERVISOR_UNHEALTHY,
    LOW_DISK_SPACE,
    STORAGE_CORRUPTION,
    DISK_WEARING_OUT,
    DATABASE,
    UNDER_VOLTAGE,
    APP_FAILED_TO_START,
    DEPRECATED_INSTALLATION,
    TIME_NOT_SYNCHRONISED,
}

# What the Supervisor raises for each of its checks in this lens, the way
# its coordinator raises it: issue ID, translation key, severity. Its own
# issues go under a UUID of the Supervisor's.
_FROM_THE_SUPERVISOR: Final[dict[str, tuple[str, str, ir.IssueSeverity]]] = {
    SUPERVISOR_UNHEALTHY: (
        "unhealthy_system_docker",
        "unhealthy_docker",
        ir.IssueSeverity.CRITICAL,
    ),
    LOW_DISK_SPACE: (
        "4d5e6f708192a3b4c5d6e7f8091a2b3c",
        "issue_system_free_space",
        ir.IssueSeverity.WARNING,
    ),
    DISK_WEARING_OUT: (
        "5e6f708192a3b4c5d6e7f8091a2b3c4d",
        "issue_system_disk_lifetime",
        ir.IssueSeverity.WARNING,
    ),
    APP_FAILED_TO_START: (
        "6f708192a3b4c5d6e7f8091a2b3c4d5e",
        "issue_addon_boot_fail",
        ir.IssueSeverity.WARNING,
    ),
    TIME_NOT_SYNCHRONISED: (
        "708192a3b4c5d6e7f8091a2b3c4d5e6f",
        "issue_system_ntp_sync_failed",
        ir.IssueSeverity.WARNING,
    ),
}

# Every installation Home Assistant raises as one it no longer supports.
_DEPRECATED_INSTALLATIONS: Final = (
    "deprecated_architecture",
    "deprecated_container",
    "deprecated_method",
    "deprecated_method_architecture",
    "deprecated_os_aarch64",
    "deprecated_os_armv7",
    "unsupported_local_deps",
)

_STORAGE_CORRUPTION: Final = "storage_corruption_core.restore_state_2026-11-29T10:00:00"


def _read(hass: HomeAssistant) -> dict[str, Reading]:
    """Return what the system checks found."""
    return async_read_system(hass, async_read_issues(hass))


def _core(path: str) -> str:
    """Return the source of a file of the installed Home Assistant."""
    return (CORE / path).read_text()


def _issue_texts(domain: str) -> dict[str, Any]:
    """Return the issue texts an integration has, by translation key."""
    return json.loads(_core(f"components/{domain}/strings.json"))["issues"]


def _raise_from_the_supervisor(hass: HomeAssistant, key: str) -> None:
    """Raise the issue of a check, the way the Supervisor's coordinator does."""
    issue_id, translation_key, severity = _FROM_THE_SUPERVISOR[key]
    raise_issue(
        hass, "hassio", issue_id, translation_key=translation_key, severity=severity
    )


def test_the_checks_are_the_system_lens_of_the_catalogue() -> None:
    """Test the reader is for exactly the system checks, at their weights.

    All but one: the system lens holds one of Spook's own rules too, read
    the way every rule is.
    """
    assert {
        check.key
        for check in CHECKS
        if check.lens is Lens.SYSTEM and not check.spook_rule
    } == SYSTEM
    assert {
        check.key: check.weight
        for check in CHECKS
        if check.lens is Lens.SYSTEM and check.spook_rule
    } == {"unused_custom_integrations": WEIGHT_NOTICED}
    assert {key: CHECKS_BY_KEY[key].weight for key in SYSTEM} == {
        SUPERVISOR_UNHEALTHY: WEIGHT_LOSS,
        LOW_DISK_SPACE: WEIGHT_LOSS,
        STORAGE_CORRUPTION: WEIGHT_LOSS,
        DISK_WEARING_OUT: WEIGHT_BROKEN,
        DATABASE: WEIGHT_BROKEN,
        UNDER_VOLTAGE: WEIGHT_BROKEN,
        APP_FAILED_TO_START: WEIGHT_AMISS,
        DEPRECATED_INSTALLATION: WEIGHT_AMISS,
        TIME_NOT_SYNCHRONISED: WEIGHT_AMISS,
    }
    assert {key for key in SYSTEM if CHECKS_BY_KEY[key].cap == CAP_NOT_OKAY} == {
        SUPERVISOR_UNHEALTHY,
        LOW_DISK_SPACE,
        STORAGE_CORRUPTION,
    }


async def test_every_system_check_reads(hass: HomeAssistant) -> None:
    """Test the reader hands back every check of the lens, and nothing else."""
    assert set(_read(hass)) == SYSTEM


async def test_the_home_is_read_system_too(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test the gathering reads the system lens with the rest of the home."""
    repairs = await set_up_rules(hass, freezer)

    assert set(async_read_home(hass, repairs, Lasts(hass))) >= SYSTEM


# What the Supervisor says.


@pytest.mark.parametrize("key", sorted(_FROM_THE_SUPERVISOR))
async def test_without_a_supervisor_nothing_to_look_at(
    hass: HomeAssistant, key: str
) -> None:
    """Test a home without a Supervisor has none of what it checks."""
    assert _read(hass)[key] == NOTHING_TO_LOOK_AT


@pytest.mark.parametrize("key", sorted(_FROM_THE_SUPERVISOR))
@pytest.mark.parametrize(
    "supervisor", [{"loaded": False}, {"issues_read": False}], ids=["entry", "issues"]
)
async def test_a_supervisor_not_read_yet_could_not_look(
    hass: HomeAssistant, key: str, supervisor: dict[str, bool]
) -> None:
    """Test a Supervisor whose entry or issues are not there yet says nothing."""
    with_supervisor(hass, **supervisor)
    _raise_from_the_supervisor(hass, key)

    assert _read(hass)[key] == COULD_NOT_LOOK


@pytest.mark.parametrize("key", sorted(_FROM_THE_SUPERVISOR))
async def test_a_supervisor_that_raised_nothing_passes(
    hass: HomeAssistant, key: str
) -> None:
    """Test a Supervisor without any of these issues passes."""
    with_supervisor(hass)

    assert _read(hass)[key] == PASSED


@pytest.mark.parametrize("key", sorted(_FROM_THE_SUPERVISOR))
async def test_what_the_supervisor_raised_fails(hass: HomeAssistant, key: str) -> None:
    """Test each issue fails its own check, and no other in the lens."""
    with_supervisor(hass)
    _raise_from_the_supervisor(hass, key)

    read = _read(hass)
    assert {other for other in SYSTEM if read[other] == FAILED} == {key}


@pytest.mark.parametrize("key", sorted(_FROM_THE_SUPERVISOR))
async def test_what_the_supervisor_raised_ignored(
    hass: HomeAssistant, key: str
) -> None:
    """Test an issue the user ignored is ignored, not open."""
    with_supervisor(hass)
    _raise_from_the_supervisor(hass, key)
    ir.async_ignore_issue(hass, "hassio", _FROM_THE_SUPERVISOR[key][0], ignore=True)

    assert _read(hass)[key] == IGNORED


@pytest.mark.parametrize("key", sorted(_FROM_THE_SUPERVISOR))
async def test_what_the_supervisor_raised_is_not_back_from_a_restart(
    hass: HomeAssistant, hass_storage: dict[str, Any], key: str
) -> None:
    """Test none is persistent: a start has it inactive, until raised again."""
    with_supervisor(hass)
    _raise_from_the_supervisor(hass, key)
    await restart_the_issue_registry(hass, hass_storage)

    assert _read(hass)[key] == PASSED


async def test_an_unhealthy_reason_without_a_text_still_counts(
    hass: HomeAssistant,
) -> None:
    """Test a reason is read off the issue ID, not the translation key.

    A reason Home Assistant has no text for gets the plain `unhealthy` key.
    """
    with_supervisor(hass)
    raise_issue(
        hass,
        "hassio",
        "unhealthy_system_something_new",
        translation_key="unhealthy",
        severity=ir.IssueSeverity.CRITICAL,
    )

    assert _read(hass)[SUPERVISOR_UNHEALTHY] == FAILED


async def test_a_reboot_is_not_a_system_check(hass: HomeAssistant) -> None:
    """Test another issue of the Supervisor fails nothing in this lens."""
    with_supervisor(hass)
    raise_issue(
        hass,
        "hassio",
        "8192a3b4c5d6e7f8091a2b3c4d5e6f70",
        translation_key="issue_system_reboot_required",
        severity=ir.IssueSeverity.WARNING,
    )

    assert FAILED not in _read(hass).values()


def test_the_supervisor_raises_these_as_repairs() -> None:
    """Test each is one of the issues the Supervisor makes into a repair.

    Under the UUID of its issue, with its key as the translation key, as a
    warning (`components/hassio/coordinator.py:428-436`). An unhealthy
    reason is its own (`:332-354`), pinned with the secure lens.
    """
    coordinator = _core("components/hassio/coordinator.py")
    keys_for_repairs = coordinator.partition("ISSUE_KEYS_FOR_REPAIRS = {")[2].partition(
        "}"
    )[0]
    const = _core("components/hassio/const.py")
    texts = _issue_texts("hassio")

    assert "    ISSUE_KEY_SYSTEM_FREE_SPACE,\n" in keys_for_repairs
    assert 'ISSUE_KEY_SYSTEM_FREE_SPACE = "issue_system_free_space"' in const
    assert "    ISSUE_KEY_ADDON_BOOT_FAIL,\n" in keys_for_repairs
    assert 'ISSUE_KEY_ADDON_BOOT_FAIL = "issue_addon_boot_fail"' in const
    assert '    "issue_system_disk_lifetime",\n' in keys_for_repairs
    assert '    "issue_system_ntp_sync_failed",\n' in keys_for_repairs
    for _, translation_key, _ in _FROM_THE_SUPERVISOR.values():
        assert translation_key in texts

    assert "            issue.uuid.hex,\n" in coordinator
    assert "            severity=IssueSeverity.WARNING,\n" in coordinator
    assert "            translation_key=issue.key,\n" in coordinator


# Storage corruption.


def _raise_storage_corruption(hass: HomeAssistant) -> None:
    """Raise the issue, the way Home Assistant's storage helper does."""
    raise_issue(
        hass,
        "homeassistant",
        _STORAGE_CORRUPTION,
        is_fixable=True,
        is_persistent=True,
        issue_domain="homeassistant",
        severity=ir.IssueSeverity.CRITICAL,
        translation_key="storage_corruption",
    )


async def test_no_storage_corruption_passes(hass: HomeAssistant) -> None:
    """Test a home whose storage all read passes. Every home has storage."""
    assert _read(hass)[STORAGE_CORRUPTION] == PASSED


async def test_storage_corruption_fails(hass: HomeAssistant) -> None:
    """Test a storage file Home Assistant could not read fails."""
    _raise_storage_corruption(hass)

    assert _read(hass)[STORAGE_CORRUPTION] == FAILED


async def test_storage_corruption_ignored(hass: HomeAssistant) -> None:
    """Test a corruption the user ignored is ignored, not open."""
    _raise_storage_corruption(hass)
    ir.async_ignore_issue(hass, "homeassistant", _STORAGE_CORRUPTION, ignore=True)

    assert _read(hass)[STORAGE_CORRUPTION] == IGNORED


async def test_storage_corruption_is_back_from_a_restart(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """Test the issue is persistent: the file is read once, so it has to be."""
    _raise_storage_corruption(hass)
    await restart_the_issue_registry(hass, hass_storage)

    assert _read(hass)[STORAGE_CORRUPTION] == FAILED


def test_home_assistant_raises_storage_corruption_this_way() -> None:
    """Test the ID, key, severity and persistence of the storage helper's issue."""
    storage = _core("helpers/storage.py")

    assert 'f"storage_corruption_{storage_key}_{isotime}",' in storage
    assert 'translation_key="storage_corruption",' in storage
    assert "is_persistent=True," in storage
    assert "severity=IssueSeverity.CRITICAL," in storage
    assert "storage_corruption" in _issue_texts("homeassistant")


# The database.


def _raise_database(
    hass: HomeAssistant,
    issue_id: str = "maria_db_range_index_regression",
    severity: ir.IssueSeverity = ir.IssueSeverity.CRITICAL,
) -> None:
    """Raise an issue, the way the recorder does."""
    raise_issue(hass, RECORDER, issue_id, severity=severity)


async def test_without_the_recorder_nothing_to_look_at(hass: HomeAssistant) -> None:
    """Test a home without the recorder has no database."""
    assert _read(hass)[DATABASE] == NOTHING_TO_LOOK_AT


async def test_a_database_without_trouble_passes(hass: HomeAssistant) -> None:
    """Test a recorder that raised nothing passes."""
    hass.config.components.add(RECORDER)

    assert _read(hass)[DATABASE] == PASSED


@pytest.mark.parametrize(
    "issue_id", ["maria_db_range_index_regression", "backup_failed_out_of_resources"]
)
async def test_a_database_in_trouble_fails(hass: HomeAssistant, issue_id: str) -> None:
    """Test each critical issue of the recorder fails."""
    hass.config.components.add(RECORDER)
    _raise_database(hass, issue_id)

    assert _read(hass)[DATABASE] == FAILED


@pytest.mark.parametrize(
    "issue_id", ["database_engine_too_old", "database_engine_not_supported_lts"]
)
async def test_a_database_engine_warning_passes(
    hass: HomeAssistant, issue_id: str
) -> None:
    """Test a warning about the engine's version is not trouble today."""
    hass.config.components.add(RECORDER)
    _raise_database(hass, issue_id, ir.IssueSeverity.WARNING)

    assert _read(hass)[DATABASE] == PASSED


async def test_a_database_in_trouble_ignored(hass: HomeAssistant) -> None:
    """Test trouble the user ignored is ignored, not open."""
    hass.config.components.add(RECORDER)
    _raise_database(hass)
    ir.async_ignore_issue(
        hass, RECORDER, "maria_db_range_index_regression", ignore=True
    )

    assert _read(hass)[DATABASE] == IGNORED


async def test_database_trouble_is_not_back_from_a_restart(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """Test neither is persistent: a start has it inactive, until raised again."""
    hass.config.components.add(RECORDER)
    _raise_database(hass, "backup_failed_out_of_resources")
    await restart_the_issue_registry(hass, hass_storage)

    assert _read(hass)[DATABASE] == PASSED


def test_the_recorder_raises_these_this_way() -> None:
    """Test the recorder's critical issues, and that none is persistent.

    The two warnings are about the engine's version
    (`components/recorder/util.py:441-454`, `:466-479`).
    """
    util = _core("components/recorder/util.py")

    for issue_id in (
        "maria_db_range_index_regression",
        "backup_failed_out_of_resources",
    ):
        raised = util.partition(f'        "{issue_id}",\n')[2].partition(")\n")[0]
        assert "severity=ir.IssueSeverity.CRITICAL," in raised
    assert util.count("severity=ir.IssueSeverity.CRITICAL,") == 2  # noqa: PLR2004
    assert "is_persistent" not in util

    # Home Assistant 2027.1 warns of database files it moved away as corrupt
    # (home-assistant/core#183612). A warning: not the database's trouble,
    # so it counts with the other repairs of integrations.
    texts = set(_issue_texts(RECORDER)) - {"corrupt_database_files"}
    assert texts == {
        "backup_failed_out_of_resources",
        "database_engine_not_supported_lts",
        "database_engine_too_old",
        "maria_db_range_index_regression",
    }


# Under-voltage.


def _raise_under_voltage(hass: HomeAssistant, config_entry_id: str | None) -> None:
    """Raise the issue, the way the power supply checker does."""
    raise_issue(
        hass,
        RPI_POWER,
        "under_voltage_detected",
        config_entry_id=config_entry_id,
        is_fixable=True,
        is_persistent=True,
        severity=ir.IssueSeverity.CRITICAL,
    )


async def test_without_the_power_supply_checker_nothing_to_look_at(
    hass: HomeAssistant,
) -> None:
    """Test a home that does not check its power supply has nothing to look at."""
    assert _read(hass)[UNDER_VOLTAGE] == NOTHING_TO_LOOK_AT


async def test_a_power_supply_without_trouble_passes(hass: HomeAssistant) -> None:
    """Test a loaded checker that raised nothing passes."""
    stand_in_entry(hass, RPI_POWER)

    assert _read(hass)[UNDER_VOLTAGE] == PASSED


async def test_under_voltage_fails(hass: HomeAssistant) -> None:
    """Test the checker's issue fails."""
    _raise_under_voltage(hass, stand_in_entry(hass, RPI_POWER).entry_id)

    assert _read(hass)[UNDER_VOLTAGE] == FAILED


async def test_under_voltage_ignored(hass: HomeAssistant) -> None:
    """Test an under-voltage the user ignored is ignored, not open."""
    _raise_under_voltage(hass, stand_in_entry(hass, RPI_POWER).entry_id)
    ir.async_ignore_issue(hass, RPI_POWER, "under_voltage_detected", ignore=True)

    assert _read(hass)[UNDER_VOLTAGE] == IGNORED


async def test_a_checker_not_loaded_could_not_look(hass: HomeAssistant) -> None:
    """Test a checker that did not set up watches nothing."""
    stand_in_entry(hass, RPI_POWER, ConfigEntryState.SETUP_ERROR)

    assert _read(hass)[UNDER_VOLTAGE] == COULD_NOT_LOOK


async def test_under_voltage_is_back_from_a_restart(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """Test the issue is persistent: a finding before the checker loads again."""
    entry = stand_in_entry(hass, RPI_POWER, ConfigEntryState.NOT_LOADED)
    _raise_under_voltage(hass, entry.entry_id)
    await restart_the_issue_registry(hass, hass_storage)

    assert _read(hass)[UNDER_VOLTAGE] == FAILED


async def test_under_voltage_from_before_issues_were_linked(
    hass: HomeAssistant,
) -> None:
    """Test an issue not linked to an entry still counts, entry or not."""
    _raise_under_voltage(hass, None)

    assert _read(hass)[UNDER_VOLTAGE] == FAILED


async def test_a_disabled_checker_nothing_to_look_at(hass: HomeAssistant) -> None:
    """Test a checker the user switched off is not looked at, nor its issue."""
    entry = stand_in_entry(
        hass,
        RPI_POWER,
        ConfigEntryState.NOT_LOADED,
        disabled_by=ConfigEntryDisabler.USER,
    )
    _raise_under_voltage(hass, entry.entry_id)

    assert _read(hass)[UNDER_VOLTAGE] == NOTHING_TO_LOOK_AT


def test_the_power_supply_checker_raises_under_voltage_this_way() -> None:
    """Test the ID, key, severity and persistence of the checker's issue.

    Raised by the binary sensor as it sees under-voltage, and gone with
    the entry or once somebody confirms it.
    """
    sensor = _core("components/rpi_power/binary_sensor.py")
    assert "                    ISSUE_UNDER_VOLTAGE,\n" in sensor
    assert "is_persistent=True," in sensor
    assert "severity=IssueSeverity.CRITICAL," in sensor
    assert 'translation_key="under_voltage_detected",' in sensor
    assert 'ISSUE_UNDER_VOLTAGE = "under_voltage_detected"' in _core(
        "components/rpi_power/const.py"
    )
    assert "ir.async_delete_issue(hass, DOMAIN, ISSUE_UNDER_VOLTAGE)" in _core(
        "components/rpi_power/__init__.py"
    )


# A deprecated installation.


def _raise_deprecated(hass: HomeAssistant, issue_id: str) -> None:
    """Raise an issue, the way Core and the hassio integration do."""
    raise_issue(hass, "homeassistant", issue_id, severity=ir.IssueSeverity.WARNING)


async def test_a_supported_installation_passes(hass: HomeAssistant) -> None:
    """Test a started home without any such issue passes."""
    assert _read(hass)[DEPRECATED_INSTALLATION] == PASSED


@pytest.mark.parametrize("issue_id", _DEPRECATED_INSTALLATIONS)
async def test_a_deprecated_installation_fails(
    hass: HomeAssistant, issue_id: str
) -> None:
    """Test each installation Home Assistant no longer supports fails."""
    _raise_deprecated(hass, issue_id)

    assert _read(hass)[DEPRECATED_INSTALLATION] == FAILED


async def test_a_deprecated_installation_ignored(hass: HomeAssistant) -> None:
    """Test a deprecation the user ignored is ignored, not open."""
    _raise_deprecated(hass, "deprecated_method")
    ir.async_ignore_issue(hass, "homeassistant", "deprecated_method", ignore=True)

    assert _read(hass)[DEPRECATED_INSTALLATION] == IGNORED


@pytest.mark.parametrize("issue_id", ["deprecated_yaml", "country_not_configured"])
async def test_another_deprecation_is_not_the_installation(
    hass: HomeAssistant, issue_id: str
) -> None:
    """Test other issues of Home Assistant itself are not this check."""
    _raise_deprecated(hass, issue_id)

    assert _read(hass)[DEPRECATED_INSTALLATION] == PASSED


async def test_an_integration_deprecating_a_method_is_not_the_installation(
    hass: HomeAssistant,
) -> None:
    """Test the same ID from another integration is a method of its own."""
    raise_issue(hass, "hvac_bridge", "deprecated_method")

    assert _read(hass)[DEPRECATED_INSTALLATION] == PASSED


@pytest.mark.parametrize("state", [CoreState.not_running, CoreState.starting])
async def test_before_the_start_is_done_could_not_look(
    hass: HomeAssistant, state: CoreState
) -> None:
    """Test Core has not checked its installation before the start is done."""
    hass.set_state(state)

    assert _read(hass)[DEPRECATED_INSTALLATION] == COULD_NOT_LOOK


async def test_a_supervisor_not_loaded_could_not_look(hass: HomeAssistant) -> None:
    """Test the hassio integration checks its installation as its entry sets up."""
    with_supervisor(hass, loaded=False)

    assert _read(hass)[DEPRECATED_INSTALLATION] == COULD_NOT_LOOK


async def test_a_supervisor_not_read_yet_still_checked(hass: HomeAssistant) -> None:
    """Test the check does not wait on the Supervisor's issues, only its entry."""
    with_supervisor(hass, issues_read=False)
    _raise_deprecated(hass, "deprecated_method")

    assert _read(hass)[DEPRECATED_INSTALLATION] == FAILED


async def test_a_deprecated_installation_is_not_back_from_a_restart(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """Test none is persistent: a start has it inactive, until raised again."""
    _raise_deprecated(hass, "deprecated_container")
    await restart_the_issue_registry(hass, hass_storage)

    assert _read(hass)[DEPRECATED_INSTALLATION] == PASSED


def test_home_assistant_raises_deprecated_installations_this_way() -> None:
    """Test where each is raised, under the homeassistant domain, with a text.

    Core once the start is done, for a Core or a Container installation.
    The hassio integration as its entry sets up, for the rest.
    """
    core = _core("components/homeassistant/__init__.py")
    assert (
        "hass.bus.async_listen_once(EVENT_HOMEASSISTANT_STARTED, _async_check_deprecation)"
        in core
    )
    assert 'if installation_type in {"Core", "Container"}:' in core
    assert '"deprecated_container",' in core
    assert '"unsupported_local_deps",' in core
    assert 'issue_id = "deprecated"' in core
    assert "is_persistent" not in core

    hassio = _core("components/hassio/__init__.py")
    deprecated_setup = hassio.partition("def _check_deprecated_setup(")[2].partition(
        "\n\n\n"
    )[0]
    assert 'issue_id = "deprecated_os_"' in deprecated_setup
    assert 'issue_id += "aarch64"' in deprecated_setup
    assert 'issue_id += "armv7"' in deprecated_setup
    assert 'issue_id = "deprecated"' in deprecated_setup
    assert deprecated_setup.count('            "homeassistant",\n') == 2  # noqa: PLR2004
    assert "is_persistent" not in deprecated_setup
    assert "    _check_deprecated_setup(hass)\n" in hassio

    assert set(_DEPRECATED_INSTALLATIONS) <= set(_issue_texts("homeassistant"))
