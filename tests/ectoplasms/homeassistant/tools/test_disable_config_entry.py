"""Tests for the spook__disable_config_entry and spook__enable_config_entry tools."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING

from pytest_homeassistant.common import MockConfigEntry, mock_config_flow

from homeassistant.config_entries import (
    SOURCE_IGNORE,
    SOURCE_SYSTEM,
    ConfigEntryDisabler,
    ConfigEntryState,
    ConfigFlow,
)
from homeassistant.helpers import device_registry as dr, entity_registry as er

from custom_components.spook.const import DOMAIN as SPOOK
from custom_components.spook.usage.registry_removing import (
    DISABLING,
    changed_while_looking,
    not_what_was_shown,
)
import pytest
from tests.tool_helpers import SPOOK_CREDIT
from tests.ectoplasms.homeassistant.tools.conftest import confirming
from tests.ectoplasms.homeassistant.tools.garden_hub import (
    AUTOMATION,
    SPRINKLER,
    async_setup_garden_hub,
    join_while_looking,
)

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.auth.models import User
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.homeassistant.tools.conftest import CallTool

_DISABLE = "spook__disable_config_entry"
_ENABLE = "spook__enable_config_entry"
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


def _short(entry: ConfigEntry) -> str:
    """Return the short ID Home Assistant's own tools give an entry."""
    return f"{entry.domain}:{entry.entry_id[-4:]}"


async def test_the_preview_disables_nothing(
    call: CallTool, hass_admin_user: MockUser, hub: ConfigEntry
) -> None:
    """Test without confirm the entry, what goes off and its users are listed."""
    result = await call(_DISABLE, hass_admin_user, entry_id=hub.entry_id)

    assert not result.error, result.data
    data = result.data
    assert data["action"] == "nothing_disabled"
    assert data["config_entry"]["entry_id"] == hub.entry_id
    assert data["last_entry_of_integration"] is True
    assert [device["name"] for device in data["devices"]] == ["Sprinkler"]
    assert data["entities"] == [SPRINKLER]
    assert {(usage["id"], usage["matched_as"]) for usage in data["used_by"]} == {
        (AUTOMATION, "entity"),
        (AUTOMATION, "device"),
    }
    assert data["confirm"]
    assert hub.disabled_by is None
    assert hub.state is ConfigEntryState.LOADED


async def test_what_is_disabled_already_is_left_out(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser, hub: ConfigEntry
) -> None:
    """Test an entity somebody disabled already does not go off, so is not listed."""
    er.async_get(hass).async_update_entity(
        SPRINKLER, disabled_by=er.RegistryEntryDisabler.USER
    )

    result = await call(_DISABLE, hass_admin_user, entry_id=hub.entry_id)

    assert result.data["entities"] == []


async def test_another_integration_on_its_device_is_listed(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser, hub: ConfigEntry
) -> None:
    """Test an entity another integration put on its device is listed, and goes off.

    Home Assistant disables the device along with the entry, and a disabled
    device takes every entity on it along, whichever integration made it.
    """
    battery = MockConfigEntry(domain="battery_notes")
    battery.add_to_hass(hass)
    sprinkler = dr.async_entries_for_config_entry(dr.async_get(hass), hub.entry_id)[0]
    note = er.async_get(hass).async_get_or_create(
        "sensor",
        "battery_notes",
        "sprinkler_battery",
        config_entry=battery,
        device_id=sprinkler.id,
    )

    listed = await call(_DISABLE, hass_admin_user, entry_id=hub.entry_id)

    assert listed.data["entities"] == sorted([SPRINKLER, note.entity_id])

    result = await call(_DISABLE, hass_admin_user, entry_id=hub.entry_id, confirm=True)
    await hass.async_block_till_done()

    assert not result.error, result.data
    disabled = er.async_get(hass).async_get(note.entity_id)
    assert disabled is not None
    assert disabled.disabled_by is er.RegistryEntryDisabler.DEVICE


async def test_confirm_disables_it_and_enable_brings_it_back(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser, hub: ConfigEntry
) -> None:
    """Test the confirm disables the entry with its device and entity, and back.

    By the short ID Home Assistant's own tools hand out.
    """
    result = await call(_DISABLE, hass_admin_user, entry_id=_short(hub), confirm=True)
    await hass.async_block_till_done()

    assert not result.error, result.data
    assert result.data["action"] == "disabled"
    assert result.data["config_entry"]["state"] == "not_loaded"
    assert "1 place uses" in result.data["next"]
    assert hub.disabled_by is ConfigEntryDisabler.USER
    assert hub.state is ConfigEntryState.NOT_LOADED
    sprinkler = dr.async_entries_for_config_entry(dr.async_get(hass), hub.entry_id)[0]
    assert sprinkler.disabled_by is dr.DeviceEntryDisabler.CONFIG_ENTRY
    assert er.async_get(hass).async_get(SPRINKLER).disabled_by is not None

    # Home Assistant sets an entry up from its config flow's module.
    with mock_config_flow(_GARDEN, ConfigFlow):
        result = await call(_ENABLE, hass_admin_user, entry_id=_short(hub))
        await hass.async_block_till_done()

    assert not result.error, result.data
    assert result.data == {
        "action": "enabled",
        "config_entry": {
            "entry_id": hub.entry_id,
            "integration": _GARDEN,
            "title": "Garden hub",
            "state": "loaded",
            "source": "user",
        },
        "credit": SPOOK_CREDIT,
    }
    assert hub.disabled_by is None
    assert er.async_get(hass).async_get(SPRINKLER).disabled_by is None


