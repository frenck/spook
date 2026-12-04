"""Tests for the spook__update_config_entry tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING
from unittest.mock import patch

from pytest_homeassistant.common import MockConfigEntry, mock_config_flow

from homeassistant.config_entries import (
    SOURCE_IGNORE,
    ConfigEntryDisabler,
    ConfigEntryState,
    ConfigFlow,
    OperationNotAllowed,
)

import pytest
from tests.ectoplasms.homeassistant.tools.garden_hub import async_setup_garden_hub

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.auth.models import User
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.homeassistant.tools.conftest import CallTool

_NAME = "spook__update_config_entry"
_GARDEN = "garden"


@pytest.fixture
async def hub(hass: HomeAssistant) -> ConfigEntry:
    """Return the config entry of the loaded garden hub."""
    sprinkler = await async_setup_garden_hub(hass, _GARDEN)
    entry = hass.config_entries.async_get_entry(sprinkler.config_entry_id)
    assert entry is not None
    return entry


async def test_rename(
    call: CallTool, hass_admin_user: MockUser, hub: ConfigEntry
) -> None:
    """Test a new title is set, with what it was before, by its short ID."""
    result = await call(
        _NAME,
        hass_admin_user,
        entry_id=f"{_GARDEN}:{hub.entry_id[-4:]}",
        title="  Back garden  ",
    )

    assert not result.error, result.data
    assert result.data["action"] == "updated"
    assert result.data["before"]["title"] == "Garden hub"
    assert result.data["after"]["title"] == "Back garden"
    assert "reloaded" not in result.data
    assert hub.title == "Back garden"


async def test_new_entities_off_does_not_reload(
    call: CallTool, hass_admin_user: MockUser, hub: ConfigEntry
) -> None:
    """Test new entities switch off without a reload: the switch says enabled."""
    result = await call(
        _NAME, hass_admin_user, entry_id=hub.entry_id, enable_new_entities=False
    )

    assert not result.error, result.data
    assert result.data["before"]["enable_new_entities"] is True
    assert result.data["after"]["enable_new_entities"] is False
    assert "reloaded" not in result.data
    assert hub.pref_disable_new_entities is True


async def test_polling_off_reloads_a_loaded_entry(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser, hub: ConfigEntry
) -> None:
    """Test a change to polling reloads the entry, like the system options do."""
    # Home Assistant sets an entry up from its config flow's module.
    with mock_config_flow(_GARDEN, ConfigFlow):
        result = await call(
            _NAME, hass_admin_user, entry_id=hub.entry_id, enable_polling=False
        )
        await hass.async_block_till_done()

    assert not result.error, result.data
    assert result.data["reloaded"] is True
    assert result.data["after"]["enable_polling"] is False
    assert hub.pref_disable_polling is True
    assert hub.state is ConfigEntryState.LOADED


async def test_polling_of_an_entry_that_cannot_unload(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser, hub: ConfigEntry
) -> None:
    """Test a refused reload still reports the saved setting, and a restart.

    The setting is saved before the reload, so a failure would leave the
    person thinking nothing changed, and a retry would say unchanged.
    """
    with patch.object(
        hass.config_entries, "async_reload", side_effect=OperationNotAllowed
    ):
        result = await call(
            _NAME, hass_admin_user, entry_id=hub.entry_id, enable_polling=False
        )
        await hass.async_block_till_done()

    assert not result.error, result.data
    assert result.data["action"] == "updated"
    assert result.data["reloaded"] is False
    assert "restarts" in result.data["note"]
    assert result.data["after"]["enable_polling"] is False
    assert hub.pref_disable_polling is True


async def test_polling_of_a_disabled_entry_does_not_reload(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a disabled entry gets the change, and stays as it is."""
    entry = MockConfigEntry(domain=_GARDEN, disabled_by=ConfigEntryDisabler.USER)
    entry.add_to_hass(hass)

    result = await call(
        _NAME, hass_admin_user, entry_id=entry.entry_id, enable_polling=False
    )

    assert not result.error, result.data
    assert "reloaded" not in result.data
    assert entry.pref_disable_polling is True


async def test_what_it_has_already_changes_nothing(
    call: CallTool, hass_admin_user: MockUser, hub: ConfigEntry
) -> None:
    """Test asking for what the entry has already is said, not an error."""
    result = await call(
        _NAME,
        hass_admin_user,
        entry_id=hub.entry_id,
        title="Garden hub",
        enable_polling=True,
    )

    assert not result.error, result.data
    assert result.data["action"] == "unchanged"


async def test_nothing_to_change_is_refused(
    call: CallTool, hass_admin_user: MockUser, hub: ConfigEntry
) -> None:
    """Test only an entry is more likely a mistake than a wish."""
    result = await call(_NAME, hass_admin_user, entry_id=hub.entry_id)

    assert result.error
    assert "Nothing was changed" in result.data["error"]


async def test_an_ignored_discovery_is_refused(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test an ignored discovery has no system options to change."""
    entry = MockConfigEntry(domain=_GARDEN, source=SOURCE_IGNORE, title="Ignored")
    entry.add_to_hass(hass)

    result = await call(_NAME, hass_admin_user, entry_id=entry.entry_id, title="New")

    assert result.error
    assert "chose to ignore" in result.data["error"]
    assert entry.title == "Ignored"


async def test_an_unknown_entry(call: CallTool, hass_admin_user: MockUser) -> None:
    """Test an entry that is not there is said to be not there."""
    result = await call(_NAME, hass_admin_user, entry_id="nope", title="New")

    assert result.error
    assert "config__get_config_entries" in result.data["error"]


async def test_refused_without_an_administrator(
    call: CallTool, paulus: User, hub: ConfigEntry
) -> None:
    """Test a user who is not an administrator changes nothing."""
    result = await call(_NAME, paulus, entry_id=hub.entry_id, title="Mine now")

    assert result.error
    assert hub.title == "Garden hub"
