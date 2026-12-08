"""Tests for the spook__app_info tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING

from custom_components.spook.system.apps import MASK
import pytest
from tests.ectoplasms.hassio.conftest import installed_app, store_app

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from tests.ectoplasms.hassio.conftest import CallTool, Supervisor

_NAME = "spook__app_info"

TRANSLATIONS = {
    "en": {
        "configuration": {
            "logins": {
                "name": "Logins",
                "fields": {"password": {"name": "Password"}},
            },
            "certfile": {"name": "Certificate file"},
        }
    },
    "nl": {"configuration": {"certfile": {"name": "Certificaatbestand"}}},
}


@pytest.fixture
def mosquitto(supervisor: Supervisor) -> Supervisor:
    """Install the Mosquitto broker, with a login of which the password is empty."""
    supervisor.installed["core_mosquitto"] = installed_app(
        "core_mosquitto",
        "Mosquitto broker",
        version="6.4.0",
        version_latest="6.5.0",
        update_available=True,
        boot="manual",
        boot_config="auto",
        auto_update=True,
        watchdog=True,
        protected=False,
        ingress=True,
        ingress_panel=False,
        webui="[PROTO:ssl]://[HOST]:[PORT:1884]/",
        network={"1883/tcp": 1883, "1884/tcp": 8884},
        translations=TRANSLATIONS,
        options={
            "logins": [{"username": "frenck", "password": "hunter2"}],
            "certfile": "fullchain.pem",
            "ssl": True,
            "require_certificate": False,
        },
        schema=[
            {
                "name": "logins",
                "type": "schema",
                "optional": True,
                "multiple": True,
                "schema": [
                    {"name": "username", "required": True, "type": "string"},
                    {
                        "name": "password",
                        "required": True,
                        "type": "string",
                        "format": "password",
                    },
                ],
            },
            {"name": "certfile", "required": True, "type": "string"},
            {"name": "keyfile", "required": True, "type": "string"},
            {"name": "ssl", "required": True, "type": "boolean"},
            {"name": "require_certificate", "required": True, "type": "boolean"},
        ],
    )
    return supervisor


@pytest.mark.usefixtures("mosquitto")
async def test_installed_app_in_full(hass_admin_user: MockUser, call: CallTool) -> None:
    """Test an installed app with its settings, options and what is missing."""
    result = await call(_NAME, hass_admin_user, app="core_mosquitto")

    assert not result.error
    data = result.data
    assert data["name"] == "Mosquitto broker"
    assert data["state"] == "started"
    assert data["running"] is True
    assert data["version"] == "6.4.0"
    assert data["latest_version"] == "6.5.0"
    assert data["update_available"] is True
    assert data["start_on_boot"] == {
        "enabled": False,
        "app_default": "auto",
        "can_change": True,
    }
    assert data["auto_update"] is True
    assert data["watchdog"] is True
    assert data["protection_mode"] is False
    assert data["ingress"] is True
    assert data["show_in_sidebar"] is False
    assert data["web_ui"] == {"address": "https://[HOST]:8884/"}
    assert data["repository"] == "Official apps"
    assert data["repository_slug"] == "core"

    options = {row["name"]: row for row in data["options"]}
    assert options["logins"]["title"] == "Logins"
    assert options["logins"]["fields"][0][1]["value"] == MASK
    assert options["logins"]["fields"][0][1]["title"] == "Password"
    assert options["certfile"]["title"] == "Certificate file"
    assert options["certfile"]["value"] == "fullchain.pem"
    assert options["keyfile"]["value"] is None
    assert data["required_but_empty"] == ["keyfile"]
    assert "required_note" in data
    assert "hunter2" not in repr(data)


@pytest.mark.usefixtures("mosquitto")
async def test_the_house_language(hass_admin_user: MockUser, call: CallTool) -> None:
    """Test the app's own words come in the language of the conversation."""
    result = await call(_NAME, hass_admin_user, language="nl-NL", app="core_mosquitto")

    options = {row["name"]: row for row in result.data["options"]}
    assert options["certfile"]["title"] == "Certificaatbestand"
    # Not translated to Dutch, so the English is used.
    assert options["logins"]["title"] == "Logins"


@pytest.mark.usefixtures("mosquitto")
async def test_found_by_name(hass_admin_user: MockUser, call: CallTool) -> None:
    """Test an app is found by the name people know it by."""
    result = await call(_NAME, hass_admin_user, app="mosquitto BROKER")

    assert result.data["slug"] == "core_mosquitto"


async def test_no_sidebar_without_ingress(
    hass_admin_user: MockUser, call: CallTool, supervisor: Supervisor
) -> None:
    """Test an app that does not open in Home Assistant has no sidebar setting."""
    supervisor.installed["core_ssh"] = installed_app(
        "core_ssh",
        "Terminal & SSH",
        boot_config="manual_only",
        webui="http://[HOST]:[PORT:22]/",
        network={"22/tcp": None},
        schema=None,
        options={"authorized_keys": ["ssh-ed25519 AAAA"], "password": "hunter2"},
    )

    result = await call(_NAME, hass_admin_user, app="core_ssh")

    assert "show_in_sidebar" not in result.data
    assert result.data["start_on_boot"]["can_change"] is False
    assert result.data["web_ui"]["address"] is None
    assert "options_note" in result.data
    # Without a schema, only the name tells a secret.
    assert result.data["options"] == [
        {"name": "authorized_keys", "in_schema": False, "value": ["ssh-ed25519 AAAA"]},
        {"name": "password", "in_schema": False, "value": MASK},
    ]


async def test_not_installed_points_at_the_store(
    hass_admin_user: MockUser, call: CallTool, mosquitto: Supervisor
) -> None:
    """Test an app that is only in the store says so, with what the store knows."""
    mosquitto.store = [store_app("core_ssh", "Terminal & SSH")]

    result = await call(_NAME, hass_admin_user, app="core_ssh")

    assert not result.error
    assert result.data["installed"] is False
    assert result.data["repository"] == "Official apps"
    assert "App store" in result.data["note"]


async def test_unknown_app_has_suggestions(
    hass_admin_user: MockUser, call: CallTool, mosquitto: Supervisor
) -> None:
    """Test an app nothing goes by is an error, with the names close to it."""
    mosquitto.store = [store_app("core_ssh", "Terminal & SSH")]

    result = await call(_NAME, hass_admin_user, app="mosquito")

    assert result.error
    assert (
        "No app installed or in the app store goes by 'mosquito'"
        in (result.data["error"])
    )
    assert result.data["did_you_mean"] == [
        {"slug": "core_mosquitto", "name": "Mosquitto broker"}
    ]


async def test_supervisor_down_is_an_error(
    hass_admin_user: MockUser, call: CallTool, mosquitto: Supervisor
) -> None:
    """Test a Supervisor that does not answer is said, not taken for no app."""
    mosquitto.down = True

    result = await call(_NAME, hass_admin_user, app="core_mosquitto")

    assert result.error
    assert "could not read the app" in result.data["error"]
