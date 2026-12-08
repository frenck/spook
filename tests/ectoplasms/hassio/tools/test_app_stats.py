"""Tests for the spook__app_stats tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING

from aiohasupervisor import SupervisorError
import pytest
from tests.tool_helpers import SPOOK_CREDIT
from tests.ectoplasms.hassio.conftest import installed_app, stats

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from tests.ectoplasms.hassio.conftest import CallTool, Supervisor

_NAME = "spook__app_stats"


@pytest.fixture
def running(supervisor: Supervisor) -> Supervisor:
    """Install four apps: three running, of which one can not be read."""
    supervisor.installed = {
        "core_mosquitto": installed_app("core_mosquitto", "Mosquitto broker"),
        "core_ssh": installed_app("core_ssh", "Terminal & SSH"),
        "a0d7b954_vscode": installed_app("a0d7b954_vscode", "Studio Code Server"),
        "core_samba": installed_app("core_samba", "Samba share", state="stopped"),
    }
    supervisor.stats = {
        "core_mosquitto": stats(50 * 1024**2),
        "core_ssh": SupervisorError("Can't read stats"),
        "a0d7b954_vscode": stats(800 * 1024**2, cpu_percent=7.86),
    }
    return supervisor


async def test_heaviest_first(
    hass_admin_user: MockUser, call: CallTool, running: Supervisor
) -> None:
    """Test every running app, heaviest on memory first, in units people read."""
    result = await call(_NAME, hass_admin_user)

    assert not result.error
    assert result.data["total"] == 3  # noqa: PLR2004
    assert result.data["apps"] == [
        {
            "slug": "a0d7b954_vscode",
            "name": "Studio Code Server",
            "cpu_percent": 7.9,
            "memory_used": "800.0 MiB",
            "memory_limit": "4.0 GiB",
            "memory_percent": 12.3,
            "network_received": "1.5 KiB",
            "network_sent": "512 B",
            "disk_read": "10.0 MiB",
            "disk_written": "0 B",
            "disk_used": "2.0 GiB",
        },
        {
            "slug": "core_mosquitto",
            "name": "Mosquitto broker",
            "cpu_percent": 1.2,
            "memory_used": "50.0 MiB",
            "memory_limit": "4.0 GiB",
            "memory_percent": 12.3,
            "network_received": "1.5 KiB",
            "network_sent": "512 B",
            "disk_read": "10.0 MiB",
            "disk_written": "0 B",
            "disk_used": "1.0 MiB",
        },
    ]
    # One that could not be read is listed, not dropped.
    assert result.data["could_not_read"] == [
        {
            "slug": "core_ssh",
            "name": "Terminal & SSH",
            "error": "could not read: Can't read stats",
        }
    ]
    # A stopped app is not asked.
    assert "core_samba" not in running.asked_for_stats


@pytest.mark.usefixtures("running")
async def test_limit_keeps_what_could_not_be_read(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a limit cuts the list, never the apps that could not be read."""
    result = await call(_NAME, hass_admin_user, limit=1)

    assert [row["slug"] for row in result.data["apps"]] == ["a0d7b954_vscode"]
    assert "an offset of 1 for the rest of the 2 apps" in result.data["next"]
    assert len(result.data["could_not_read"]) == 1


@pytest.mark.usefixtures("running")
async def test_offset_pages_on(hass_admin_user: MockUser, call: CallTool) -> None:
    """Test an offset hands out the next page, and says when that was all."""
    result = await call(_NAME, hass_admin_user, limit=1, offset=1)

    assert [row["slug"] for row in result.data["apps"]] == ["core_mosquitto"]
    assert result.data["next"] == "That is all of them."
    # Every page says which could not be read.
    assert len(result.data["could_not_read"]) == 1


async def test_one_app(
    hass_admin_user: MockUser, call: CallTool, running: Supervisor
) -> None:
    """Test one app by name asks the Supervisor about that one only."""
    result = await call(_NAME, hass_admin_user, app="Mosquitto broker")

    assert [row["slug"] for row in result.data["apps"]] == ["core_mosquitto"]
    assert running.asked_for_stats == ["core_mosquitto"]


