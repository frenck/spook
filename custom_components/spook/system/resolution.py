"""Spook - Your homie. What the tools about the Supervisor's resolution center share.

The Supervisor keeps its own list of what is wrong with the system: issues,
with suggestions that fix them, and the reasons it calls the system
unhealthy or unsupported. It hands out codes only. The words here say what
a code means, checked against the Supervisor's own checks and fixes, and
against the repairs Home Assistant's Supervisor integration shows for them.
A code without words here is shown as it is, never guessed at.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
from typing import TYPE_CHECKING, Final

from aiohasupervisor import SupervisorNotFoundError

from ..dashboards.tools import fingerprint

if TYPE_CHECKING:
    from aiohasupervisor import SupervisorClient
    from aiohasupervisor.models import Issue, ResolutionInfo, Suggestion

    from homeassistant.util.json import JsonObjectType

#: What an issue means, by its type. The Supervisor renamed a few from
#: "addon" to "app", and still hands the old names to clients of its older
#: API: both are here.
ISSUES: Final[dict[str, str]] = {
    "app_port_conflict": (
        "An app can not start: a port it uses is already taken on the host."
    ),
    "boot_fail": "An app that is set to start at boot failed to start.",
    "corrupt_docker": (
        "The Supervisor could not read a container. Docker's storage may be damaged."
    ),
    "corrupt_repository": "An app repository in the store is damaged or not valid.",
    "deprecated_addon": (
        "An installed app is marked deprecated by its developer: it is no "
        "longer maintained."
    ),
    "deprecated_arch_addon": (
        "An installed app only runs on architectures or machines Home "
        "Assistant no longer supports. It stops working in a future release."
    ),
    "deprecated_tcp_api_request": (
        "Something in Home Assistant calls the Supervisor's API in a way that "
        "is going away, often a command line or shell command, or a custom "
        "integration. The reference is one request it made."
    ),
    "detached_addon_missing": (
        "The repository an installed app came from is not in the store. The "
        "app gets no updates, and restoring it from a backup may fail."
    ),
    "detached_addon_removed": (
        "An installed app was removed from the repository it came from. It "
        "gets no updates, and restoring it from a backup may fail."
    ),
    "device_access_missing": (
        "A device was plugged in that an app may use, and the Supervisor "
        "could not hand it to the running app. A restart of the app does."
    ),
    "disabled_data_disk": (
        "A disk is attached that holds a data partition of Home Assistant OS "
        "that is not in use."
    ),
    "disk_lifetime": (
        "The data disk is past 90% of its expected lifespan, and may fail "
        "soon. Replace it."
    ),
    "dns_loop": "The DNS plugin found a loop in the DNS servers of the network.",
    "dns_server_failed": (
        "A DNS server the system is set to use does not answer. The "
        "reference is that server."
    ),
    "dns_server_ipv6_error": (
        "A DNS server the system is set to use fails on IPv6 lookups. The "
        "reference is that server."
    ),
    "docker_config": (
        "The default container setup of Home Assistant, apps or plugins "
        "changed. The ones affected need a rebuild, which restarts them."
    ),
    "docker_ratelimit": (
        "Docker Hub refused a download: too many without being logged in."
    ),
    "duplicate_os_installation": (
        "More than one disk holds a Home Assistant OS installation."
    ),
    "fatal_error": (
        "Something the Supervisor manages failed hard: Home Assistant did "
        "not start, a plugin did not load, or an app repository could not be "
        "read."
    ),
    "free_space": (
        "The data disk has 2 GB free or less. Backups and updates can fail."
    ),
    "ipv4_connection_problem": (
        "A network interface is set to use IPv4, and did not get an address "
        "or connection. The reference is the interface."
    ),
    "missing_image": "The container image of an app is missing.",
    "mount_failed": (
        "Network storage could not be connected. The reference is its name."
    ),
    "multiple_data_disks": (
        "Another disk holds a data partition of a Home Assistant OS "
        "installation. Home Assistant may pick the wrong one at the next boot."
    ),
    "no_current_backup": "There is no recent full backup.",
    "ntp_sync_failed": (
        "The time servers could not be reached, and the clock was more than "
        "an hour off. It was corrected, and time sync was paused."
    ),
    "pwned": (
        "An app's options hold a password or secret that is known from data breaches."
    ),
    "reboot_required": "A setting changed that takes a reboot of the system.",
    "rpi_firmware_update_blocked": (
        "The Raspberry Pi firmware can not be updated from the disk this "
        "system boots from."
    ),
    "systemd_unit_failed": (
        "A service of the host operating system failed. The reference is the service."
    ),
    "update_failed": "An update failed. The reference is the version it went for.",
    "update_rollback": (
        "An update failed, and it went back to the version before. The "
        "reference is the version that failed."
    ),
}
ISSUES |= {
    "deprecated_app": ISSUES["deprecated_addon"],
    "deprecated_arch_app": ISSUES["deprecated_arch_addon"],
    "detached_app_missing": ISSUES["detached_addon_missing"],
    "detached_app_removed": ISSUES["detached_addon_removed"],
}

#: Why the Supervisor calls the system unhealthy. Unhealthy blocks updates
#: and installs until it is fixed.
UNHEALTHY: Final[dict[str, str]] = {
    "data_filesystem_check_error": (
        "A file system check of the data partition failed, after a power loss "
        "or on failing storage."
    ),
    "docker": "Docker is set up wrong.",
    "docker_gateway_unprotected": (
        "The Supervisor could not set up the firewall rule that protects the "
        "Docker gateway."
    ),
    "duplicate_os_installation": (
        "More than one Home Assistant OS installation was found."
    ),
    "oserror_bad_message": "The operating system reported the error: Bad message.",
    "os_filesystem_check_error": (
        "A file system check of an operating system partition failed, after "
        "a power loss or on failing storage."
    ),
    "privileged": "The Supervisor has no privileged access to Docker.",
    "setup": "Setting up the system did not finish.",
    "supervisor": "Updating the Supervisor to its latest version failed.",
    "untrusted": "Code or container images that are not trusted are in use.",
}

#: Why the Supervisor calls the system unsupported. Unsupported keeps
#: working, without help from the Home Assistant project.
UNSUPPORTED: Final[dict[str, str]] = {
    "apparmor": "AppArmor does not work right, so apps run unprotected.",
    "cgroup_version": "Docker uses a version of CGroup that is not supported.",
    "connectivity_check": (
        "The connectivity check is off, so it is not known when the internet "
        "is reachable."
    ),
    "dbus": ("D-Bus does not work right, so the Supervisor can not talk to the host."),
    "dns_server": ("The DNS server does not work right, and the fallback DNS is off."),
    "docker_configuration": "The Docker daemon runs in an unexpected way.",
    "docker_version": "Docker is out of date.",
    "home_assistant_core_custom_image": (
        "Home Assistant runs from a custom container image, not the official one."
    ),
    "home_assistant_core_version": "The version of Home Assistant is not supported.",
    "job_conditions": (
        "Protections that guard against failures and breakage are switched off."
    ),
    "lxc": "It runs in an LXC container.",
    "network_manager": "NetworkManager is missing, not running, or set up wrong.",
    "os": "The operating system is not one that is tested with the Supervisor.",
    "os_agent": "OS Agent is missing, not running, or set up wrong.",
    "os_version": "The version of Home Assistant OS is not supported.",
    "privileged": "The Supervisor has no privileged access to Docker.",
    "restart_policy": (
        "A container has a restart policy that can cause trouble at startup."
    ),
    "software": "Software from outside Home Assistant was found on the host.",
    "supervisor_version": (
        "The Supervisor is out of date, and updating itself is switched off."
    ),
    "system_architecture": "The CPU architecture is no longer supported.",
    "systemd": "systemd is missing, not running, or set up wrong.",
    "systemd_journal": (
        "The systemd journal, or its gateway, is missing, not running, or set up wrong."
    ),
    "systemd_resolved": ("systemd-resolved is missing, not running, or set up wrong."),
    "virtualization_image": (
        "The Home Assistant OS image in use is not the one for a virtual machine."
    ),
}


@dataclass(frozen=True, slots=True)
class Fix:
    """What applying a suggestion does, as the Supervisor's fix does it."""

    #: What happens, in plain words.
    does: str
    #: What goes down for a moment, or None when nothing restarts.
    restarts: str | None = None


