"""Tests for the spook__app_install tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING

from aiohasupervisor.exceptions import AddonNotSupportedArchitectureError

import pytest
from tests.ectoplasms.hassio.conftest import installed_app, store_app

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from tests.ectoplasms.hassio.conftest import CallTool, Supervisor

_NAME = "spook__app_install"


@pytest.fixture
def store(supervisor: Supervisor) -> Supervisor:
    """Put the Mosquitto broker in the store, with a password it needs set."""
    supervisor.store = [
        store_app("core_mosquitto", "Mosquitto broker", version_latest="6.5.0"),
        store_app("core_ssh", "Terminal & SSH", installed=True),
    ]
    supervisor.installs_as["core_mosquitto"] = {
        "boot": "manual",
        "options": {"password": "", "port": 1883},
        "schema": [
            {"name": "password", "required": True, "type": "string"},
            {"name": "port", "required": True, "type": "integer"},
        ],
    }
    supervisor.installed["core_ssh"] = installed_app("core_ssh", "Terminal & SSH")
    return supervisor


async def test_installs_and_names_what_is_left_to_set(
    hass_admin_user: MockUser, call: CallTool, store: Supervisor
) -> None:
    """Test an installed app reports its version, and the options it still needs."""
    result = await call(_NAME, hass_admin_user, app="Mosquitto broker")

    assert not result.error
    data = result.data
    assert data["action"] == "installed"
    assert data["slug"] == "core_mosquitto"
    assert data["version"] == "6.5.0"
    assert data["running"] is False
    assert data["state"] == "stopped"
    assert data["start_on_boot"]["enabled"] is False
    assert data["required_but_empty"] == ["password"]
    assert "spook__app_info" in data["next"]
    assert "core_mosquitto" in store.installed


async def test_already_installed_is_refused(
    hass_admin_user: MockUser, call: CallTool, store: Supervisor
) -> None:
    """Test an app that is there already is not installed again."""
    before = store.installed["core_ssh"]

    result = await call(_NAME, hass_admin_user, app="core_ssh")

    assert result.error
    assert "installed already" in result.data["error"]
    assert store.installed["core_ssh"] is before


async def test_not_available_passes_the_reason_on(
    hass_admin_user: MockUser, call: CallTool, store: Supervisor
) -> None:
    """Test an app that does not run here is refused, with the Supervisor's reason."""
    store.unavailable["core_mosquitto"] = AddonNotSupportedArchitectureError(
        "App core_mosquitto not supported on this platform, supported "
        "architectures: aarch64"
    )

    result = await call(_NAME, hass_admin_user, app="core_mosquitto")

    assert result.error
    assert "supported architectures: aarch64" in result.data["error"]
    assert "Nothing was installed" in result.data["error"]
    assert "core_mosquitto" not in store.installed


async def test_not_available_by_the_store(
    hass_admin_user: MockUser, call: CallTool, store: Supervisor
) -> None:
    """Test an app the store marks unavailable is refused too."""
    store.store.append(store_app("core_matter", "Matter Server", available=False))

    result = await call(_NAME, hass_admin_user, app="core_matter")

    assert result.error
    assert "does not run on this machine" in result.data["error"]
    assert "core_matter" not in store.installed


async def test_unknown_app_gets_close_matches(
    hass_admin_user: MockUser, call: CallTool, store: Supervisor
) -> None:
    """Test an app nothing goes by is answered with the ones close to it."""
    result = await call(_NAME, hass_admin_user, app="mosquitto")

    assert result.error
    assert result.data["did_you_mean"] == [
        {"slug": "core_mosquitto", "name": "Mosquitto broker"}
    ]
    assert not store.installed.keys() - {"core_ssh"}


async def test_supervisor_failure_surfaces(
    hass_admin_user: MockUser, call: CallTool, store: Supervisor
) -> None:
    """Test a Supervisor that does not answer is said to, not passed off as done."""
    store.down = True

    result = await call(_NAME, hass_admin_user, app="core_mosquitto")

    assert result.error
    assert "could not install the app" in result.data["error"]


async def test_not_for_a_non_admin(
    hass_read_only_user: MockUser, call: CallTool, store: Supervisor
) -> None:
    """Test somebody who is not an administrator installs nothing."""
    result = await call(_NAME, hass_read_only_user, app="core_mosquitto")

    assert result.error
    assert "core_mosquitto" not in store.installed
