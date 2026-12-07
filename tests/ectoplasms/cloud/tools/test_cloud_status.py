"""Tests for the spook__cloud_status tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import json
from types import SimpleNamespace
from typing import TYPE_CHECKING
from unittest.mock import AsyncMock, patch

from homeassistant.helpers import entity_registry as er

import pytest
from tests.ectoplasms.cloud.tools.cloud_stand_in import (
    CLOUDHOOK_URL,
    EMAIL,
    PIN,
    REMOTE_DOMAIN,
    make_cloud,
    set_up_cloud,
)
from tests.tool_helpers import offered_tools

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.cloud.tools.conftest import CallTool

_NAME = "spook__cloud_status"

# What the payments API of Nabu Casa answers, payment details and all.
SUBSCRIPTION_INFO = {
    "amount": 6.5,
    "currency": "EUR",
    "human_description": "Monthly, 6.50 EUR",
    "billing_plan_type": "monthly",
    "provider": "stripe",
    "renewal_active": True,
    "plan_renewal_date": 1767225600,
    "delete_requested": False,
    "email": EMAIL,
    "billing_information": {"address": "Somewhere 1"},
    "source": {"last4": "4242"},
    "subscription": {
        "status": "active",
        "trial_end": None,
        "cancel_at_period_end": False,
        "canceled_at": None,
        "current_period_end": 1767225600,
    },
}


async def test_only_offered_with_the_cloud(hass: HomeAssistant) -> None:
    """Test the tool waits for Home Assistant Cloud to be loaded."""
    assert _NAME not in offered_tools(hass)

    set_up_cloud(hass, make_cloud())

    assert _NAME in offered_tools(hass)


async def test_signed_out(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a signed out cloud says so, and nothing more."""
    set_up_cloud(hass, make_cloud(logged_in=False))

    result = await call(_NAME, hass_admin_user)

    assert not result.error
    assert result.data["signed_in"] is False
    assert result.data["subscription"]["active"] is None
    assert result.data["subscription"]["reason"] == "not_signed_in"
    assert "note" in result.data
    assert "account" not in result.data


async def test_signed_in(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    call: CallTool,
    cloud: SimpleNamespace,
) -> None:
    """Test a signed in cloud tells every part, and keeps every secret."""
    entity_registry = er.async_get(hass)
    entity_registry.async_get_or_create("tts", "cloud", "cloud-tts")
    entity_registry.async_get_or_create("stt", "cloud", "cloud-stt")
    entity_registry.async_get_or_create("tts", "google_translate", "other")

    result = await call(_NAME, hass_admin_user)

    assert not result.error
    data = result.data
    assert data["signed_in"] is True
    assert data["connection"] == "connected"
    assert data["account"] == {"email": EMAIL}
    assert data["subscription"]["active"] is True
    assert data["subscription"]["in_grace_period"] is False
    assert data["subscription"]["expires"] == cloud.expiration_date.isoformat()
    assert "plan" not in data

    assert data["remote_access"] == {
        "enabled": False,
        "connected": False,
        "url": f"https://{REMOTE_DOMAIN}",
        "custom_domain": None,
        "certificate_status": "ready",
        "remote_enable_allowed": True,
    }

    alexa = data["alexa"]
    assert alexa["status"] == "in_use"
    assert alexa["report_state"] is False
    assert alexa["skill_linked"] is True

    google = data["google_assistant"]
    assert google["status"] == "in_use"
    assert google["secure_devices_pin_set"] is True
    assert google["account_linked"] is True

    services = data["services"]
    assert set(services["entities"]) == {"stt", "tts"}
    assert len(services["entities"]["tts"]) == 1
    assert services["cloudhooks"] == 1
    assert services["default_voice"] == {"language": "en-US", "voice": "JennyNeural"}

    dumped = json.dumps(data)
    assert PIN not in dumped
    assert CLOUDHOOK_URL not in dumped


@pytest.mark.usefixtures("cloud")
async def test_no_email_without_a_user(call: CallTool) -> None:
    """Test a request without a user does not hear whose account it is."""
    result = await call(_NAME, None)

    assert not result.error
    assert "account" not in result.data
    assert EMAIL not in json.dumps(result.data)


async def test_switched_off_assistant_says_why(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an assistant switched off in the cloud carries the reason."""
    set_up_cloud(hass, make_cloud(alexa_enabled=False))

    result = await call(_NAME, hass_admin_user)

    assert result.data["alexa"]["status"] == "switched_off"
    assert "switched off" in result.data["alexa"]["note"]


@pytest.mark.usefixtures("cloud")
async def test_with_plan(hass_admin_user: MockUser, call: CallTool) -> None:
    """Test the plan comes from Nabu Casa, without what pays for it."""
    with patch(
        "homeassistant.components.cloud.subscription.async_subscription_info",
        AsyncMock(return_value=SUBSCRIPTION_INFO),
    ):
        result = await call(_NAME, hass_admin_user, with_plan=True)

    plan = result.data["plan"]
    assert plan["read"] is True
    assert plan["description"] == "Monthly, 6.50 EUR"
    assert plan["renews"] is True
    assert plan["status"] == "active"
    assert plan["renewal_date"].startswith("2026-01-01")
    assert plan["trial_ends"] is None

    plan_dumped = json.dumps(plan)
    assert EMAIL not in plan_dumped
    assert "4242" not in plan_dumped
    assert "Somewhere" not in plan_dumped


@pytest.mark.usefixtures("cloud")
async def test_plan_not_answered(hass_admin_user: MockUser, call: CallTool) -> None:
    """Test Nabu Casa not answering is said, not an empty plan."""
    with patch(
        "homeassistant.components.cloud.subscription.async_subscription_info",
        AsyncMock(return_value=None),
    ):
        result = await call(_NAME, hass_admin_user, with_plan=True)

    assert result.data["plan"]["read"] is False
    assert result.data["plan"]["reason"]


async def test_a_part_that_moved_leaves_the_rest(
    hass_admin_user: MockUser, call: CallTool, cloud: SimpleNamespace
) -> None:
    """Test a part of the cloud Home Assistant moved is a note, not a crash."""
    cloud.remote = SimpleNamespace()
    cloud.client.get_google_config = AsyncMock(side_effect=AttributeError)
    del cloud.expiration_date

    result = await call(_NAME, hass_admin_user)

    assert not result.error
    assert result.data["remote_access"]["read"] is False
    assert result.data["google_assistant"]["account_linked"] is None
    assert result.data["subscription"]["active"] is None
    assert "AttributeError" in result.data["subscription"]["reason"]
    assert result.data["alexa"]["skill_linked"] is True


async def test_in_grace_period(
    hass_admin_user: MockUser, call: CallTool, cloud: SimpleNamespace
) -> None:
    """Test past the date, the cloud still runs for its week of grace."""
    cloud.expiration_date = cloud.expiration_date.replace(year=2000)

    result = await call(_NAME, hass_admin_user)

    assert result.data["subscription"]["active"] is True
    assert result.data["subscription"]["in_grace_period"] is True