#: What applying a suggestion does, by where it is and its type. The same
#: type does something else elsewhere: removing an app is not removing a
#: repository. A suggestion not in here is one Spook can not describe, and
#: does not apply.
FIXES: Final[dict[tuple[str, str], Fix]] = {
    ("addon", "clear_port_config"): Fix(
        "Switches off the app's mapping of the port that is taken, then "
        "starts the app.",
    ),
    ("addon", "disable_boot"): Fix("Switches off starting the app at boot."),
    ("addon", "execute_rebuild"): Fix(
        "Rebuilds the app's container. A running app restarts; a stopped "
        "one is rebuilt at its next start.",
        restarts="the app",
    ),
    ("addon", "execute_remove"): Fix(
        "Uninstalls the app, and deletes everything in its data folder. Only "
        "a backup brings that back.",
        restarts="the app, for good",
    ),
    ("addon", "execute_repair"): Fix(
        "Downloads or builds the app's missing container image again."
    ),
    ("addon", "execute_restart"): Fix(
        "Stops the app and starts it again.", restarts="the app"
    ),
    ("addon", "execute_start"): Fix("Starts the app."),
    ("core", "execute_rebuild"): Fix(
        "Rebuilds Home Assistant's container. A running Home Assistant "
        "restarts, and this conversation with it.",
        restarts="Home Assistant",
    ),
    ("mount", "execute_reload"): Fix("Tries to connect the network storage again."),
    ("mount", "execute_remove"): Fix(
        "Removes the network storage from Home Assistant. What is on the "
        "storage device stays. Backups, apps and media that use it lose it."
    ),
    ("mount", "move_local_data"): Fix(
        "Moves the local files in the way of the network storage to a "
        "folder named after it with _local_recovery, and connects it again. "
        "No file is deleted."
    ),
    ("plugin", "execute_rebuild"): Fix(
        "Rebuilds the plugin's container, which restarts it.",
        restarts="the plugin",
    ),
    ("store", "execute_reload"): Fix("Reads the app repository again."),
    ("store", "execute_remove"): Fix(
        "Removes the app repository from the store. The Supervisor refuses "
        "while an app from it is installed."
    ),
    ("store", "execute_reset"): Fix(
        "Deletes the app repository's copy and downloads it again."
    ),
    ("system", "adopt_data_disk"): Fix(
        "Makes the other disk the data disk, marks the current one inactive, "
        "and reboots. Home Assistant comes back with what is on the other "
        "disk, not what it has now.",
        restarts="the whole system",
    ),
    ("system", "clear_full_backup"): Fix(
        "Deletes the older full backups, and keeps the two newest."
    ),
    ("system", "create_full_backup"): Fix("Makes a full backup."),
    ("system", "enable_ntp"): Fix("Switches time sync with time servers on again."),
    ("system", "execute_reboot"): Fix(
        "Reboots the machine. Home Assistant and every app are gone for a "
        "few minutes, and this conversation ends.",
        restarts="the whole system",
    ),
    ("system", "execute_rebuild"): Fix(
        "Rebuilds every container whose setup is out of date: Home "
        "Assistant, apps and plugins. Running ones restart.",
        restarts="Home Assistant, apps or plugins whose setup is out of date",
    ),
    ("system", "execute_reset"): Fix(
        "Clears the failed state of the host service, without starting it."
    ),
    ("system", "execute_restart"): Fix(
        "Restarts the host service.", restarts="the host service"
    ),
    ("system", "rename_data_disk"): Fix(
        "Renames the data partition on the other disk, so Home Assistant OS "
        "does not take it for its data disk. Nothing on it is deleted."
    ),
}


