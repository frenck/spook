"""Tests for the spook__system_issues tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING

from custom_components.spook.system.resolution import FIXES, ISSUES
import pytest
from tests.ectoplasms.hassio.conftest import issue, suggestion

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from tests.ectoplasms.hassio.conftest import CallTool, Supervisor

_NAME = "spook__system_issues"

MOUNT_ISSUE = "11111111111111111111111111111111"
RELOAD = "22222222222222222222222222222222"
REMOVE = "33333333333333333333333333333333"
REBOOT_ISSUE = "44444444444444444444444444444444"
REBOOT = "55555555555555555555555555555555"
ORPHAN = "66666666666666666666666666666666"


@pytest.fixture
def troubled(supervisor: Supervisor) -> Supervisor:
    """Give the system a failed network storage, and a pending reboot."""
    supervisor.issues = [
        issue("mount_failed", MOUNT_ISSUE, "mount", reference="nas"),
        issue("reboot_required", REBOOT_ISSUE, "system"),
    ]
    supervisor.suggestions = [
        suggestion("execute_reload", RELOAD, "mount", reference="nas"),
        suggestion("execute_remove", REMOVE, "mount", reference="nas"),
        suggestion("execute_reboot", REBOOT, "system"),
    ]
    supervisor.fixes = {MOUNT_ISSUE: [RELOAD, REMOVE], REBOOT_ISSUE: [REBOOT]}
    return supervisor


@pytest.mark.usefixtures("troubled")
async def test_issues_with_their_suggestions(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test each issue comes explained, with the suggestions that fix it."""
    result = await call(_NAME, hass_admin_user)

    assert not result.error
    data = result.data
    assert data["healthy"] is True
    assert data["supported"] is True
    assert "other_suggestions" not in data

    mount, reboot = data["issues"]
    assert mount["uuid"] == MOUNT_ISSUE
    assert mount["type"] == "mount_failed"
    assert mount["reference"] == "nas"
    assert mount["explanation"] == ISSUES["mount_failed"]
    assert [row["uuid"] for row in mount["suggestions"]] == [RELOAD, REMOVE]
    remove = mount["suggestions"][1]
    # The same type does something else elsewhere: removing a mount.
    assert remove["does"] == FIXES["mount", "execute_remove"].does
    assert remove["restarts"] is None
    assert remove["applied_by_itself"] is False

    (row,) = reboot["suggestions"]
    assert row["uuid"] == REBOOT
    assert row["restarts"] == "the whole system"
    assert "note" not in data


async def test_unhealthy_and_unsupported(
    hass_admin_user: MockUser, call: CallTool, supervisor: Supervisor
) -> None:
    """Test the reasons come with what they mean, and an unknown one plainly."""
    supervisor.unhealthy = ["untrusted"]
    supervisor.unsupported = ["lxc", "something_new"]

    result = await call(_NAME, hass_admin_user)

    data = result.data
    assert data["healthy"] is False
    assert data["supported"] is False
    assert data["unhealthy_reasons"] == [
        {
            "reason": "untrusted",
            "explanation": (
                "Code or container images that are not trusted are in use."
            ),
        }
    ]
    assert data["unsupported_reasons"] == [
        {"reason": "lxc", "explanation": "It runs in an LXC container."},
        # Never guessed at.
        {"reason": "something_new", "explanation": None},
    ]
    assert "unhealthy_note" in data
    assert "unsupported_note" in data


async def test_legacy_and_new_names(
    hass_admin_user: MockUser, call: CallTool, supervisor: Supervisor
) -> None:
    """Test an issue is explained under its old name and its new one."""
    supervisor.issues = [
        issue("deprecated_addon", MOUNT_ISSUE, "addon", reference="core_ssh"),
        issue("deprecated_app", REBOOT_ISSUE, "addon", reference="x"),
    ]

    result = await call(_NAME, hass_admin_user)

    old, new = result.data["issues"]
    assert old["explanation"] is not None
    assert old["explanation"] == new["explanation"]


async def test_suggestion_without_issue(
    hass_admin_user: MockUser, call: CallTool, troubled: Supervisor
) -> None:
    """Test a suggestion that fixes no listed issue is still shown."""
    troubled.suggestions.append(suggestion("create_full_backup", ORPHAN, "system"))

    result = await call(_NAME, hass_admin_user)

    (orphan,) = result.data["other_suggestions"]
    assert orphan["uuid"] == ORPHAN
    assert orphan["does"] == "Makes a full backup."


async def test_unknown_suggestion(
    hass_admin_user: MockUser, call: CallTool, supervisor: Supervisor
) -> None:
    """Test a suggestion Spook can not describe says so, and nothing more."""
    supervisor.issues = [issue("docker_ratelimit", MOUNT_ISSUE, "system")]
    supervisor.suggestions = [suggestion("registry_login", RELOAD, "system")]
    supervisor.fixes = {MOUNT_ISSUE: [RELOAD]}

    result = await call(_NAME, hass_admin_user)

    (row,) = result.data["issues"][0]["suggestions"]
    assert row["does"] is None


async def test_issue_gone_while_looking(
    hass_admin_user: MockUser, call: CallTool, troubled: Supervisor
) -> None:
    """Test an issue that goes away between two questions does not fail the list."""
    troubled.vanishing = {REBOOT_ISSUE}

    result = await call(_NAME, hass_admin_user)

    assert not result.error
    mount, reboot = result.data["issues"]
    assert [row["uuid"] for row in mount["suggestions"]] == [RELOAD, REMOVE]
    assert reboot["suggestions"] == []
    # Its suggestion is still there, so it is shown on its own.
    assert [row["uuid"] for row in result.data["other_suggestions"]] == [REBOOT]


@pytest.mark.usefixtures("supervisor")
async def test_nothing_wrong(hass_admin_user: MockUser, call: CallTool) -> None:
    """Test a system without issues says so."""
    result = await call(_NAME, hass_admin_user)

    assert result.data["issues"] == []
    assert result.data["note"] == "The Supervisor finds nothing wrong."
