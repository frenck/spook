"""Tests for the spook__remove_config_entry tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from types import SimpleNamespace
from typing import TYPE_CHECKING

from pytest_homeassistant.common import MockConfigEntry

from homeassistant.config_entries import (
    SOURCE_IGNORE,
    SOURCE_IMPORT,
    SOURCE_SYSTEM,
    ConfigEntryState,
)
from homeassistant.helpers import device_registry as dr, entity_registry as er

from custom_components.spook.const import DOMAIN as SPOOK
from custom_components.spook.registry_removing import NOT_WHAT_WAS_SHOWN
import pytest
from tests.ectoplasms.homeassistant.tools.conftest import confirming
from tests.ectoplasms.homeassistant.tools.garden_hub import (
    AUTOMATION,
    SPRINKLER,
    async_setup_garden_hub,
)

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.auth.models import User
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.homeassistant.tools.conftest import CallTool

_NAME = "spook__remove_config_entry"
_GARDEN = "garden"


@pytest.fixture
def call(call: CallTool) -> CallTool:
    """Confirm the way a model does: with the token of the list it was shown."""
    return confirming(call)


@pytest.fixture
async def hub(hass: HomeAssistant) -> ConfigEntry:
    """Return the config entry of the loaded garden hub."""
    sprinkler = await async_setup_garden_hub(hass, _GARDEN)
    entry = hass.config_entries.async_get_entry(sprinkler.config_entry_id)
    assert entry is not None
    return entry


async def test_the_preview_removes_nothing(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser, hub: ConfigEntry
) -> None:
    """Test without confirm the entry, what goes along and its users are listed."""
    result = await call(_NAME, hass_admin_user, entry_id=hub.entry_id)

    assert not result.error
    data = result.data
    assert data["action"] == "nothing_removed"
    assert data["config_entry"] == {
        "entry_id": hub.entry_id,
        "integration": _GARDEN,
        "title": "Garden hub",
        "state": "loaded",
        "source": "user",
    }
    assert data["last_entry_of_integration"] is True
    assert [device["name"] for device in data["devices"]] == ["Sprinkler"]
    assert data["entities"] == [SPRINKLER]

    # One automation, using the sprinkler twice: by its entity, by its device.
    assert data["used_by_places"] == 1
    assert {(usage["id"], usage["matched_as"]) for usage in data["used_by"]} == {
        (AUTOMATION, "entity"),
        (AUTOMATION, "device"),
    }
    assert "Dashboards." in data["not_looked_at_for_devices"]
    assert data["confirm"]
    assert hass.config_entries.async_get_entry(hub.entry_id) is not None


async def test_confirm_removes_it_and_says_what_broke(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser, hub: ConfigEntry
) -> None:
    """Test confirming removes the entry, its device and its entity."""
    result = await call(_NAME, hass_admin_user, entry_id=hub.entry_id, confirm=True)
    await hass.async_block_till_done()

    assert not result.error
    assert result.data["action"] == "removed"
    assert result.data["broken_references"] == 1
    assert "spook__list_ghosts" in result.data["next"]
    assert hass.config_entries.async_get_entry(hub.entry_id) is None
    assert not dr.async_entries_for_config_entry(dr.async_get(hass), hub.entry_id)
    assert er.async_get(hass).async_get(SPRINKLER) is None


async def test_a_stale_token_is_refused(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser, hub: ConfigEntry
) -> None:
    """Test a confirm for a list that no longer holds removes nothing.

    An entity joined the entry after the person saw the list.
    """
    listed = await call(_NAME, hass_admin_user, entry_id=hub.entry_id)
    er.async_get(hass).async_get_or_create(
        "switch", _GARDEN, "pump", suggested_object_id="pump", config_entry=hub
    )

    result = await call(
        _NAME, hass_admin_user, entry_id=hub.entry_id, confirm=listed.data["confirm"]
    )

    assert result.error
    assert result.data["error"] == NOT_WHAT_WAS_SHOWN
    assert hass.config_entries.async_get_entry(hub.entry_id) is not None


async def test_another_entry_is_not_the_last(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser, hub: ConfigEntry
) -> None:
    """Test a second entry in use means this one is not the last.

    An ignored discovery does not count: it does nothing.
    """
    MockConfigEntry(domain=_GARDEN, title="Shed").add_to_hass(hass)
    MockConfigEntry(domain=_GARDEN, source=SOURCE_IGNORE).add_to_hass(hass)

    result = await call(_NAME, hass_admin_user, entry_id=hub.entry_id)

    assert result.data["last_entry_of_integration"] is False


async def test_an_entry_from_yaml_says_it_comes_back(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test an imported entry is removable, with the warning it returns."""
    entry = MockConfigEntry(domain=_GARDEN, source=SOURCE_IMPORT, title="YAML")
    entry.add_to_hass(hass)
    hass.data["lovelace"] = SimpleNamespace(dashboards={})

    result = await call(_NAME, hass_admin_user, entry_id=entry.entry_id)

    assert not result.error
    assert "next restart" in result.data["from_yaml"]


@pytest.mark.parametrize(
    "refused",
    [
        (_GARDEN, SOURCE_SYSTEM, "set up for itself"),
        (_GARDEN, SOURCE_IGNORE, "chose to ignore"),
        (SPOOK, "user", "Spook itself"),
    ],
)
async def test_what_the_ui_does_not_delete_is_refused(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    refused: tuple[str, str, str],
) -> None:
    """Test entries the UI has no delete for, or that are Spook, stay."""
    domain, source, why = refused
    entry = MockConfigEntry(domain=domain, source=source)
    entry.add_to_hass(hass)

    result = await call(_NAME, hass_admin_user, entry_id=entry.entry_id, confirm=True)

    assert result.error
    assert why in result.data["error"]
    assert hass.config_entries.async_get_entry(entry.entry_id) is not None


async def test_an_unknown_entry(call: CallTool, hass_admin_user: MockUser) -> None:
    """Test an entry that is not there is said to be not there."""
    result = await call(_NAME, hass_admin_user, entry_id="nope")

    assert result.error
    assert "config__get_config_entries" in result.data["error"]


async def test_refused_without_an_administrator(
    hass: HomeAssistant, call: CallTool, paulus: User, hub: ConfigEntry
) -> None:
    """Test a user who is not an administrator removes nothing, sees nothing."""
    result = await call(_NAME, paulus, entry_id=hub.entry_id)

    assert result.error
    assert "administrators" in result.data["error"]
    assert hub.state is ConfigEntryState.LOADED
    assert hass.config_entries.async_get_entry(hub.entry_id) is not None


async def test_refused_without_a_user(
    hass: HomeAssistant, call: CallTool, hub: ConfigEntry
) -> None:
    """Test a request without a user removes nothing."""
    result = await call(_NAME, None, entry_id=hub.entry_id)

    assert result.error
    assert "no user" in result.data["error"]
    assert hass.config_entries.async_get_entry(hub.entry_id) is not None