def fix_for(suggestion: Suggestion) -> Fix | None:
    """Return what applying the suggestion does, None when Spook can not say."""
    return FIXES.get((str(suggestion.context), str(suggestion.type)))


def issue_row(issue: Issue, suggestions: list[Suggestion]) -> JsonObjectType:
    """Return an issue, what it means, and the suggestions that fix it."""
    return {
        "uuid": issue.uuid.hex,
        "type": str(issue.type),
        "context": str(issue.context),
        "reference": issue.reference,
        "reference_extra": issue.reference_extra,
        "explanation": ISSUES.get(str(issue.type)),
        "suggestions": [suggestion_row(suggestion) for suggestion in suggestions],
    }


def suggestion_row(suggestion: Suggestion) -> JsonObjectType:
    """Return a suggestion, and what applying it does."""
    fix = fix_for(suggestion)
    return {
        "uuid": suggestion.uuid.hex,
        "type": str(suggestion.type),
        "context": str(suggestion.context),
        "reference": suggestion.reference,
        "reference_extra": suggestion.reference_extra,
        "does": fix.does if fix is not None else None,
        "restarts": fix.restarts if fix is not None else None,
        "applied_by_itself": suggestion.auto,
    }


def reasons(codes: list[str], words: dict[str, str]) -> list[JsonObjectType]:
    """Return unhealthy or unsupported reasons, with what each means."""
    return [
        {"reason": str(code), "explanation": words.get(str(code))} for code in codes
    ]


