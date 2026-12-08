"""Tests for the spook__apply_suggestion tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING
from uuid import UUID

from aiohasupervisor import SupervisorError

from custom_components.spook.system.resolution import FIXES
import pytest
from tests.ectoplasms.hassio.conftest import issue, suggestion

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from tests.ectoplasms.hassio.conftest import CallTool, Supervisor

_NAME = "spook__apply_suggestion"

MOUNT_ISSUE = "11111111111111111111111111111111"
RELOAD = "22222222222222222222222222222222"
REMOVE = "33333333333333333333333333333333"
LOGIN = "44444444444444444444444444444444"
RATE_ISSUE = "55555555555555555555555555555555"
PORT_ISSUE = "66666666666666666666666666666666"
CLEAR = "77777777777777777777777777777777"


@pytest.fixture
def troubled(supervisor: Supervisor) -> Supervisor:
    """Give the system a failed network storage, and a Docker Hub refusal."""
    supervisor.issues = [
        issue("mount_failed", MOUNT_ISSUE, "mount", reference="nas"),
        issue("docker_ratelimit", RATE_ISSUE, "system"),
    ]
    supervisor.suggestions = [
        suggestion("execute_reload", RELOAD, "mount", reference="nas"),
        suggestion("execute_remove", REMOVE, "mount", reference="nas"),
        suggestion("registry_login", LOGIN, "system"),
    ]
    supervisor.fixes = {MOUNT_ISSUE: [RELOAD, REMOVE], RATE_ISSUE: [LOGIN]}
    return supervisor


async def test_tells_first_then_applies(
    hass_admin_user: MockUser, call: CallTool, troubled: Supervisor
) -> None:
    """Test the first call changes nothing, and the confirm applies it."""
    shown = await call(_NAME, hass_admin_user, suggestion=REMOVE)

    assert not shown.error
    assert shown.data["action"] == "nothing_done"
    assert shown.data["what_happens"] == FIXES["mount", "execute_remove"].does
    assert shown.data["suggestion"]["reference"] == "nas"
    assert [row["uuid"] for row in shown.data["fixes_issues"]] == [MOUNT_ISSUE]
    assert troubled.resolved == []

    done = await call(
        _NAME, hass_admin_user, suggestion=REMOVE, confirm=shown.data["confirm"]
    )

    assert not done.error
    assert done.data["action"] == "applied"
    assert troubled.resolved == [("applied", UUID(REMOVE))]
    assert [item["uuid"] for item in troubled.issues] == [RATE_ISSUE]


async def test_uuid_with_dashes(
    hass_admin_user: MockUser, call: CallTool, troubled: Supervisor
) -> None:
    """Test a uuid written with dashes is the same suggestion."""
    shown = await call(_NAME, hass_admin_user, suggestion=str(UUID(RELOAD)))

    assert shown.data["suggestion"]["uuid"] == RELOAD
    done = await call(
        _NAME,
        hass_admin_user,
        suggestion=str(UUID(RELOAD)),
        confirm=shown.data["confirm"],
    )
    assert troubled.resolved == [("applied", UUID(RELOAD))]
    assert not done.error


async def test_dismiss(
    hass_admin_user: MockUser, call: CallTool, troubled: Supervisor
) -> None:
    """Test dismissing drops the suggestion, and leaves its issue."""
    shown = await call(_NAME, hass_admin_user, suggestion=REMOVE, dismiss=True)

    assert shown.data["what_happens"].startswith("Dismisses the suggestion")
    done = await call(
        _NAME,
        hass_admin_user,
        suggestion=REMOVE,
        dismiss=True,
        confirm=shown.data["confirm"],
    )

    assert done.data["action"] == "dismissed"
    assert troubled.resolved == [("dismissed", UUID(REMOVE))]
    assert [item["uuid"] for item in troubled.issues] == [MOUNT_ISSUE, RATE_ISSUE]


async def test_token_of_dismiss_does_not_apply(
    hass_admin_user: MockUser, call: CallTool, troubled: Supervisor
) -> None:
    """Test agreeing to a dismiss is not agreeing to apply it."""
    shown = await call(_NAME, hass_admin_user, suggestion=REMOVE, dismiss=True)

    result = await call(
        _NAME, hass_admin_user, suggestion=REMOVE, confirm=shown.data["confirm"]
    )

    assert result.error
    assert "Nothing was done" in result.data["error"]
    assert troubled.resolved == []


async def test_token_of_another_suggestion(
    hass_admin_user: MockUser, call: CallTool, troubled: Supervisor
) -> None:
    """Test the token of a harmless suggestion does not apply another."""
    shown = await call(_NAME, hass_admin_user, suggestion=RELOAD)

    result = await call(
        _NAME, hass_admin_user, suggestion=REMOVE, confirm=shown.data["confirm"]
    )

    assert result.error
    assert troubled.resolved == []


async def test_changed_since(
    hass_admin_user: MockUser, call: CallTool, troubled: Supervisor
) -> None:
    """Test a suggestion that changed since it was shown is refused."""
    shown = await call(_NAME, hass_admin_user, suggestion=REMOVE)
    troubled.suggestions[1] = suggestion(
        "execute_remove", REMOVE, "mount", reference="media"
    )

    result = await call(
        _NAME, hass_admin_user, suggestion=REMOVE, confirm=shown.data["confirm"]
    )

    assert result.error
    assert "Nothing was done" in result.data["error"]
    assert troubled.resolved == []


async def test_the_port_a_fix_frees_is_shown_and_bound(
    hass_admin_user: MockUser, call: CallTool, supervisor: Supervisor
) -> None:
    """Test the issue's extra reference is shown, and a change of it refused.

    For clear_port_config, it is the port that is taken: what the fix
    switches off.
    """
    supervisor.issues = [
        issue(
            "addon_port_conflict",
            PORT_ISSUE,
            "addon",
            reference="core_mosquitto",
            reference_extra={"port": 1883},
        )
    ]
    supervisor.suggestions = [
        suggestion("clear_port_config", CLEAR, "addon", reference="core_mosquitto")
    ]
    supervisor.fixes = {PORT_ISSUE: [CLEAR]}

    shown = await call(_NAME, hass_admin_user, suggestion=CLEAR)

    assert shown.data["fixes_issues"][0]["reference_extra"] == {"port": 1883}

    supervisor.issues[0] = issue(
        "addon_port_conflict",
        PORT_ISSUE,
        "addon",
        reference="core_mosquitto",
        reference_extra={"port": 8883},
    )
    result = await call(
        _NAME, hass_admin_user, suggestion=CLEAR, confirm=shown.data["confirm"]
    )

    assert result.error
    assert "Nothing was done" in result.data["error"]
    assert supervisor.resolved == []


async def test_gone_since(
    hass_admin_user: MockUser, call: CallTool, troubled: Supervisor
) -> None:
    """Test a suggestion the Supervisor dropped since is said to be gone."""
    shown = await call(_NAME, hass_admin_user, suggestion=REMOVE)
    troubled.suggestions = troubled.suggestions[:1]

    result = await call(
        _NAME, hass_admin_user, suggestion=REMOVE, confirm=shown.data["confirm"]
    )

    assert result.error
    assert "has no suggestion" in result.data["error"]
    assert troubled.resolved == []


async def test_not_a_uuid(
    hass_admin_user: MockUser, call: CallTool, troubled: Supervisor
) -> None:
    """Test something that is no uuid is answered, not crashed on."""
    result = await call(_NAME, hass_admin_user, suggestion="reboot please")

    assert result.error
    assert "has no suggestion" in result.data["error"]
    assert troubled.resolved == []


async def test_unknown_fix_is_not_applied(
    hass_admin_user: MockUser, call: CallTool, troubled: Supervisor
) -> None:
    """Test a suggestion Spook can not describe gets no token, and is refused."""
    shown = await call(_NAME, hass_admin_user, suggestion=LOGIN)

    assert not shown.error
    assert "confirm" not in shown.data
    assert "can not say" in shown.data["what_happens"]

    result = await call(_NAME, hass_admin_user, suggestion=LOGIN, confirm="anything")

    assert result.error
    assert troubled.resolved == []


async def test_unknown_fix_can_be_dismissed(
    hass_admin_user: MockUser, call: CallTool, troubled: Supervisor
) -> None:
    """Test a suggestion Spook can not describe can still be dismissed."""
    shown = await call(_NAME, hass_admin_user, suggestion=LOGIN, dismiss=True)

    done = await call(
        _NAME,
        hass_admin_user,
        suggestion=LOGIN,
        dismiss=True,
        confirm=shown.data["confirm"],
    )

    assert done.data["action"] == "dismissed"
    assert troubled.resolved == [("dismissed", UUID(LOGIN))]


async def test_fix_fails(
    hass_admin_user: MockUser, call: CallTool, troubled: Supervisor
) -> None:
    """Test a fix the Supervisor fails at is said so."""
    troubled.failing_writes["apply_suggestion"] = SupervisorError(
        "Can't mount nas: host is down"
    )
    shown = await call(_NAME, hass_admin_user, suggestion=RELOAD)

    result = await call(
        _NAME, hass_admin_user, suggestion=RELOAD, confirm=shown.data["confirm"]
    )

    assert result.error
    assert "fix failed: Can't mount nas: host is down" in result.data["error"]
    assert "may or may not be gone" in result.data["error"]
    assert "spook__system_issues before trying again" in result.data["error"]
    assert troubled.resolved == []
    assert RELOAD in [item["uuid"] for item in troubled.suggestions]


@pytest.mark.usefixtures("troubled")
async def test_admins_only(hass_read_only_user: MockUser, call: CallTool) -> None:
    """Test a user who is not an administrator is refused."""
    result = await call(_NAME, hass_read_only_user, suggestion=RELOAD)

    assert result.error


def test_every_fix_restarting_is_named() -> None:
    """Test the fixes that take something down say what."""
    restarting = {key for key, fix in FIXES.items() if fix.restarts is not None}

    assert {
        ("system", "execute_reboot"),
        ("system", "adopt_data_disk"),
        ("core", "execute_rebuild"),
        ("addon", "execute_restart"),
        ("addon", "execute_remove"),
    } <= restarting