async def test_a_stale_token_is_refused(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser, hub: ConfigEntry
) -> None:
    """Test a confirm for a list that no longer holds disables nothing."""
    listed = await call(_DISABLE, hass_admin_user, entry_id=hub.entry_id)
    er.async_get(hass).async_get_or_create(
        "switch", _GARDEN, "pump", suggested_object_id="pump", config_entry=hub
    )

    result = await call(
        _DISABLE, hass_admin_user, entry_id=hub.entry_id, confirm=listed.data["confirm"]
    )

    assert result.error
    assert result.data["error"] == not_what_was_shown(DISABLING)
    assert "Nothing was disabled" in result.data["error"]
    assert hub.disabled_by is None


async def test_a_removal_token_does_not_disable(
    call: CallTool, hass_admin_user: MockUser, hub: ConfigEntry
) -> None:
    """Test the token of the remove preview, for the same entry, is refused.

    The person agreed to something else.
    """
    removal = await call(
        "spook__remove_config_entry", hass_admin_user, entry_id=hub.entry_id
    )

    result = await call(
        _DISABLE,
        hass_admin_user,
        entry_id=hub.entry_id,
        confirm=removal.data["confirm"],
    )

    assert result.error
    assert hub.disabled_by is None


async def test_what_joins_while_looking_is_refused(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    hub: ConfigEntry,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test an entity joining the entry during the confirming call stops it."""
    listed = await call(_DISABLE, hass_admin_user, entry_id=hub.entry_id)
    sprinkler = dr.async_entries_for_config_entry(dr.async_get(hass), hub.entry_id)[0]
    join_while_looking(monkeypatch, hass, sprinkler)

    result = await call(
        _DISABLE, hass_admin_user, entry_id=hub.entry_id, confirm=listed.data["confirm"]
    )

    assert result.error
    assert result.data["error"] == changed_while_looking(DISABLING)
    assert hub.disabled_by is None


async def test_a_list_cut_at_the_limit_gets_no_token(
    call: CallTool, hass_admin_user: MockUser, hub: ConfigEntry
) -> None:
    """Test a preview that leaves rows out hands out no token."""
    result = await call(_DISABLE, hass_admin_user, entry_id=hub.entry_id, limit=1)

    assert "confirm" not in result.data
    assert "A confirm only disables what the person saw" in result.data["next"]


@pytest.mark.parametrize(
    "refused",
    [
        (_GARDEN, SOURCE_SYSTEM, None, "set up for itself"),
        (_GARDEN, SOURCE_IGNORE, None, "chose to ignore"),
        (SPOOK, "user", None, "Spook itself"),
        (_GARDEN, "user", ConfigEntryDisabler.USER, "disabled already"),
    ],
)
async def test_what_the_ui_does_not_disable_is_refused(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    refused: tuple[str, str, ConfigEntryDisabler | None, str],
) -> None:
    """Test entries the UI has no Disable for, Spook, and what is off, stay."""
    domain, source, disabled_by, why = refused
    entry = MockConfigEntry(domain=domain, source=source, disabled_by=disabled_by)
    entry.add_to_hass(hass)

    result = await call(
        _DISABLE, hass_admin_user, entry_id=entry.entry_id, confirm=True
    )

    assert result.error
    assert why in result.data["error"]
    assert entry.disabled_by is disabled_by


@pytest.mark.parametrize("name", [_DISABLE, _ENABLE])
async def test_an_unknown_entry(
    call: CallTool, hass_admin_user: MockUser, name: str
) -> None:
    """Test an entry that is not there is said to be not there."""
    result = await call(name, hass_admin_user, entry_id="garden:nope")

    assert result.error
    assert "config__get_config_entries" in result.data["error"]


async def test_a_short_id_that_fits_two_is_not_guessed(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a short ID fitting more than one entry finds neither."""
    for entry_id in ("01AAAAAAAAAAAAAAAAAAAAbeef", "01BBBBBBBBBBBBBBBBBBBBbeef"):
        MockConfigEntry(
            domain=_GARDEN, entry_id=entry_id, disabled_by=ConfigEntryDisabler.USER
        ).add_to_hass(hass)

    result = await call(_ENABLE, hass_admin_user, entry_id="garden:beef")

    assert result.error
    assert "fits more than one" in result.data["error"]


async def test_enabling_what_is_not_disabled_is_refused(
    call: CallTool, hass_admin_user: MockUser, hub: ConfigEntry
) -> None:
    """Test enabling an entry in use says so, and points at a reload."""
    result = await call(_ENABLE, hass_admin_user, entry_id=hub.entry_id)

    assert result.error
    assert "is not disabled" in result.data["error"]
    assert "config__reload_config_entry" in result.data["error"]


async def test_enabling_an_ignored_discovery_is_refused(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test an ignored discovery is not enabled, and points at unignoring."""
    entry = MockConfigEntry(domain=_GARDEN, source=SOURCE_IGNORE)
    entry.add_to_hass(hass)

    result = await call(_ENABLE, hass_admin_user, entry_id=entry.entry_id)

    assert result.error
    assert "spook__unignore_discovery" in result.data["error"]


@pytest.mark.parametrize("name", [_DISABLE, _ENABLE])
async def test_refused_without_an_administrator(
    hass: HomeAssistant, call: CallTool, paulus: User, name: str
) -> None:
    """Test a user who is not an administrator changes nothing."""
    entry = MockConfigEntry(domain=_GARDEN, disabled_by=ConfigEntryDisabler.USER)
    entry.add_to_hass(hass)

    result = await call(name, paulus, entry_id=entry.entry_id)

    assert result.error
    assert "administrators" in result.data["error"]
    assert entry.disabled_by is ConfigEntryDisabler.USER