@pytest.mark.usefixtures("running")
async def test_one_app_that_is_stopped(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a stopped app is said to be stopped, not shown as using nothing."""
    result = await call(_NAME, hass_admin_user, app="core_samba")

    assert not result.error
    assert result.data["apps"] == []
    assert "is stopped" in result.data["hint"]


@pytest.mark.usefixtures("running")
async def test_unknown_app(hass_admin_user: MockUser, call: CallTool) -> None:
    """Test an app that is not installed is an error, with the close names."""
    result = await call(_NAME, hass_admin_user, app="samba")

    assert result.error
    assert "No app installed goes by 'samba'" in result.data["error"]
    assert result.data["did_you_mean"] == [
        {"slug": "core_samba", "name": "Samba share"}
    ]


@pytest.mark.usefixtures("supervisor")
async def test_nothing_running(hass_admin_user: MockUser, call: CallTool) -> None:
    """Test no running app is an answer, not an error."""
    result = await call(_NAME, hass_admin_user)

    assert not result.error
    assert result.data == {
        "total": 0,
        "apps": [],
        "hint": "No app is running.",
        "credit": SPOOK_CREDIT,
    }


async def test_supervisor_down_is_an_error(
    hass_admin_user: MockUser, call: CallTool, running: Supervisor
) -> None:
    """Test a Supervisor that does not answer is said, not taken for no apps."""
    running.down = True

    result = await call(_NAME, hass_admin_user)

    assert result.error
    assert "could not read what the apps use" in result.data["error"]


async def test_host_network_is_not_measured(
    hass_admin_user: MockUser, call: CallTool, supervisor: Supervisor
) -> None:
    """Test an app on the host network says not measured, never 0 B."""
    supervisor.installed = {
        "core_matter_server": installed_app(
            "core_matter_server", "Matter Server", host_network=True
        ),
        "core_mosquitto": installed_app("core_mosquitto", "Mosquitto broker"),
    }
    supervisor.stats = {
        "core_matter_server": stats(200 * 1024**2, network_rx=0, network_tx=0),
        # Nothing counted on a network of its own is a real zero.
        "core_mosquitto": stats(50 * 1024**2, network_rx=0, network_tx=0),
    }

    result = await call(_NAME, hass_admin_user)

    matter, mosquitto = result.data["apps"]
    assert matter["network_received"] is None
    assert matter["network_sent"] is None
    assert "host network" in matter["network_not_measured"]
    assert mosquitto["network_received"] == "0 B"
    assert "network_not_measured" not in mosquitto


async def test_host_network_not_checked_is_not_a_zero(
    hass_admin_user: MockUser, call: CallTool, supervisor: Supervisor
) -> None:
    """Test an app nothing is counted for, that could not be checked, is no 0 B.

    It might be on the host network: the Supervisor did not say.
    """
    supervisor.installed = {
        "core_matter_server": installed_app(
            "core_matter_server", "Matter Server", host_network=True
        ),
    }
    supervisor.stats = {
        "core_matter_server": stats(200 * 1024**2, network_rx=0, network_tx=0),
    }
    supervisor.failing_info = {
        "core_matter_server": SupervisorError("Can't read app info"),
    }

    result = await call(_NAME, hass_admin_user)

    assert not result.error
    (matter,) = result.data["apps"]
    assert matter["network_received"] is None
    assert matter["network_sent"] is None
    assert "could not be checked" in matter["network_not_measured"]
    assert matter["memory_used"] == "200.0 MiB"


async def test_disk_reads_nothing_counted_is_not_measured(
    hass_admin_user: MockUser, call: CallTool, supervisor: Supervisor
) -> None:
    """Test no disk reads nor writes counted at all is no 0 B.

    The Supervisor counts them the way only older systems label them, and
    says zero on the others.
    """
    supervisor.installed = {
        "core_mosquitto": installed_app("core_mosquitto", "Mosquitto broker"),
    }
    supervisor.stats = {
        "core_mosquitto": stats(50 * 1024**2, blk_read=0, blk_write=0),
    }

    result = await call(_NAME, hass_admin_user)

    (mosquitto,) = result.data["apps"]
    assert mosquitto["disk_read"] is None
    assert mosquitto["disk_written"] is None
    assert "not measured" in mosquitto["disk_io_not_measured"]


async def test_disk_used_of_an_app_without_folders(
    hass_admin_user: MockUser, call: CallTool, supervisor: Supervisor
) -> None:
    """Test an app the storage breakdown does not list has empty folders: 0 B."""
    supervisor.installed = {
        "core_ssh": installed_app("core_ssh", "Terminal & SSH"),
    }
    supervisor.stats = {"core_ssh": stats(20 * 1024**2)}

    result = await call(_NAME, hass_admin_user)

    (ssh,) = result.data["apps"]
    assert ssh["disk_used"] == "0 B"
    assert "disk_used_not_measured" not in ssh


async def test_disk_used_unknown_is_not_a_zero(
    hass_admin_user: MockUser, call: CallTool, running: Supervisor
) -> None:
    """Test a storage breakdown the Supervisor could not give is said, not 0 B."""
    running.disk_usage = SupervisorError("Can't read disk usage")

    result = await call(_NAME, hass_admin_user)

    assert not result.error
    for app in result.data["apps"]:
        assert app["disk_used"] is None
        assert "Can't read disk usage" in app["disk_used_not_measured"]
        # The rest is still read.
        assert app["memory_used"]
