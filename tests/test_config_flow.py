"""Tests for the Spook config flow."""

from __future__ import annotations

from typing import TYPE_CHECKING
from unittest.mock import AsyncMock

import pytest
from pytest_homeassistant.common import MockConfigEntry

from homeassistant import config_entries
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.loader import async_get_integration

from custom_components.spook.const import DOMAIN

from tests.documentation_helpers import REFERRAL

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


pytestmark = pytest.mark.usefixtures("skip_dependency_setup")


async def test_spook_is_a_service_not_a_hub(hass: HomeAssistant) -> None:
    """Spook's integration page offers to add a service, not a hub.

    A hub puts Spook under "Hubs" with an "Add hub" button, while Spook
    connects to nothing. Hiding the button takes `single_config_entry`,
    which ends Spook's discovery (see the discovery flow tests).
    """
    integration = await async_get_integration(hass, DOMAIN)

    assert integration.integration_type == "service"
    assert not integration.single_config_entry


async def test_config_flow_shows_initial_form(hass: HomeAssistant) -> None:
    """Test the config flow shows the initial form."""
    result = await hass.config_entries.flow.async_init(
        DOMAIN,
        context={"source": config_entries.SOURCE_USER},
    )

    assert result["type"] is FlowResultType.FORM
    assert result["step_id"] == "user"
    assert result["errors"] is None
    assert result["description_placeholders"] == {
        "issue_tracker_url": f"https://github.com/frenck/spook/issues{REFERRAL}",
    }


async def test_config_flow_creates_entry_without_asking_for_a_restart(
    hass: HomeAssistant,
) -> None:
    """Test the config flow creates the entry straight away."""
    result = await hass.config_entries.flow.async_init(
        DOMAIN,
        context={"source": config_entries.SOURCE_USER},
        data={},
    )

    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert result["title"] == "Your homie"
    assert result["data"] == {}
    assert result["description"] == "welcome"
    assert result["description_placeholders"] == {
        "documentation_url": "https://spook.boo",
        "referral": REFERRAL,
    }
    assert DOMAIN not in hass.data


async def test_config_flow_aborts_when_spook_is_already_configured(
    hass: HomeAssistant,
) -> None:
    """Test the config flow aborts when Spook already has an entry."""
    entry = MockConfigEntry(domain=DOMAIN, title="Your homie", data={})
    entry.add_to_hass(hass)

    result = await hass.config_entries.flow.async_init(
        DOMAIN,
        context={"source": config_entries.SOURCE_USER},
    )

    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "already_spooked"


async def test_config_flow_can_enable_existing_disabled_entry(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test the config flow can enable an existing disabled Spook entry."""
    entry = MockConfigEntry(
        disabled_by=config_entries.ConfigEntryDisabler.USER,
        domain=DOMAIN,
        title="Your homie",
        data={},
    )
    entry.add_to_hass(hass)
    async_set_disabled_by = AsyncMock(return_value=True)
    monkeypatch.setattr(
        hass.config_entries,
        "async_set_disabled_by",
        async_set_disabled_by,
    )

    result = await hass.config_entries.flow.async_init(
        DOMAIN,
        context={"source": config_entries.SOURCE_USER},
    )

    assert result["type"] is FlowResultType.MENU
    assert result["step_id"] == "already_configured"
    assert result["menu_options"] == ["enable_existing", "keep_sleeping"]

    result = await hass.config_entries.flow.async_configure(
        result["flow_id"],
        user_input={"next_step_id": "enable_existing"},
    )

    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "enabled_existing"
    async_set_disabled_by.assert_awaited_once_with(entry.entry_id, disabled_by=None)


async def test_config_flow_enable_existing_disabled_entry_can_fail(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test the config flow aborts when enabling an existing entry fails."""
    entry = MockConfigEntry(
        disabled_by=config_entries.ConfigEntryDisabler.USER,
        domain=DOMAIN,
        title="Your homie",
        data={},
    )
    entry.add_to_hass(hass)
    async_set_disabled_by = AsyncMock(return_value=False)
    monkeypatch.setattr(
        hass.config_entries,
        "async_set_disabled_by",
        async_set_disabled_by,
    )

    result = await hass.config_entries.flow.async_init(
        DOMAIN,
        context={"source": config_entries.SOURCE_USER},
    )
    result = await hass.config_entries.flow.async_configure(
        result["flow_id"],
        user_input={"next_step_id": "enable_existing"},
    )

    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "enable_failed"
    async_set_disabled_by.assert_awaited_once_with(entry.entry_id, disabled_by=None)


async def test_config_flow_can_let_a_disabled_entry_sleep(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test letting a disabled Spook sleep leaves it disabled."""
    entry = MockConfigEntry(
        disabled_by=config_entries.ConfigEntryDisabler.USER,
        domain=DOMAIN,
        title="Your homie",
        data={},
    )
    entry.add_to_hass(hass)
    async_set_disabled_by = AsyncMock(return_value=True)
    monkeypatch.setattr(
        hass.config_entries,
        "async_set_disabled_by",
        async_set_disabled_by,
    )

    result = await hass.config_entries.flow.async_init(
        DOMAIN,
        context={"source": config_entries.SOURCE_USER},
    )
    result = await hass.config_entries.flow.async_configure(
        result["flow_id"],
        user_input={"next_step_id": "keep_sleeping"},
    )

    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "kept_sleeping"
    async_set_disabled_by.assert_not_awaited()
    assert entry.disabled_by is config_entries.ConfigEntryDisabler.USER


async def test_config_flow_aborts_when_enabled_and_disabled_entries_exist(
    hass: HomeAssistant,
) -> None:
    """Test enabled entries take precedence over disabled ones."""
    MockConfigEntry(domain=DOMAIN, title="Your homie", data={}).add_to_hass(hass)
    MockConfigEntry(
        disabled_by=config_entries.ConfigEntryDisabler.USER,
        domain=DOMAIN,
        title="Your homie",
        data={},
    ).add_to_hass(hass)

    result = await hass.config_entries.flow.async_init(
        DOMAIN,
        context={"source": config_entries.SOURCE_USER},
    )

    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "already_spooked"