@dataclass(frozen=True, slots=True)
class Resolution:
    """The resolution center at one moment, its suggestions by issue."""

    info: ResolutionInfo
    #: The suggestions of each issue, by the issue's UUID as hex.
    by_issue: dict[str, list[Suggestion]]

    def issues_of(self, suggestion: Suggestion) -> list[Issue]:
        """Return the issues a suggestion fixes."""
        return [
            issue
            for issue in self.info.issues
            if any(
                found.uuid == suggestion.uuid
                for found in self.by_issue.get(issue.uuid.hex, ())
            )
        ]

    def without_issue(self) -> list[Suggestion]:
        """Return the suggestions that fix no issue the list holds."""
        linked = {
            suggestion.uuid
            for suggestions in self.by_issue.values()
            for suggestion in suggestions
        }
        return [
            suggestion
            for suggestion in self.info.suggestions
            if suggestion.uuid not in linked
        ]


async def _async_suggestions(
    client: SupervisorClient, issue: Issue
) -> list[Suggestion]:
    """Return the suggestions of an issue, none for one that just went away."""
    try:
        return await client.resolution.suggestions_for_issue(issue.uuid)
    except SupervisorNotFoundError:
        return []


async def async_resolution(client: SupervisorClient) -> Resolution:
    """Return the resolution center, with which suggestion fixes which issue.

    Raises SupervisorError when the Supervisor does not answer.
    """
    info = await client.resolution.info()
    found = await asyncio.gather(
        *(_async_suggestions(client, issue) for issue in info.issues)
    )
    return Resolution(
        info=info,
        by_issue={
            issue.uuid.hex: suggestions
            for issue, suggestions in zip(info.issues, found, strict=True)
        },
    )


def suggestion_token(action: str, suggestion: Suggestion, issues: list[Issue]) -> str:
    """Return the confirm token of applying or dismissing one suggestion.

    Of what the person was shown: the suggestion, what it is for, and the
    issues it fixes. Not whether it is applied by itself, which says
    nothing about what it does. An issue's extra reference included: for
    some fixes, like clear_port_config, it says what the fix changes.
    """
    return fingerprint(
        [
            action,
            suggestion.uuid.hex,
            str(suggestion.type),
            str(suggestion.context),
            suggestion.reference,
            suggestion.reference_extra,
            sorted(
                [
                    issue.uuid.hex,
                    str(issue.type),
                    issue.reference,
                    issue.reference_extra,
                ]
                for issue in issues
            ),
        ]
    )
