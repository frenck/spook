"""Tests for the spook__app_search tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING

import pytest
from tests.ectoplasms.hassio.conftest import APP_TOOLS, offered, store_app

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.hassio.conftest import CallTool, Supervisor

_NAME = "spook__app_search"


@pytest.fixture
def store(supervisor: Supervisor) -> Supervisor:
    """Fill the store with a few apps, of two repositories."""
    supervisor.store = [
        store_app(
            "core_mosquitto",
            "Mosquitto broker",
            description="An Open Source MQTT broker",
            installed=True,
            version="6.4.0",
            version_latest="6.5.0",
            update_available=True,
        ),
        store_app("core_ssh", "Terminal & SSH", description="Allow logging in"),
        store_app(
            "a0d7b954_ssh",
            "Advanced SSH & Web Terminal",
            repository="a0d7b954",
            description="SSH access with extra tools",
        ),
        store_app(
            "a0d7b954_vscode",
            "Studio Code Server",
            repository="a0d7b954",
            description="Fully featured code editor",
            available=False,
        ),
        store_app(
            "core_zwave_js",
            "Z-Wave JS",
            description="Control a Z-Wave network",
        ),
    ]
    return supervisor


def test_no_supervisor_no_tools(hass: HomeAssistant) -> None:
    """Test no app tool is handed out without the Supervisor integration."""
    assert not offered(hass) & APP_TOOLS


@pytest.mark.usefixtures("supervisor")
def test_supervisor_offers_the_tools(hass: HomeAssistant) -> None:
    """Test every app tool is handed out once the integration is loaded."""
    assert offered(hass) >= APP_TOOLS


@pytest.mark.usefixtures("store")
async def test_exact_slug_comes_first(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test the apps the slug names come first, the shorter name before."""
    result = await call(_NAME, hass_admin_user, query="ssh")

    assert not result.error
    # Both are `ssh` without their repository in front.
    assert [row["slug"] for row in result.data["apps"]] == [
        "core_ssh",
        "a0d7b954_ssh",
    ]


@pytest.mark.usefixtures("store")
async def test_rows_say_what_is_installed(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a row has the versions, the repository by name, and availability."""
    result = await call(_NAME, hass_admin_user, query="mqtt")

    assert result.data["total"] == 1
    assert result.data["apps"] == [
        {
            "slug": "core_mosquitto",
            "name": "Mosquitto broker",
            "description": "An Open Source MQTT broker",
            "repository": "Official apps",
            "installed": True,
            "installed_version": "6.4.0",
            "latest_version": "6.5.0",
            "update_available": True,
            "available": True,
        }
    ]
    assert "spook__app_info" in result.data["next"]


@pytest.mark.usefixtures("store")
async def test_name_before_description(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an app named for the words beats one that only describes them."""
    result = await call(_NAME, hass_admin_user, query="code")

    assert [row["slug"] for row in result.data["apps"]] == ["a0d7b954_vscode"]
    assert result.data["apps"][0]["available"] is False
    assert "available false" in result.data["next"]
    assert "spook__app_install" not in result.data["next"]


@pytest.mark.usefixtures("store")
async def test_not_installed_points_at_install(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an app that is not installed, and runs here, names the install."""
    result = await call(_NAME, hass_admin_user, query="z-wave")

    assert [row["slug"] for row in result.data["apps"]] == ["core_zwave_js"]
    assert "spook__app_install" in result.data["next"]


@pytest.mark.usefixtures("store")
async def test_repository_name_is_searched(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test the repository's name finds its apps."""
    result = await call(_NAME, hass_admin_user, query="community")

    assert {row["slug"] for row in result.data["apps"]} == {
        "a0d7b954_ssh",
        "a0d7b954_vscode",
    }


@pytest.mark.usefixtures("store")
async def test_paging(hass_admin_user: MockUser, call: CallTool) -> None:
    """Test a page, and the next call that has the rest."""
    first = await call(_NAME, hass_admin_user, limit=2)
    second = await call(_NAME, hass_admin_user, limit=2, offset=2)
    last = await call(_NAME, hass_admin_user, limit=2, offset=4)

    assert first.data["total"] == 5  # noqa: PLR2004
    assert [row["name"] for row in first.data["apps"]] == [
        "Advanced SSH & Web Terminal",
        "Mosquitto broker",
    ]
    assert "an offset of 2" in first.data["next"]
    assert [row["name"] for row in second.data["apps"]] == [
        "Studio Code Server",
        "Terminal & SSH",
    ]
    assert [row["name"] for row in last.data["apps"]] == ["Z-Wave JS"]
    assert "offset" not in last.data["next"]


@pytest.mark.usefixtures("store")
async def test_installed_filter(hass_admin_user: MockUser, call: CallTool) -> None:
    """Test only what is installed, or only what is not."""
    installed = await call(_NAME, hass_admin_user, installed=True)
    not_installed = await call(_NAME, hass_admin_user, installed=False)

    assert [row["slug"] for row in installed.data["apps"]] == ["core_mosquitto"]
    assert not_installed.data["total"] == 4  # noqa: PLR2004


@pytest.mark.usefixtures("store")
async def test_nothing_found_says_so(hass_admin_user: MockUser, call: CallTool) -> None:
    """Test no match is an answer with a way forward, not an error."""
    result = await call(_NAME, hass_admin_user, query="zigbee")

    assert not result.error
    assert result.data["total"] == 0
    assert "None of the 5 apps" in result.data["hint"]


async def test_empty_store_says_so(
    hass_admin_user: MockUser, call: CallTool, supervisor: Supervisor
) -> None:
    """Test an empty store is told apart from nothing matching."""
    supervisor.store = []

    result = await call(_NAME, hass_admin_user, query="ssh")

    assert "store is empty" in result.data["hint"]


async def test_supervisor_down_is_an_error(
    hass_admin_user: MockUser, call: CallTool, store: Supervisor
) -> None:
    """Test a Supervisor that does not answer is said, never an empty store."""
    store.down = True

    result = await call(_NAME, hass_admin_user, query="ssh")

    assert result.error
    assert "could not read the app store" in result.data["error"]
    assert "Supervisor is restarting" in result.data["error"]


@pytest.mark.usefixtures("store")
async def test_reading_is_for_administrators(
    hass_read_only_user: MockUser, call: CallTool
) -> None:
    """Test a user who is not an administrator is refused even a read."""
    result = await call(_NAME, hass_read_only_user)

    assert result.error
    assert "administrators" in result.data["error"]
