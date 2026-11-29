"""Spook - Your homie. The issues a check with a name reads, so none counts twice.

Repairs from integrations is every other error Home Assistant shows. What a
named check reads is claimed here, also for the checks not built yet, so the
number does not move the day one of them lands.

The ids are Home Assistant's own, from the version Spook needs at least.
"""

from __future__ import annotations

from types import MappingProxyType
from typing import TYPE_CHECKING, Final

from homeassistant.helpers import issue_registry as ir

if TYPE_CHECKING:
    from collections.abc import Callable


def _translation_key_starts(issue: ir.IssueEntry, prefix: str) -> bool:
    """Return whether the translation key of an issue starts with this."""
    return (issue.translation_key or "").startswith(prefix)


def is_automation_not_loading(issue: ir.IssueEntry) -> bool:
    """Return whether an issue is an automation that did not validate.

    One per automation, with the way it failed in the key, like
    `validation_failed_schema` (`components/automation/entity.py:221-228`).
    The domain raises other issues too, like an action that was not there
    (`:633-643`): the key tells them apart.
    """
    return issue.domain == "automation" and _translation_key_starts(
        issue, "validation_"
    )


def is_script_not_loading(issue: ir.IssueEntry) -> bool:
    """Return whether an issue is a script that did not validate.

    The same shape (`components/script/entity.py:200`).
    """
    return issue.domain == "script" and _translation_key_starts(issue, "validation_")


def is_reauth_waiting(issue: ir.IssueEntry) -> bool:
    """Return whether an issue is an integration asking to log in again.

    Raised once a reauth flow shows a step, as
    `config_entry_reauth_<domain>_<entry_id>` (`config_entries.py:1495-1507`),
    and gone with the flow (`config_entries.py:1782-1783`).
    """
    return issue.domain == "homeassistant" and issue.issue_id.startswith(
        "config_entry_reauth_"
    )


def is_integration_missing(issue: ir.IssueEntry) -> bool:
    """Return whether an issue is an integration whose code is gone.

    Raised as `integration_not_found.<domain>` when config entries exist for
    it, never in safe mode (`setup.py:287-300`).
    """
    return issue.domain == "homeassistant" and issue.issue_id.startswith(
        "integration_not_found."
    )


def _is_supervisor_unhealthy(issue: ir.IssueEntry) -> bool:
    """Return whether an issue is the Supervisor calling the system unhealthy.

    `unhealthy_system_<reason>`, critical (`components/hassio/coordinator.py:345-354`).
    Docker exposed reads two of these reasons, so this claims them for it too.
    """
    return issue.domain == "hassio" and issue.issue_id.startswith("unhealthy_system_")


def _is_supervisor_issue(translation_key: str) -> Callable[[ir.IssueEntry], bool]:
    """Return a test for a Supervisor issue of one kind.

    The Supervisor files these under a UUID, with its own key of the kind as
    the translation key (`components/hassio/coordinator.py:428-436`).
    """

    def is_finding(issue: ir.IssueEntry) -> bool:
        return issue.domain == "hassio" and issue.translation_key == translation_key

    return is_finding


def _is_under_voltage(issue: ir.IssueEntry) -> bool:
    """Return whether an issue is the Raspberry Pi reporting under-voltage.

    `under_voltage_detected`, critical, there until somebody confirms it
    (`components/rpi_power/__init__.py:24-33`, `const.py:5`).
    """
    return issue.domain == "rpi_power" and issue.issue_id == "under_voltage_detected"


def _is_storage_corruption(issue: ir.IssueEntry) -> bool:
    """Return whether an issue is a storage file Home Assistant could not read.

    `storage_corruption_<key>_<time>`, critical (`helpers/storage.py:458-473`).
    """
    return issue.domain == "homeassistant" and issue.issue_id.startswith(
        "storage_corruption_"
    )


def _is_database_problem(issue: ir.IssueEntry) -> bool:
    """Return whether an issue is the recorder saying its database is in trouble.

    Both of its critical ones: a known MariaDB regression and a backup out of
    resources (`components/recorder/util.py:599-606`, `:617-624`).
    """
    return issue.domain == "recorder" and issue.severity is ir.IssueSeverity.CRITICAL


