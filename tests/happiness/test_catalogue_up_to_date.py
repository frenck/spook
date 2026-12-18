"""Tests for how Spook's happiness reads the up to date lens.

Each pins what Home Assistant does, not only what the reader does with it:
how a version names its month, where the Supervisor says which release is
out, the issues the Supervisor and the integrations raise for something too
old, and how the restart and reboot flags behave.

The Supervisor cannot load in a test: its client library is not installed.
So it is stood in for at exactly the boundary Spook reads: `hassio` among
the loaded components, a loaded config entry of it, the issues it reported,
its Core update entity in the registry, and the reboot flag it mirrors into
the system state. What
the Supervisor's code does at that boundary is pinned on its source.
"""

from __future__ import annotations

from datetime import timedelta
import json
from pathlib import Path
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any, Final
from uuid import UUID

import pytest

import homeassistant
from homeassistant.components.update import UpdateEntityStateAttribute
from homeassistant.const import EVENT_HOMEASSISTANT_FINAL_WRITE, STATE_UNAVAILABLE
from homeassistant.helpers import (
    entity_registry as er,
    issue_registry as ir,
    system_state,
)
from homeassistant.util import dt as dt_util

from custom_components.spook.happiness.catalogue import (
    CAP_NOT_OKAY,
    CHECKS,
    CHECKS_BY_KEY,
    HOME_ASSISTANT_AGE,
    WEIGHT_AMISS,
    WEIGHT_BROKEN,
    WEIGHT_LOSS,
    Lens,
)
from custom_components.spook.happiness.gathering import async_read_home
from custom_components.spook.happiness.lasts import (
    DATA_HAPPINESS_LASTS,
    STORAGE_KEY,
    Lasts,
    async_load_lasts,
)
from custom_components.spook.happiness.model import Cap, measure_happiness
from custom_components.spook.happiness.readings import (
    CheckState,
    Reading,
    age_reading,
)
from custom_components.spook.happiness.sources import versions
from custom_components.spook.happiness.sources.claims import CLAIMS, is_claimed
from custom_components.spook.happiness.sources.integration_issues import (
    async_read_integration_issues,
)
from custom_components.spook.happiness.sources.issues import async_read_issues
from custom_components.spook.happiness.sources.supervisor import (
    DATA_SUPERVISOR_ISSUES,
)
from custom_components.spook.happiness.sources.versions import (
    CORE_UPDATE_UNIQUE_ID,
    FIRMWARE_REJECTED,
    UNSUPPORTED_VERSIONS,
    async_read_versions,
)
from custom_components.spook.happiness.sources.waiting import (
    DATA_RESTART_READ,
    REBOOT_REQUIRED,
    REBOOT_WAITING,
    RESTART_FLAG,
    RESTART_WAITING,
    async_read_waiting,
)
from custom_components.spook.base.settings import (
    HAPPINESS_COUNTS_AFTER_HOURS,
    async_get_settings,
)

