"""Tests for the spook__host_info tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING

import pytest
from tests.ectoplasms.hassio.conftest import SYSTEM_TOOLS, issue, offered

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.hassio.conftest import CallTool, Supervisor

_NAME = "spook__host_info"


def test_no_supervisor_no_tools(hass: HomeAssistant) -> None:
    """Test no system tool is handed out without the Supervisor integration."""
    assert not offered(hass) & SYSTEM_TOOLS


@pytest.mark.usefixtures("supervisor")
def test_supervisor_offers_the_tools(hass: HomeAssistant) -> None:
    """Test every system tool is handed out once the integration is loaded."""
    assert offered(hass) >= SYSTEM_TOOLS


@pytest.mark.usefixtures("supervisor")
async def test_home_assistant_os(hass_admin_user: MockUser, call: CallTool) -> None:
    """Test the machine, its OS and boot slots, disk, network and versions."""
    result = await call(_NAME, hass_admin_user)

    assert not result.error
    data = result.data
    assert data["machine"]["board"] == "green"
    assert data["machine"]["arch"] == "aarch64"
    assert data["machine"]["kernel"] == "6.12.40-haos"
    # An empty virtualization is no virtualization.
    assert data["machine"]["virtualization"] is None

    os = data["operating_system"]
    assert os["home_assistant_os"] is True
    assert os["version"] == "17.0"
    assert os["latest_version"] == "17.1"
    assert os["update_available"] is True
    assert os["booted_from"] == "B"
    assert os["boot_slots"] == [
        {"slot": "A", "booted": False, "version": "16.3", "status": "good"},
        {"slot": "B", "booted": True, "version": "17.0", "status": "good"},
    ]

    assert data["disk"] == {
        "total_gb": 30.0,
        "used_gb": 9.5,
        "free_gb": 20.5,
        "used_percent": 31.7,
        "lifetime_used_percent": 10.0,
    }

    network = data["network"]
    assert network["host_internet"] is True
    # The primary interface comes first.
    primary, wifi = network["interfaces"]
    assert primary["interface"] == "end0"
    assert primary["primary"] is True
    assert primary["type"] == "ethernet"
    assert primary["ipv4"]["addresses"] == ["192.168.1.10/24"]
    assert primary["ipv4"]["gateway"] == "192.168.1.1"
    assert "wifi" not in primary
    assert wifi["type"] == "wireless"
    assert wifi["connected"] is False
    assert wifi["wifi"] == {"ssid": "Ghosts", "signal": 60}

    storage = data["network_storage"]
    assert storage["default_backup_location"] == "nas"
    assert storage["mounts"] == [
        {
            "name": "nas",
            "type": "cifs",
            "usage": "backup",
            "server": "nas.local",
            "share": "backups",
            "path": None,
            "state": "failed",
            "read_only": False,
        }
    ]

    assert data["supervisor"]["version"] == "2026.12.0"
    assert data["supervisor"]["update_available"] is True
    assert data["home_assistant"]["version"] == "2026.12.0"
    assert data["home_assistant"]["update_available"] is False

    assert data["health"]["healthy"] is True
    assert data["health"]["supported"] is True
    assert data["health"]["issues"] == 0
    assert "note" not in data["health"]


async def test_other_operating_system(
    hass_admin_user: MockUser, call: CallTool, supervisor: Supervisor
) -> None:
    """Test a system without Home Assistant OS is not asked about it."""
    supervisor.system["root"]["features"] = ["reboot", "shutdown"]

    result = await call(_NAME, hass_admin_user)

    assert not result.error
    data = result.data
    assert data["operating_system"]["home_assistant_os"] is False
    assert "note" in data["operating_system"]
    assert data["machine"]["board"] is None
    # Not managed by the Supervisor on this host, so not asked.
    assert data["network"] is None
    assert data["network_storage"] is None


async def test_unhealthy(
    hass_admin_user: MockUser, call: CallTool, supervisor: Supervisor
) -> None:
    """Test the health points at the tool that explains it."""
    supervisor.system["supervisor"]["healthy"] = False
    supervisor.unhealthy = ["docker"]
    supervisor.issues = [
        issue("free_space", "0123456789abcdef0123456789abcdef", "system")
    ]

    result = await call(_NAME, hass_admin_user)

    health = result.data["health"]
    assert health["healthy"] is False
    assert health["unhealthy_reasons"] == ["docker"]
    assert health["issues"] == 1
    assert "spook__system_issues" in health["note"]


async def test_supervisor_down(
    hass_admin_user: MockUser, call: CallTool, supervisor: Supervisor
) -> None:
    """Test a Supervisor that does not answer is said so, not passed off."""
    supervisor.down = True

    result = await call(_NAME, hass_admin_user)

    assert result.error
    assert "could not read the host" in result.data["error"]


@pytest.mark.usefixtures("supervisor")
async def test_admins_only(hass_read_only_user: MockUser, call: CallTool) -> None:
    """Test a user who is not an administrator is refused."""
    result = await call(_NAME, hass_read_only_user)

    assert result.error