def _is_automatic_backup_failed(issue: ir.IssueEntry) -> bool:
    """Return whether an issue is the automatic backup that failed.

    One issue, whatever went wrong: that goes in the translation key
    (`components/backup/manager.py:1547-1561`).
    """
    return issue.domain == "backup" and issue.issue_id == "automatic_backup_failed"


# The reasons the Supervisor gives for a version it no longer supports:
# Core, the Operating System, and the Supervisor itself
# (`components/hassio/strings.json:325`, `:349`, `:361`).
_UNSUPPORTED_VERSIONS: Final = frozenset(
    {
        "unsupported_system_home_assistant_core_version",
        "unsupported_system_os_version",
        "unsupported_system_supervisor_version",
    }
)


def _is_unsupported_version(issue: ir.IssueEntry) -> bool:
    """Return whether an issue is the Supervisor calling a version unsupported.

    `unsupported_system_<reason>`, a warning, raised again on every refresh
    of the Supervisor's issues (`components/hassio/coordinator.py:356-378`).
    By the issue ID: the translation key falls back to a plain `unsupported`
    for a reason Home Assistant has no text for yet (`:362-367`).
    """
    return issue.domain == "hassio" and issue.issue_id in _UNSUPPORTED_VERSIONS


# What each integration says when a firmware or a server is too old for it,
# by domain and translation key. Shelly raises one of two keys, depending on
# whether it can update the device itself (`components/shelly/repairs.py:82-96`).
# Matter and Z-Wave JS raise theirs when they cannot set up against their
# server (`components/matter/__init__.py:112-125`,
# `components/zwave_js/__init__.py:212-224`). ESPHome raises its own for a
# Bluetooth proxy on firmware older than it needs
# (`components/esphome/manager.py:197-228`).
_FIRMWARE_REJECTED: Final = frozenset(
    {
        ("shelly", "unsupported_firmware"),
        ("shelly", "unsupported_firmware_fixable"),
        ("matter", "server_version_version_too_old"),
        ("zwave_js", "invalid_server_version"),
        ("esphome", "ble_firmware_outdated"),
    }
)


def _is_firmware_rejected(issue: ir.IssueEntry) -> bool:
    """Return whether an issue is an integration rejecting a firmware as too old.

    Not a firmware that is deprecated: that works today, and says when it
    stops to.
    """
    return (issue.domain, issue.translation_key) in _FIRMWARE_REJECTED


# The marketplace raises these for a download that waits for a restart
# (`components/marketplace/repositories/integration.py:212`, `:260`).
_RESTART_REQUIRED: Final = frozenset({"restart_required", "restart_required_uninstall"})


def _is_restart_waiting(issue: ir.IssueEntry) -> bool:
    """Return whether an issue is something waiting for a restart.

    From the marketplace only: another integration can use the same key for
    a restart of something else, like a device of its own.
    """
    return issue.domain == "marketplace" and issue.translation_key in _RESTART_REQUIRED


#: What each check with a name reads from the issue registry, by its key.
CLAIMS: Final = MappingProxyType(
    {
        "automations_not_loading": is_automation_not_loading,
        "scripts_not_loading": is_script_not_loading,
        "integration_needs_reauth": is_reauth_waiting,
        "integration_missing": is_integration_missing,
        "supervisor_unhealthy": _is_supervisor_unhealthy,
        "low_disk_space": _is_supervisor_issue("issue_system_free_space"),
        "disk_wearing_out": _is_supervisor_issue("issue_system_disk_lifetime"),
        "app_failed_to_start": _is_supervisor_issue("issue_addon_boot_fail"),
        "under_voltage": _is_under_voltage,
        "storage_corruption": _is_storage_corruption,
        "database": _is_database_problem,
        "automatic_backup_works": _is_automatic_backup_failed,
        "unsupported_versions": _is_unsupported_version,
        "firmware_rejected": _is_firmware_rejected,
        "restart_waiting": _is_restart_waiting,
        "reboot_waiting": _is_supervisor_issue("issue_system_reboot_required"),
    }
)


def is_claimed(issue: ir.IssueEntry) -> bool:
    """Return whether a check with a name reads this issue."""
    return any(claim(issue) for claim in CLAIMS.values())