from .happiness_helpers import (
    raise_issue,
    restart_the_issue_registry,
    set_up_rules,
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

UP_TO_DATE = {
    HOME_ASSISTANT_AGE,
    UNSUPPORTED_VERSIONS,
    FIRMWARE_REJECTED,
    RESTART_WAITING,
    REBOOT_WAITING,
}

# The issue each firmware an integration rejects is raised as, the way the
# integration raises it.
_FIRMWARE: dict[str, tuple[str, str, str, ir.IssueSeverity]] = {
    "shelly": (
        "shelly",
        "firmware_unsupported_shellyplus1-a8032ab12345",
        "unsupported_firmware",
        ir.IssueSeverity.ERROR,
    ),
    "shelly_fixable": (
        "shelly",
        "firmware_unsupported_shellyplus1-a8032ab12345",
        "unsupported_firmware_fixable",
        ir.IssueSeverity.ERROR,
    ),
    "matter": (
        "matter",
        "server_version_version_too_old",
        "server_version_version_too_old",
        ir.IssueSeverity.ERROR,
    ),
    "zwave_js": (
        "zwave_js",
        "invalid_server_version",
        "invalid_server_version",
        ir.IssueSeverity.ERROR,
    ),
    "esphome": (
        "esphome",
        "ble_firmware_outdated-11:22:33:44:55:66",
        "ble_firmware_outdated",
        ir.IssueSeverity.WARNING,
    ),
}

# The version reasons the Supervisor gives for being unsupported.
_UNSUPPORTED_VERSION_REASONS = (
    "home_assistant_core_version",
    "os_version",
    "supervisor_version",
)


def _read(hass: HomeAssistant, lasts: Lasts) -> dict[str, Reading]:
    """Return what the up to date checks found."""
    issues = async_read_issues(hass)
    return async_read_versions(hass, issues) | async_read_waiting(hass, issues, lasts)


def _core(path: str) -> str:
    """Return the source of a file of the installed Home Assistant."""
    return (CORE / path).read_text()


def _issue_keys(domain: str) -> set[str]:
    """Return the translation keys an integration has issue texts for."""
    strings = json.loads(_core(f"components/{domain}/strings.json"))
    return set(strings["issues"])


def _with_core_update(
    hass: HomeAssistant, latest_version: str | None, *, object_id: str = "my_core"
) -> None:
    """Stand in for the Supervisor's Core update entity, under any entity ID."""
    entry = er.async_get(hass).async_get_or_create(
        "update", "hassio", CORE_UPDATE_UNIQUE_ID, suggested_object_id=object_id
    )
    if latest_version is None:
        hass.states.async_set(entry.entity_id, STATE_UNAVAILABLE)
        return

    hass.states.async_set(
        entry.entity_id,
        "on",
        {UpdateEntityStateAttribute.LATEST_VERSION: latest_version},
    )


def _installed(
    monkeypatch: pytest.MonkeyPatch, year: int, month: int, patch: str = "0"
) -> None:
    """Have Home Assistant be this version, the way `const.py` builds it."""
    monkeypatch.setattr(versions, "MAJOR_VERSION", year)
    monkeypatch.setattr(versions, "MINOR_VERSION", month)
    monkeypatch.setattr(versions, "__version__", f"{year}.{month}.{patch}")


async def _write_down(hass: HomeAssistant) -> None:
    """Have the lasts written to disk, the way Home Assistant does at a stop."""
    hass.bus.async_fire(EVENT_HOMEASSISTANT_FINAL_WRITE)
    await hass.async_block_till_done()


async def _restart_lasts(hass: HomeAssistant, lasts: Lasts) -> Lasts:
    """Return the lasts read back from disk, as at a start."""
    await _write_down(hass)
    del hass.data[DATA_HAPPINESS_LASTS]
    restarted = await async_load_lasts(hass)
    assert restarted is not lasts
    return restarted


def _restart_home_assistant_state(hass: HomeAssistant) -> None:
    """Start the system state over, the way a new instance does."""
    hass.data.pop(system_state.DATA_SYSTEM_STATE, None)
    hass.data.pop(DATA_RESTART_READ, None)


def test_the_checks_are_the_up_to_date_lens_of_the_catalogue() -> None:
    """Test the readers are for exactly the up to date checks, at their weights."""
    assert {check.key for check in CHECKS if check.lens is Lens.UP_TO_DATE} == (
        UP_TO_DATE
    )
    assert {key: CHECKS_BY_KEY[key].weight for key in UP_TO_DATE} == {
        HOME_ASSISTANT_AGE: WEIGHT_LOSS,
        UNSUPPORTED_VERSIONS: WEIGHT_BROKEN,
        FIRMWARE_REJECTED: WEIGHT_BROKEN,
        RESTART_WAITING: WEIGHT_AMISS,
        REBOOT_WAITING: WEIGHT_AMISS,
    }


async def test_every_up_to_date_check_reads(hass: HomeAssistant) -> None:
    """Test the readers hand back every check of the lens, and nothing else."""
    assert set(_read(hass, Lasts(hass))) == UP_TO_DATE


async def test_the_home_is_read_up_to_date_too(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test the gathering reads the up to date lens with the rest of the home."""
    repairs = await set_up_rules(hass, freezer)

    assert set(async_read_home(hass, repairs, Lasts(hass))) >= UP_TO_DATE


# Home Assistant's age.


def test_a_version_is_named_after_its_month() -> None:
    """Test the installed version is the year and the month of its release.

    The patch version comes after (`const.py:24-28`).
    """
    assert homeassistant.const.__version__.startswith(
        f"{homeassistant.const.MAJOR_VERSION}.{homeassistant.const.MINOR_VERSION}."
    )
    assert homeassistant.const.MINOR_VERSION in range(1, 13)


@pytest.mark.parametrize(
    ("installed", "today", "months_behind"),
    [
        ((2026, 11), "2026-11-29 12:00:00+00:00", 0),
        ((2026, 10), "2026-11-15 12:00:00+00:00", 1),
        ((2026, 9), "2026-11-15 12:00:00+00:00", 2),
        ((2026, 12), "2027-01-15 12:00:00+00:00", 1),
        ((2026, 1), "2027-01-15 12:00:00+00:00", 12),
        ((2026, 1), "2027-02-15 12:00:00+00:00", 13),
        ((2024, 10), "2026-11-15 12:00:00+00:00", 25),
        # December 2026 ships on Wednesday the 2nd, January 2027 on the 6th.
        ((2026, 10), "2026-12-01 12:00:00+00:00", 1),
        ((2026, 10), "2026-12-02 12:00:00+00:00", 1),
        ((2026, 10), "2026-12-03 12:00:00+00:00", 2),
        ((2026, 11), "2027-01-06 12:00:00+00:00", 1),
        ((2026, 11), "2027-01-07 12:00:00+00:00", 2),
    ],
)
async def test_months_behind_by_the_date(  # noqa: PLR0913, PLR0917  # pylint: disable=too-many-arguments,too-many-positional-arguments
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
    installed: tuple[int, int],
    today: str,
    months_behind: int,
) -> None:
    """Test without a Supervisor, the calendar says which release is out.

    The month we are in, once its first Wednesday has passed.
    """
    _installed(monkeypatch, *installed)
    freezer.move_to(today)

    assert _read(hass, Lasts(hass))[HOME_ASSISTANT_AGE] == age_reading(months_behind)


async def test_the_supervisor_knows_better_than_the_date(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test the release the Supervisor says is out counts, not the calendar.

    On the first days of a month the release is not out yet. The entity is
    found by its unique ID: one under the entity ID Home Assistant would
    give it, but of something else, is not it.
    """
    _installed(monkeypatch, 2026, 9)
    freezer.move_to("2026-12-01 12:00:00+00:00")
    with_supervisor(hass)
    _with_core_update(hass, "2026.11.3")
    hass.states.async_set(
        "update.home_assistant_core_update",
        "on",
        {UpdateEntityStateAttribute.LATEST_VERSION: "2027.6.0"},
    )

    assert _read(hass, Lasts(hass))[HOME_ASSISTANT_AGE] == age_reading(2)


@pytest.mark.parametrize("latest_version", [None, "", "dev", "2026.13.0"])
async def test_a_supervisor_that_says_nothing_leaves_the_date(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
    latest_version: str | None,
) -> None:
    """Test an update entity without a version that reads leaves the date."""
    _installed(monkeypatch, 2026, 9)
    freezer.move_to("2026-11-15 12:00:00+00:00")
    with_supervisor(hass)
    _with_core_update(hass, latest_version)

    assert _read(hass, Lasts(hass))[HOME_ASSISTANT_AGE] == age_reading(2)


async def test_a_beta_is_not_behind(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test a beta ahead of the newest release is not behind, and never less."""
    _installed(monkeypatch, 2026, 12, "0b1")
    freezer.move_to("2026-11-29 12:00:00+00:00")

    assert _read(hass, Lasts(hass))[HOME_ASSISTANT_AGE] == age_reading(0)

    with_supervisor(hass)
    _with_core_update(hass, "2026.11.3")

    assert _read(hass, Lasts(hass))[HOME_ASSISTANT_AGE] == age_reading(0)


async def test_a_development_build_has_nothing_to_look_at(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test a build from the development branch is not behind on anything.

    Its patch version is `0.dev0`, so it reads as the release it leads to.
    """
    _installed(monkeypatch, 2026, 3, "0.dev0")
    freezer.move_to("2026-11-15 12:00:00+00:00")

    assert _read(hass, Lasts(hass))[HOME_ASSISTANT_AGE] == NOTHING_TO_LOOK_AT


def test_the_supervisor_names_its_core_update_entity_this_way() -> None:
    """Test the unique ID is the one the Supervisor's Core update entity gets."""
    assert (
        'self._attr_unique_id = f"home_assistant_core_{entity_description.key}"'
        in _core("components/hassio/entity.py")
    )
    assert "key=ATTR_VERSION_LATEST," in _core("components/hassio/update.py")
    assert 'ATTR_VERSION_LATEST = "version_latest"' in _core(
        "components/hassio/const.py"
    )
    assert "def latest_version(self)" in _core("components/hassio/update.py")


@pytest.mark.parametrize(("total", "number"), [(94, CAP_NOT_OKAY)])
async def test_seven_months_behind_holds_the_home_at_74(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
    total: int,
    number: int,
) -> None:
    """Test a home 7 months behind is held at 74, from the reader on."""
    _installed(monkeypatch, 2026, 4)
    freezer.move_to("2026-11-15 12:00:00+00:00")

    home = {check.key: PASSED for check in CHECKS} | {
        HOME_ASSISTANT_AGE: _read(hass, Lasts(hass))[HOME_ASSISTANT_AGE]
    }
    happiness = measure_happiness(home)

    assert happiness.total == total
    assert happiness.number == number
    assert happiness.cap == Cap(number, HOME_ASSISTANT_AGE)


# Unsupported versions.


async def test_unsupported_without_a_supervisor(hass: HomeAssistant) -> None:
    """Test a home without a Supervisor has nothing to look at."""
    assert _read(hass, Lasts(hass))[UNSUPPORTED_VERSIONS] == NOTHING_TO_LOOK_AT


async def test_unsupported_before_the_supervisor_loaded(hass: HomeAssistant) -> None:
    """Test a Supervisor whose entry is not loaded could not be asked."""
    with_supervisor(hass, loaded=False)

    assert _read(hass, Lasts(hass))[UNSUPPORTED_VERSIONS] == COULD_NOT_LOOK


async def test_unsupported_before_the_supervisor_was_read(
    hass: HomeAssistant,
) -> None:
    """Test a loaded Supervisor whose first ask for issues failed could not be asked."""
    with_supervisor(hass, issues_read=False)

    assert _read(hass, Lasts(hass))[UNSUPPORTED_VERSIONS] == COULD_NOT_LOOK


def test_the_supervisor_may_load_without_its_issues() -> None:
    """Test the hassio integration sets up whether its first ask got through.

    An ordinary refresh, not the first refresh that fails the setup, and a
    coordinator that holds None until an ask gets through.
    """
    hassio = _core("components/hassio/__init__.py")
    assert "issues_coordinator.async_refresh()," in hassio
    assert "issues_coordinator.async_config_entry_first_refresh" not in hassio
    assert "hass.data[DATA_KEY_SUPERVISOR_ISSUES] = issues_coordinator" in hassio
    assert (
        f'DATA_KEY_SUPERVISOR_ISSUES: HassKey[SupervisorIssuesCoordinator] = HassKey(\n    "{DATA_SUPERVISOR_ISSUES}"\n)'
        in _core("components/hassio/const.py")
    )

    coordinator = _core("helpers/update_coordinator.py")
    assert "self.data: _DataT = None  # type: ignore[assignment]" in coordinator


async def test_supported(hass: HomeAssistant) -> None:
    """Test a Supervisor that raised nothing passes."""
    with_supervisor(hass)

    assert _read(hass, Lasts(hass))[UNSUPPORTED_VERSIONS] == PASSED


def _raise_unsupported(
    hass: HomeAssistant, reason: str, translation_key: str | None = None
) -> None:
    """Raise an unsupported issue, the way the Supervisor's coordinator does."""
    raise_issue(
        hass,
        "hassio",
        f"unsupported_system_{reason}",
        severity=ir.IssueSeverity.WARNING,
        translation_key=translation_key or f"unsupported_{reason}",
    )


@pytest.mark.parametrize("reason", _UNSUPPORTED_VERSION_REASONS)
async def test_unsupported_versions(hass: HomeAssistant, reason: str) -> None:
    """Test each version the Supervisor calls unsupported fails."""
    with_supervisor(hass)
    _raise_unsupported(hass, reason)

    assert _read(hass, Lasts(hass))[UNSUPPORTED_VERSIONS] == FAILED


async def test_an_unsupported_reason_without_a_text_still_counts(
    hass: HomeAssistant,
) -> None:
    """Test a reason is read off the issue ID, not the translation key.

    A reason Home Assistant has no text for gets the plain `unsupported` key.
    """
    with_supervisor(hass)
    _raise_unsupported(hass, "os_version", "unsupported")

    assert _read(hass, Lasts(hass))[UNSUPPORTED_VERSIONS] == FAILED


@pytest.mark.parametrize("reason", ["software", "docker_version", "apparmor"])
async def test_an_unsupported_system_is_not_a_version(
    hass: HomeAssistant, reason: str
) -> None:
    """Test unsupported for something else than a version is not this check."""
    with_supervisor(hass)
    _raise_unsupported(hass, reason)

    assert _read(hass, Lasts(hass))[UNSUPPORTED_VERSIONS] == PASSED


async def test_an_ignored_unsupported_version(hass: HomeAssistant) -> None:
    """Test a version the user ignored is ignored, not open."""
    with_supervisor(hass)
    _raise_unsupported(hass, "os_version")
    ir.async_ignore_issue(hass, "hassio", "unsupported_system_os_version", ignore=True)

    assert _read(hass, Lasts(hass))[UNSUPPORTED_VERSIONS] == IGNORED


async def test_an_unsupported_version_from_before_a_restart_is_not_open(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """Test the issue comes back inactive, until the Supervisor raises it again."""
    with_supervisor(hass)
    _raise_unsupported(hass, "os_version")
    await restart_the_issue_registry(hass, hass_storage)

    assert _read(hass, Lasts(hass))[UNSUPPORTED_VERSIONS] == PASSED


def test_the_supervisor_raises_unsupported_versions_this_way() -> None:
    """Test the issue ID is the reason, and each version reason has a text."""
    coordinator = _core("components/hassio/coordinator.py")

    assert 'ISSUE_ID_UNSUPPORTED = "unsupported_system"' in coordinator
    assert 'f"{ISSUE_ID_UNSUPPORTED}_{unsupported}",' in coordinator
    assert "severity=IssueSeverity.WARNING," in coordinator
    assert {
        f"unsupported_{reason}" for reason in _UNSUPPORTED_VERSION_REASONS
    } <= _issue_keys("hassio")


# Firmware an integration rejects.


async def test_no_firmware_rejected(hass: HomeAssistant) -> None:
    """Test a home without any such issue passes, Supervisor or not."""
    assert _read(hass, Lasts(hass))[FIRMWARE_REJECTED] == PASSED


@pytest.mark.parametrize("raised", sorted(_FIRMWARE))
async def test_firmware_rejected(hass: HomeAssistant, raised: str) -> None:
    """Test each integration saying a firmware or server is too old fails."""
    domain, issue_id, translation_key, severity = _FIRMWARE[raised]
    raise_issue(
        hass, domain, issue_id, translation_key=translation_key, severity=severity
    )

    assert _read(hass, Lasts(hass))[FIRMWARE_REJECTED] == FAILED


@pytest.mark.parametrize("raised", sorted(_FIRMWARE))
async def test_firmware_rejected_is_not_a_repair_from_an_integration(
    hass: HomeAssistant, raised: str
) -> None:
    """Test a firmware rejected is counted here, and not there as well."""
    domain, issue_id, translation_key, severity = _FIRMWARE[raised]
    raise_issue(
        hass, domain, issue_id, translation_key=translation_key, severity=severity
    )
    issue = ir.async_get(hass).async_get_issue(domain, issue_id)
    assert issue is not None

    assert CLAIMS[FIRMWARE_REJECTED](issue)
    assert is_claimed(issue)
    assert (
        async_read_integration_issues(async_read_issues(hass))[
            "repairs_from_integrations"
        ]
        == PASSED
    )


@pytest.mark.parametrize(
    ("domain", "issue_id"),
    [
        ("shelly", "deprecated_firmware"),
        ("shelly", "ble_scanner_firmware_unsupported"),
        ("matter", "server_version_version_too_new"),
    ],
)
async def test_not_firmware_rejected(
    hass: HomeAssistant, domain: str, issue_id: str
) -> None:
    """Test a firmware that still works, or a server too new, is not too old."""
    raise_issue(hass, domain, issue_id)

    assert _read(hass, Lasts(hass))[FIRMWARE_REJECTED] == PASSED


async def test_an_ignored_firmware_rejected(hass: HomeAssistant) -> None:
    """Test a rejected firmware the user ignored is ignored, not open."""
    raise_issue(hass, "matter", "server_version_version_too_old")
    ir.async_ignore_issue(hass, "matter", "server_version_version_too_old", ignore=True)

    assert _read(hass, Lasts(hass))[FIRMWARE_REJECTED] == IGNORED


async def test_a_firmware_rejected_before_a_restart_is_not_open(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """Test none of these is persistent: a start has it inactive, until raised."""
    raise_issue(hass, "zwave_js", "invalid_server_version")
    await restart_the_issue_registry(hass, hass_storage)

    assert _read(hass, Lasts(hass))[FIRMWARE_REJECTED] == PASSED


@pytest.mark.parametrize("raised", sorted(_FIRMWARE))
def test_the_integrations_raise_firmware_rejected_this_way(raised: str) -> None:
    """Test each key is one the integration raises, and has a text for."""
    domain, _, translation_key, _ = _FIRMWARE[raised]
    source = "\n".join(
        path.read_text() for path in (CORE / "components" / domain).glob("*.py")
    )

    assert f'"{translation_key}"' in source
    assert translation_key in _issue_keys(domain)


# A restart waiting.


async def test_no_restart_waiting(hass: HomeAssistant) -> None:
    """Test a home that needs no restart passes."""
    assert _read(hass, Lasts(hass))[RESTART_WAITING] == PASSED


async def test_a_restart_waiting_counts_after_a_day(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test the flag alone is ordinary, and a day of it is a finding."""
    lasts = Lasts(hass)
    system_state.async_set_home_assistant_restart_required(hass, "update")
    assert _read(hass, lasts)[RESTART_WAITING] == PASSED

    freezer.tick(timedelta(hours=23, minutes=59))
    assert _read(hass, lasts)[RESTART_WAITING] == PASSED

    freezer.tick(timedelta(minutes=1))
    assert _read(hass, lasts)[RESTART_WAITING] == FAILED


async def test_a_restart_waiting_counts_after_the_hours_somebody_set(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test the restart flag counts after the hours set, not after a day."""
    async_get_settings(hass).async_set_numbers({HAPPINESS_COUNTS_AFTER_HOURS: 3})
    lasts = Lasts(hass)
    system_state.async_set_home_assistant_restart_required(hass, "update")
    assert _read(hass, lasts)[RESTART_WAITING] == PASSED

    freezer.tick(timedelta(hours=2, minutes=59))
    assert _read(hass, lasts)[RESTART_WAITING] == PASSED

    freezer.tick(timedelta(minutes=1))
    assert _read(hass, lasts)[RESTART_WAITING] == FAILED


async def test_a_restart_waiting_says_when_it_counts(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test the restart flag says when it counts, until it does."""
    lasts = Lasts(hass)
    system_state.async_set_home_assistant_restart_required(hass, "update")
    counts_at = dt_util.utcnow() + timedelta(days=1)

    assert _read(hass, lasts)[RESTART_WAITING].waiting == (counts_at,)

    freezer.tick(timedelta(days=1))
    reading = _read(hass, lasts)[RESTART_WAITING]
    assert reading == FAILED
    assert not reading.waiting


async def test_a_restart_put_off_does_not_say_when_it_counts(
    hass: HomeAssistant,
) -> None:
    """Test a restart somebody put off is not shown as waiting to count."""
    lasts = Lasts(hass)
    system_state.async_set_home_assistant_restart_required(hass, "update")
    system_state.async_dismiss(hass)

    assert not _read(hass, lasts)[RESTART_WAITING].waiting


async def test_a_restart_put_off_is_ignored(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a restart the user put off is ignored, until something else asks."""
    lasts = Lasts(hass)
    system_state.async_set_home_assistant_restart_required(hass, "update")
    _read(hass, lasts)
    system_state.async_dismiss(hass)
    freezer.tick(timedelta(hours=24))

    assert _read(hass, lasts)[RESTART_WAITING] == IGNORED

    # Home Assistant brings a put-off restart back when another asks for one.
    system_state.async_set_home_assistant_restart_required(hass, "marketplace")

    assert _read(hass, lasts)[RESTART_WAITING] == FAILED


async def test_a_restart_clears_the_flag_and_its_timer(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test the flag latches until a new instance, which forgets the timer."""
    lasts = Lasts(hass)
    system_state.async_set_home_assistant_restart_required(hass, "update")
    _read(hass, lasts)
    freezer.tick(timedelta(hours=12))

    _restart_home_assistant_state(hass)
    assert not system_state.async_get(hass).home_assistant_restart_required
    assert _read(hass, lasts)[RESTART_WAITING] == PASSED

    # The next one starts over.
    system_state.async_set_home_assistant_restart_required(hass, "update")
    _read(hass, lasts)
    freezer.tick(timedelta(hours=12))

    assert _read(hass, lasts)[RESTART_WAITING] == PASSED


async def test_a_restart_asked_again_before_the_first_read_waits_a_day(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_storage: dict[str, Any],
) -> None:
    """Test a timer on disk from before a restart is not the new ask's.

    The restart cleared the flag, but no read saw it down. An update asking
    again before the first read is a new ask, and waits its own day.
    """
    lasts = await async_load_lasts(hass)
    system_state.async_set_home_assistant_restart_required(hass, "update")
    _read(hass, lasts)
    freezer.tick(timedelta(hours=30))
    assert _read(hass, lasts)[RESTART_WAITING] == FAILED

    restarted = await _restart_lasts(hass, lasts)
    assert set(hass_storage[STORAGE_KEY]["data"][RESTART_WAITING]) == {RESTART_FLAG}

    _restart_home_assistant_state(hass)
    system_state.async_set_home_assistant_restart_required(hass, "update")
    assert _read(hass, restarted)[RESTART_WAITING] == PASSED

    freezer.tick(timedelta(hours=23, minutes=59))
    assert _read(hass, restarted)[RESTART_WAITING] == PASSED

    freezer.tick(timedelta(minutes=1))
    assert _read(hass, restarted)[RESTART_WAITING] == FAILED


async def test_a_reload_of_spook_keeps_how_long_a_restart_waited(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a reload of Spook, in the same run, keeps the restart timer."""
    lasts = await async_load_lasts(hass)
    system_state.async_set_home_assistant_restart_required(hass, "update")
    _read(hass, lasts)
    freezer.tick(timedelta(hours=24))

    assert _read(hass, await async_load_lasts(hass))[RESTART_WAITING] == FAILED


def _raise_marketplace_restart(hass: HomeAssistant) -> None:
    """Raise a restart issue, the way the marketplace does for a download."""
    raise_issue(
        hass,
        "marketplace",
        "restart_required_hacs_main",
        is_fixable=True,
        issue_domain="hacs",
        severity=ir.IssueSeverity.WARNING,
        translation_key="restart_required",
    )


async def test_a_download_waiting_counts_after_a_day(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_storage: dict[str, Any],
) -> None:
    """Test a marketplace issue counts by when it was raised, without a timer."""
    lasts = await async_load_lasts(hass)
    _raise_marketplace_restart(hass)

    freezer.tick(timedelta(hours=23, minutes=59))
    assert _read(hass, lasts)[RESTART_WAITING] == PASSED

    freezer.tick(timedelta(minutes=1))
    assert _read(hass, lasts)[RESTART_WAITING] == FAILED
    await _write_down(hass)
    assert RESTART_WAITING not in hass_storage.get(STORAGE_KEY, {}).get("data", {})


async def test_a_download_waiting_says_when_it_counts(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a marketplace issue says it counts a day after it was raised."""
    lasts = Lasts(hass)
    _raise_marketplace_restart(hass)
    counts_at = dt_util.utcnow() + timedelta(days=1)

    freezer.tick(timedelta(hours=1))
    assert _read(hass, lasts)[RESTART_WAITING].waiting == (counts_at,)


async def test_a_download_waiting_counts_after_the_hours_somebody_set(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a marketplace issue counts after the hours set since it was raised."""
    async_get_settings(hass).async_set_numbers({HAPPINESS_COUNTS_AFTER_HOURS: 3})
    lasts = Lasts(hass)
    _raise_marketplace_restart(hass)

    freezer.tick(timedelta(hours=2, minutes=59))
    assert _read(hass, lasts)[RESTART_WAITING] == PASSED

    freezer.tick(timedelta(minutes=1))
    assert _read(hass, lasts)[RESTART_WAITING] == FAILED


async def test_a_download_raised_again_keeps_when_it_was_first_raised(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_storage: dict[str, Any],
) -> None:
    """Test raising the issue again keeps the moment it was first raised."""
    _raise_marketplace_restart(hass)
    freezer.tick(timedelta(hours=12))
    await restart_the_issue_registry(hass, hass_storage)

    # Not persistent: inactive after a start, until the marketplace raises it.
    assert _read(hass, Lasts(hass))[RESTART_WAITING] == PASSED

    _raise_marketplace_restart(hass)
    freezer.tick(timedelta(hours=12))

    assert _read(hass, Lasts(hass))[RESTART_WAITING] == FAILED


async def test_an_ignored_download_waiting(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a download waiting the user ignored is ignored, not open."""
    _raise_marketplace_restart(hass)
    ir.async_ignore_issue(
        hass, "marketplace", "restart_required_hacs_main", ignore=True
    )
    freezer.tick(timedelta(hours=24))

    assert _read(hass, Lasts(hass))[RESTART_WAITING] == IGNORED


async def test_a_restart_of_something_else_is_not_waiting(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test the same key from another integration is not a restart waiting."""
    raise_issue(hass, "hvac_bridge", "controller", translation_key="restart_required")
    freezer.tick(timedelta(hours=24))

    assert _read(hass, Lasts(hass))[RESTART_WAITING] == PASSED


def test_home_assistant_sets_the_restart_flag_after_an_install() -> None:
    """Test an update entity flags a restart, when its install needs one."""
    source = _core("components/update/entity.py")

    assert "if self.restart_required:" in source
    assert "system_state.async_set_home_assistant_restart_required(" in source


# A reboot waiting.

# Under a UUID of the Supervisor's, one for each time it asks.
_REBOOT_ISSUE: Final = "1b2c3d4e5f60718293a4b5c6d7e8f901"
_NEXT_REBOOT_ISSUE: Final = "2c3d4e5f60718293a4b5c6d7e8f90112"


def _ask_for_a_reboot(
    hass: HomeAssistant, ask: str = _REBOOT_ISSUE, *, with_repair: bool = True
) -> None:
    """Have the Supervisor ask for a reboot, the way the hassio integration holds it.

    Its issue, and the flag mirrored from it. Before Home Assistant 2027.1,
    the issue is a repair too.
    """
    supervisor_issues = hass.data[DATA_SUPERVISOR_ISSUES].data.issues
    supervisor_issues[UUID(ask)] = SimpleNamespace(uuid=UUID(ask), key=REBOOT_REQUIRED)
    if with_repair:
        raise_issue(
            hass,
            "hassio",
            ask,
            is_fixable=True,
            severity=ir.IssueSeverity.WARNING,
            translation_key=REBOOT_REQUIRED,
        )
    system_state.async_set_host_reboot_required(hass, required=True)


def _reboot_done(hass: HomeAssistant, ask: str = _REBOOT_ISSUE) -> None:
    """Take the ask away, with its repair and the flag if it was the last."""
    supervisor_issues = hass.data[DATA_SUPERVISOR_ISSUES].data.issues
    del supervisor_issues[UUID(ask)]
    ir.async_delete_issue(hass, "hassio", ask)
    system_state.async_set_host_reboot_required(hass, required=bool(supervisor_issues))


async def test_no_reboot_without_a_supervisor(hass: HomeAssistant) -> None:
    """Test a home without a Supervisor has no host to reboot."""
    assert _read(hass, Lasts(hass))[REBOOT_WAITING] == NOTHING_TO_LOOK_AT


async def test_no_reboot_waiting(hass: HomeAssistant) -> None:
    """Test a Supervisor without a reboot waiting passes."""
    with_supervisor(hass)

    assert _read(hass, Lasts(hass))[REBOOT_WAITING] == PASSED


@pytest.mark.parametrize("with_repair", [True, False])
async def test_a_reboot_waiting_counts_after_a_day(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    with_repair: bool,  # noqa: FBT001
) -> None:
    """Test a reboot is a finding once it waited a day, with a repair or not."""
    lasts = Lasts(hass)
    with_supervisor(hass)
    _ask_for_a_reboot(hass, with_repair=with_repair)
    assert _read(hass, lasts)[REBOOT_WAITING] == PASSED

    freezer.tick(timedelta(hours=23, minutes=59))
    assert _read(hass, lasts)[REBOOT_WAITING] == PASSED

    freezer.tick(timedelta(minutes=1))
    assert _read(hass, lasts)[REBOOT_WAITING] == FAILED


async def test_a_reboot_waiting_counts_after_the_hours_somebody_set(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a reboot is a finding once it waited the hours set."""
    async_get_settings(hass).async_set_numbers({HAPPINESS_COUNTS_AFTER_HOURS: 3})
    lasts = Lasts(hass)
    with_supervisor(hass)
    _ask_for_a_reboot(hass)
    _read(hass, lasts)

    freezer.tick(timedelta(hours=2, minutes=59))
    assert _read(hass, lasts)[REBOOT_WAITING] == PASSED

    freezer.tick(timedelta(minutes=1))
    assert _read(hass, lasts)[REBOOT_WAITING] == FAILED


async def test_a_reboot_waiting_says_when_it_counts(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test the reboot flag says when it counts, until it does."""
    lasts = Lasts(hass)
    with_supervisor(hass)
    _ask_for_a_reboot(hass)
    counts_at = dt_util.utcnow() + timedelta(days=1)

    assert _read(hass, lasts)[REBOOT_WAITING].waiting == (counts_at,)

    freezer.tick(timedelta(days=1))
    reading = _read(hass, lasts)[REBOOT_WAITING]
    assert reading == FAILED
    assert not reading.waiting


async def test_a_reboot_put_off_is_ignored(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a reboot the user put off in Home Assistant is ignored."""
    lasts = Lasts(hass)
    with_supervisor(hass)
    _ask_for_a_reboot(hass)
    system_state.async_dismiss(hass)
    assert _read(hass, lasts)[REBOOT_WAITING].waiting == ()
    freezer.tick(timedelta(hours=24))

    assert _read(hass, lasts)[REBOOT_WAITING] == IGNORED


async def test_a_reboot_issue_ignored_is_ignored(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a reboot whose repair the user ignored is ignored."""
    lasts = Lasts(hass)
    with_supervisor(hass)
    _ask_for_a_reboot(hass)
    ir.async_ignore_issue(hass, "hassio", _REBOOT_ISSUE, ignore=True)
    _read(hass, lasts)
    freezer.tick(timedelta(hours=24))

    assert _read(hass, lasts)[REBOOT_WAITING] == IGNORED


async def test_a_reboot_done_forgets_the_timer(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a reboot asked for again after the last was done waits its own day."""
    lasts = Lasts(hass)
    with_supervisor(hass)
    _ask_for_a_reboot(hass)
    _read(hass, lasts)
    freezer.tick(timedelta(hours=30))
    assert _read(hass, lasts)[REBOOT_WAITING] == FAILED

    _reboot_done(hass)
    assert _read(hass, lasts)[REBOOT_WAITING] == PASSED

    _ask_for_a_reboot(hass, _NEXT_REBOOT_ISSUE)
    assert _read(hass, lasts)[REBOOT_WAITING] == PASSED

    freezer.tick(timedelta(hours=23, minutes=59))
    assert _read(hass, lasts)[REBOOT_WAITING] == PASSED

    freezer.tick(timedelta(minutes=1))
    assert _read(hass, lasts)[REBOOT_WAITING] == FAILED


@pytest.mark.parametrize("with_repair", [True, False])
async def test_a_reboot_asked_again_between_reads_waits_a_day(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    with_repair: bool,  # noqa: FBT001
) -> None:
    """Test a reboot asked for again, with no read in between, is a new ask.

    Like one asked for while Spook was not loaded: no read saw the flag go
    down, but the ask is another one.
    """
    lasts = Lasts(hass)
    with_supervisor(hass)
    _ask_for_a_reboot(hass, with_repair=with_repair)
    _read(hass, lasts)
    freezer.tick(timedelta(hours=30))
    assert _read(hass, lasts)[REBOOT_WAITING] == FAILED

    _reboot_done(hass)
    _ask_for_a_reboot(hass, _NEXT_REBOOT_ISSUE, with_repair=with_repair)
    assert _read(hass, lasts)[REBOOT_WAITING] == PASSED

    freezer.tick(timedelta(hours=23, minutes=59))
    assert _read(hass, lasts)[REBOOT_WAITING] == PASSED

    freezer.tick(timedelta(minutes=1))
    assert _read(hass, lasts)[REBOOT_WAITING] == FAILED


async def test_a_reboot_before_the_supervisor_loaded_could_not_look(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a reboot says nothing while the Supervisor's entry is not loaded."""
    lasts = Lasts(hass)
    with_supervisor(hass, loaded=False)
    _ask_for_a_reboot(hass)
    _read(hass, lasts)
    freezer.tick(timedelta(hours=24))

    assert _read(hass, lasts)[REBOOT_WAITING] == COULD_NOT_LOOK


async def test_a_reboot_before_the_supervisor_was_read_could_not_look(
    hass: HomeAssistant,
) -> None:
    """Test no snapshot of the Supervisor's issues is no word on a reboot."""
    with_supervisor(hass, issues_read=False)
    system_state.async_set_host_reboot_required(hass, required=True)

    assert _read(hass, Lasts(hass))[REBOOT_WAITING] == COULD_NOT_LOOK


async def test_a_restart_keeps_how_long_a_reboot_waited(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_storage: dict[str, Any],
) -> None:
    """Test the timer stays over a restart, which does not reboot the host."""
    lasts = await async_load_lasts(hass)
    with_supervisor(hass)
    _ask_for_a_reboot(hass, with_repair=False)
    _read(hass, lasts)
    freezer.tick(timedelta(hours=12))

    restarted = await _restart_lasts(hass, lasts)
    assert set(hass_storage[STORAGE_KEY]["data"][REBOOT_WAITING]) == {_REBOOT_ISSUE}

    # A new instance, and the Supervisor reports the same ask into it again.
    _restart_home_assistant_state(hass)
    with_supervisor(hass)
    _ask_for_a_reboot(hass, with_repair=False)

    freezer.tick(timedelta(hours=11, minutes=59))
    assert _read(hass, restarted)[REBOOT_WAITING] == PASSED

    freezer.tick(timedelta(minutes=1))
    assert _read(hass, restarted)[REBOOT_WAITING] == FAILED


def test_the_supervisor_keeps_each_ask_by_its_uuid() -> None:
    """Test the hassio integration holds each issue by UUID, with its key."""
    assert "    issues: dict[UUID, Issue]\n" in _core(
        "components/hassio/coordinator.py"
    )

    issues = _core("components/hassio/issues.py")
    assert "    uuid: UUID\n" in issues
    assert '        return f"issue_{self.context}_{self.type}"\n' in issues
    assert f'ISSUE_KEY_SYSTEM_REBOOT_REQUIRED = "{REBOOT_REQUIRED}"' in (
        _core("components/hassio/const.py")
    )


def test_the_supervisor_mirrors_its_reboot_flag() -> None:
    """Test the hassio integration sets the reboot flag from its own issue."""
    source = _core("components/hassio/__init__.py")

    assert "system_state.async_set_host_reboot_required(" in source
    assert "issue.key == ISSUE_KEY_SYSTEM_REBOOT_REQUIRED" in source
