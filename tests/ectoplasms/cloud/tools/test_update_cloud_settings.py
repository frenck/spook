"""Tests for the spook__update_cloud_settings tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING
from unittest.mock import AsyncMock

from homeassistant.components.alexa import errors as alexa_errors

import pytest
from tests.ectoplasms.cloud.tools.cloud_stand_in import make_cloud, set_up_cloud

if TYPE_CHECKING:
    from types import SimpleNamespace
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.cloud.tools.conftest import CallTool

_NAME = "spook__update_cloud_settings"


@pytest.mark.usefixtures("cloud")
async def test_nothing_to_change(hass_admin_user: MockUser, call: CallTool) -> None:
    """Test a call without a switch is refused, and names the switches."""
    result = await call(_NAME, hass_admin_user)

    assert result.error
    assert "remote_access" in result.data["error"]


async def test_remote_access_on(
    hass_admin_user: MockUser, call: CallTool, cloud: SimpleNamespace
) -> None:
    """Test a switch goes through the cloud's preferences, the rest is told."""
    result = await call(
        _NAME, hass_admin_user, remote_access=True, google_assistant=True
    )

    assert not result.error
    assert result.data["changed"] == {"remote_access": {"from": False, "to": True}}
    assert result.data["already_that_way"] == ["google_assistant"]
    assert "connected" in result.data["note"]
    assert cloud.client.prefs.updates == [{"remote_enabled": True}]


async def test_nothing_changed_writes_nothing(
    hass_admin_user: MockUser, call: CallTool, cloud: SimpleNamespace
) -> None:
    """Test the same state again does not write the preferences."""
    result = await call(_NAME, hass_admin_user, alexa=True)

    assert result.data["changed"] == {}
    assert cloud.client.prefs.updates == []


async def test_alexa_report_state_checks_the_skill(
    hass_admin_user: MockUser, call: CallTool, cloud: SimpleNamespace
) -> None:
    """Test report state for Alexa first asks Amazon, as the settings page does."""
    alexa_config = await cloud.client.get_alexa_config()
    alexa_config.async_get_access_token = AsyncMock(
        side_effect=alexa_errors.RequireRelink
    )

    refused = await call(_NAME, hass_admin_user, alexa_report_state=True)

    assert refused.error
    assert "Alexa app" in refused.data["error"]
    assert cloud.client.prefs.updates == []
    alexa_config.set_authorized.assert_awaited_once_with(False)  # noqa: FBT003

    alexa_config.async_get_access_token = AsyncMock(return_value="token")
    alexa_config.set_authorized.reset_mock()

    done = await call(_NAME, hass_admin_user, alexa_report_state=True)

    assert not done.error
    alexa_config.set_authorized.assert_awaited_once_with(True)  # noqa: FBT003
    assert cloud.client.prefs.updates == [{"alexa_report_state": True}]


async def test_switching_off_skips_amazon(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    call: CallTool,
) -> None:
    """Test turning report state off needs no word from Amazon."""
    cloud = set_up_cloud(hass, make_cloud(alexa_report_state=True))
    alexa_config = await cloud.client.get_alexa_config()

    result = await call(_NAME, hass_admin_user, alexa_report_state=False)

    assert not result.error
    alexa_config.async_get_access_token.assert_not_awaited()
    assert cloud.client.prefs.updates == [{"alexa_report_state": False}]


async def test_signed_out_changes_nothing(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a signed out cloud is refused, as the cloud's own command is."""
    cloud = set_up_cloud(hass, make_cloud(logged_in=False))

    result = await call(_NAME, hass_admin_user, remote_access=True)

    assert result.error
    assert cloud.client.prefs.updates == []
