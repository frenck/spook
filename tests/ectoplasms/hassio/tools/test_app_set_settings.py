"""Tests for the spook__app_set_settings tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from aiohasupervisor import SupervisorError

import pytest
from tests.ectoplasms.hassio.conftest import installed_app, offered

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.hassio.conftest import CallTool, Supervisor

_NAME = "spook__app_set_settings"


@pytest.fixture
def mosquitto(supervisor: Supervisor) -> Supervisor:
    """Install the Mosquitto broker: opens in Home Assistant, all switches off."""
    supervisor.installed["core_mosquitto"] = installed_app(
        "core_mosquitto",
        "Mosquitto broker",
        boot="manual",
        boot_config="auto",
        auto_update=False,
        watchdog=False,
        protected=True,
        ingress=True,
        ingress_panel=False,
    )
    return supervisor


@pytest.mark.usefixtures("supervisor")
def test_offered_with_the_supervisor(hass: HomeAssistant) -> None:
    """Test the tool is handed out once the Supervisor integration is loaded."""
    assert _NAME in offered(hass)


@pytest.mark.parametrize(
    ("setting", "sent"),
    [
        ("start_on_boot", {"boot": "auto"}),
        ("watchdog", {"watchdog": True}),
        ("auto_update", {"auto_update": True}),
        ("show_in_sidebar", {"ingress_panel": True}),
    ],
)
async def test_each_setting(
    hass_admin_user: MockUser,
    call: CallTool,
    mosquitto: Supervisor,
    setting: str,
    sent: dict[str, Any],
) -> None:
    """Test each setting is sent on its own, and read back."""
    result = await call(_NAME, hass_admin_user, app="core_mosquitto", **{setting: True})

    assert not result.error
    assert result.data["settings"] == {setting: {"before": False, "after": True}}
    assert mosquitto.written == [("set_addon_options", "core_mosquitto", sent)]


async def test_several_at_once_only_what_changes(
    hass_admin_user: MockUser, call: CallTool, mosquitto: Supervisor
) -> None:
    """Test a setting already as asked is unchanged, and not sent."""
    result = await call(
        _NAME,
        hass_admin_user,
        app="core_mosquitto",
        start_on_boot=False,
        watchdog=True,
        protection_mode=True,
    )

    assert not result.error
    assert result.data["settings"] == {
        "start_on_boot": {"value": False, "unchanged": True},
        "watchdog": {"before": False, "after": True},
        "protection_mode": {"value": True, "unchanged": True},
    }
    assert mosquitto.written == [
        ("set_addon_options", "core_mosquitto", {"watchdog": True})
    ]


async def test_all_unchanged_writes_nothing(
    hass_admin_user: MockUser, call: CallTool, mosquitto: Supervisor
) -> None:
    """Test settings already as asked are no error, and nothing is sent."""
    result = await call(
        _NAME, hass_admin_user, app="core_mosquitto", watchdog=False, auto_update=False
    )

    assert not result.error
    assert result.data["settings"]["watchdog"] == {"value": False, "unchanged": True}
    assert mosquitto.written == []


async def test_protection_off_is_explained(
    hass_admin_user: MockUser, call: CallTool, mosquitto: Supervisor
) -> None:
    """Test turning protection mode off says what that means."""
    result = await call(
        _NAME, hass_admin_user, app="core_mosquitto", protection_mode=False
    )

    assert not result.error
    assert result.data["settings"] == {
        "protection_mode": {"before": True, "after": False}
    }
    assert "documentation asks for it" in result.data["protection_note"]
    assert mosquitto.written == [
        ("set_addon_security", "core_mosquitto", {"protected": False})
    ]


async def test_protection_on_has_no_warning(
    hass_admin_user: MockUser, call: CallTool, mosquitto: Supervisor
) -> None:
    """Test turning protection mode on needs no word of warning."""
    mosquitto.installed["core_mosquitto"] = installed_app(
        "core_mosquitto", "Mosquitto broker", protected=False
    )

    result = await call(
        _NAME, hass_admin_user, app="core_mosquitto", protection_mode=True
    )

    assert result.data["settings"]["protection_mode"] == {
        "before": False,
        "after": True,
    }
    assert "protection_note" not in result.data


async def test_no_ingress_no_sidebar(
    hass_admin_user: MockUser, call: CallTool, supervisor: Supervisor
) -> None:
    """Test the sidebar is refused for an app that does not open inside."""
    supervisor.installed["core_ssh"] = installed_app("core_ssh", "Terminal & SSH")

    result = await call(
        _NAME, hass_admin_user, app="core_ssh", show_in_sidebar=True, watchdog=True
    )

    assert result.error
    assert "no sidebar item" in result.data["error"]
    assert supervisor.written == []


async def test_boot_fixed_by_the_app(
    hass_admin_user: MockUser, call: CallTool, supervisor: Supervisor
) -> None:
    """Test start on boot is refused for an app that is only started by hand."""
    supervisor.installed["core_check"] = installed_app(
        "core_check", "Check config", boot="manual", boot_config="manual_only"
    )

    result = await call(_NAME, hass_admin_user, app="core_check", start_on_boot=True)
    assert result.error
    assert "only ever started by hand" in result.data["error"]
    assert supervisor.written == []

    # Off is what it is already: no refusal for that.
    result = await call(_NAME, hass_admin_user, app="core_check", start_on_boot=False)
    assert not result.error
    assert result.data["settings"]["start_on_boot"]["unchanged"] is True


@pytest.mark.usefixtures("mosquitto")
async def test_nothing_asked(hass_admin_user: MockUser, call: CallTool) -> None:
    """Test asking for no setting at all is said."""
    result = await call(_NAME, hass_admin_user, app="core_mosquitto")

    assert result.error
    assert "Nothing to change" in result.data["error"]


async def test_partial_failure_is_said(
    hass_admin_user: MockUser, call: CallTool, mosquitto: Supervisor
) -> None:
    """Test protection mode failing after the others saved says both."""
    mosquitto.failing_writes["set_addon_security"] = SupervisorError("Nope")

    result = await call(
        _NAME,
        hass_admin_user,
        app="core_mosquitto",
        watchdog=True,
        protection_mode=False,
    )

    assert result.error
    assert "saved the other settings" in result.data["error"]
    assert "Nope" in result.data["error"]
    assert mosquitto.installed["core_mosquitto"].watchdog is True
    # Each as read back: the one saved, and the one that is not as asked.
    assert result.data["settings"] == {
        "watchdog": {"before": False, "after": True},
        "protection_mode": {
            "before": True,
            "after": True,
            "asked": False,
            "applied": False,
        },
    }
    assert "protection_mode" in result.data["not_applied_note"]
    assert "protection_note" not in result.data


async def test_partial_failure_reads_back(
    hass_admin_user: MockUser, call: CallTool, mosquitto: Supervisor
) -> None:
    """Test a partial failure reports what is there now, not what was assumed."""
    mosquitto.failing_writes["set_addon_security"] = SupervisorError("Nope")
    mosquitto.ignores = {"watchdog"}

    result = await call(
        _NAME,
        hass_admin_user,
        app="core_mosquitto",
        watchdog=True,
        auto_update=True,
        protection_mode=False,
    )

    assert result.error
    assert result.data["settings"]["auto_update"] == {"before": False, "after": True}
    assert result.data["settings"]["watchdog"] == {
        "before": False,
        "after": False,
        "asked": True,
        "applied": False,
    }


async def test_ignored_setting_is_said(
    hass_admin_user: MockUser, call: CallTool, mosquitto: Supervisor
) -> None:
    """Test a setting the Supervisor did not apply is said, not shown as changed."""
    mosquitto.ignores = {"auto_update"}

    result = await call(
        _NAME, hass_admin_user, app="core_mosquitto", auto_update=True, watchdog=True
    )

    assert not result.error
    assert result.data["settings"] == {
        "auto_update": {
            "before": False,
            "after": False,
            "asked": True,
            "applied": False,
        },
        "watchdog": {"before": False, "after": True},
    }
    assert "did not apply auto_update" in result.data["not_applied_note"]


async def test_supervisor_failure_surfaces(
    hass_admin_user: MockUser, call: CallTool, mosquitto: Supervisor
) -> None:
    """Test a change the Supervisor fails is an error, not a success."""
    mosquitto.failing_writes["set_addon_security"] = SupervisorError("Nope")

    result = await call(
        _NAME, hass_admin_user, app="core_mosquitto", protection_mode=False
    )

    assert result.error
    assert "could not change the app's settings: Nope" in result.data["error"]


async def test_not_for_non_administrators(
    hass_read_only_user: MockUser, call: CallTool, mosquitto: Supervisor
) -> None:
    """Test a user who is not an administrator changes nothing."""
    result = await call(_NAME, hass_read_only_user, app="core_mosquitto", watchdog=True)

    assert result.error
    assert "administrators" in result.data["error"]
    assert mosquitto.written == []
