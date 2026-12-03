"""Tests for the device note."""

from __future__ import annotations

from typing import TYPE_CHECKING
from unittest.mock import AsyncMock, patch

import pytest
from pytest_homeassistant.common import (
    MockConfigEntry,
    MockModule,
    mock_config_flow,
    mock_integration,
    mock_platform,
)

from homeassistant.components.text import (
    ATTR_MAX,
    ATTR_VALUE,
    DOMAIN as TEXT_DOMAIN,
    SERVICE_SET_VALUE,
)
from homeassistant.config_entries import SOURCE_USER, ConfigEntryState, ConfigFlow
from homeassistant.const import ATTR_ENTITY_ID, CONF_DEVICE_ID, EntityCategory
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import device_registry as dr, entity_registry as er

from custom_components.spook.integrations.spook_device_note.const import (
    CONF_NOTE,
    DOMAIN,
)

if TYPE_CHECKING:
    from collections.abc import Iterator

    from homeassistant.core import HomeAssistant

_NOTE = "text.smoke_alarm_note"
_MAX_STATE_LENGTH = 255


@pytest.fixture(name="owner")
def fixture_owner(hass: HomeAssistant) -> Iterator[MockConfigEntry]:
    """Return the config entry of the integration the devices belong to."""
    mock_integration(
        hass,
        MockModule(
            "test",
            async_setup_entry=AsyncMock(return_value=None),
            async_unload_entry=AsyncMock(return_value=None),
        ),
    )
    mock_platform(hass, "test.config_flow", None)

    class _Flow(ConfigFlow, domain="test"):
        """A config flow, for the version of its entries."""

    entry = MockConfigEntry(domain="test")
    entry.add_to_hass(hass)
    with mock_config_flow("test", _Flow):
        yield entry


@pytest.fixture(name="smoke_alarm")
def fixture_smoke_alarm(
    owner: MockConfigEntry, device_registry: dr.DeviceRegistry
) -> dr.DeviceEntry:
    """Return a device of another integration, to write a note on."""
    return device_registry.async_get_or_create(
        config_entry_id=owner.entry_id,
        identifiers={("test", "smoke_alarm")},
        name="Smoke alarm",
    )


async def _set_up(
    hass: HomeAssistant, device_id: str, note: str | None = None
) -> MockConfigEntry:
    """Set a note on this device up for real."""
    options = {CONF_DEVICE_ID: device_id}
    if note is not None:
        options[CONF_NOTE] = note
    entry = MockConfigEntry(domain=DOMAIN, title="Smoke alarm", options=options)
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    return entry


async def _write(hass: HomeAssistant, note: str) -> None:
    """Write a note, the way the field on the device page does."""
    await hass.services.async_call(
        TEXT_DOMAIN,
        SERVICE_SET_VALUE,
        {ATTR_ENTITY_ID: _NOTE, ATTR_VALUE: note},
        blocking=True,
    )


async def test_the_note_sits_on_the_device(
    hass: HomeAssistant,
    entity_registry: er.EntityRegistry,
    smoke_alarm: dr.DeviceEntry,
) -> None:
    """Test the note joins the other integration's device, as configuration.

    The device page lists the entities linked to the device, and puts those
    of the configuration category under Configuration, as a field to edit.
    """
    entry = await _set_up(hass, smoke_alarm.id, "CR2032, hallway cupboard")

    (note,) = er.async_entries_for_config_entry(entity_registry, entry.entry_id)
    assert note.entity_id == _NOTE
    assert note.device_id == smoke_alarm.id
    assert note.entity_category is EntityCategory.CONFIG

    state = hass.states.get(_NOTE)
    assert state.state == "CR2032, hallway cupboard"
    assert state.attributes[ATTR_MAX] == _MAX_STATE_LENGTH


async def test_a_new_note_is_empty(
    hass: HomeAssistant, smoke_alarm: dr.DeviceEntry
) -> None:
    """Test a note made without text is empty, not unknown."""
    await _set_up(hass, smoke_alarm.id)

    assert hass.states.get(_NOTE).state == ""


async def test_a_written_note_is_kept_in_the_options(
    hass: HomeAssistant, smoke_alarm: dr.DeviceEntry
) -> None:
    """Test a note is in the config entry the moment it is written.

    The config entry is on disk shortly after. A restart, a crash or a reload
    finds the note there, without restore state.
    """
    entry = await _set_up(hass, smoke_alarm.id)

    await _write(hass, "Bought 2024")
    assert entry.options[CONF_NOTE] == "Bought 2024"
    assert hass.states.get(_NOTE).state == "Bought 2024"

    assert await hass.config_entries.async_reload(entry.entry_id)
    await hass.async_block_till_done()
    assert hass.states.get(_NOTE).state == "Bought 2024"


async def test_writing_the_note_does_not_reload(
    hass: HomeAssistant, smoke_alarm: dr.DeviceEntry
) -> None:
    """Test a note written changes the options, and starts nothing over."""
    await _set_up(hass, smoke_alarm.id)

    with patch.object(hass.config_entries, "async_reload") as reload:
        await _write(hass, "Bought 2024")
        await hass.async_block_till_done()

    reload.assert_not_called()


async def test_a_note_too_long_is_refused(
    hass: HomeAssistant, smoke_alarm: dr.DeviceEntry
) -> None:
    """Test Home Assistant refuses more than a state can hold, and keeps the old."""
    entry = await _set_up(hass, smoke_alarm.id, "Short")

    with pytest.raises(ServiceValidationError):
        await _write(hass, "x" * (_MAX_STATE_LENGTH + 1))

    assert entry.options[CONF_NOTE] == "Short"
    assert hass.states.get(_NOTE).state == "Short"


async def test_core_only_unlinks_a_removed_device(
    hass: HomeAssistant,
    entity_registry: er.EntityRegistry,
    device_registry: dr.DeviceRegistry,
    smoke_alarm: dr.DeviceEntry,
) -> None:
    """Test the premise: a removed device leaves other integrations' entities.

    Home Assistant removes the entities of the device's own integration, and
    only unlinks the rest. A note would stay behind, on no device at all,
    unless it removes itself.
    """
    other = MockConfigEntry(domain="other")
    other.add_to_hass(hass)
    entity_registry.async_get_or_create(
        "text",
        "other",
        "note",
        config_entry=other,
        device_id=smoke_alarm.id,
        suggested_object_id="other_note",
    )

    device_registry.async_remove_device(smoke_alarm.id)
    await hass.async_block_till_done()

    left_behind = entity_registry.async_get("text.other_note")
    assert left_behind is not None
    assert left_behind.device_id is None


async def test_a_removed_device_takes_the_note_with_it(
    hass: HomeAssistant,
    entity_registry: er.EntityRegistry,
    device_registry: dr.DeviceRegistry,
    smoke_alarm: dr.DeviceEntry,
) -> None:
    """Test the helper is cleaned up once its device is gone for good."""
    entry = await _set_up(hass, smoke_alarm.id, "CR2032")

    device_registry.async_remove_device(smoke_alarm.id)
    await hass.async_block_till_done()

    assert hass.config_entries.async_get_entry(entry.entry_id) is None
    assert entity_registry.async_get(_NOTE) is None


async def test_removing_the_integration_takes_the_note_with_it(
    hass: HomeAssistant, owner: MockConfigEntry, smoke_alarm: dr.DeviceEntry
) -> None:
    """Test removing the device's integration removes its device, and the note."""
    entry = await _set_up(hass, smoke_alarm.id, "CR2032")

    await hass.config_entries.async_remove(owner.entry_id)
    await hass.async_block_till_done()

    assert hass.config_entries.async_get_entry(entry.entry_id) is None


async def test_a_reloaded_integration_keeps_the_note(
    hass: HomeAssistant, owner: MockConfigEntry, smoke_alarm: dr.DeviceEntry
) -> None:
    """Test a reload, or a restart, of the device's integration removes nothing."""
    assert await hass.config_entries.async_setup(owner.entry_id)
    entry = await _set_up(hass, smoke_alarm.id, "CR2032")

    assert await hass.config_entries.async_reload(owner.entry_id)
    await hass.async_block_till_done()

    assert entry.state is ConfigEntryState.LOADED
    assert hass.states.get(_NOTE).state == "CR2032"


async def test_a_disabled_device_keeps_the_note(
    hass: HomeAssistant,
    device_registry: dr.DeviceRegistry,
    smoke_alarm: dr.DeviceEntry,
) -> None:
    """Test disabling the device is not removing it, and the note stays."""
    entry = await _set_up(hass, smoke_alarm.id, "CR2032")

    device_registry.async_update_device(
        smoke_alarm.id, disabled_by=dr.DeviceEntryDisabler.USER
    )
    await hass.async_block_till_done()

    assert hass.config_entries.async_get_entry(entry.entry_id) is not None
    assert entry.options[CONF_NOTE] == "CR2032"


async def test_a_device_that_is_gone_leaves_the_note_readable(
    hass: HomeAssistant, entity_registry: er.EntityRegistry
) -> None:
    """Test a note set up for a device that is gone still loads, on no device."""
    entry = await _set_up(hass, "0123456789abcdef0123456789abcdef", "CR2032")

    (note,) = er.async_entries_for_config_entry(entity_registry, entry.entry_id)
    assert note.device_id is None
    assert hass.states.get(note.entity_id).state == "CR2032"


async def test_the_config_flow_creates_the_helper(
    hass: HomeAssistant, smoke_alarm: dr.DeviceEntry
) -> None:
    """Test the flow takes a device and a note, named after the device."""
    result = await hass.config_entries.flow.async_init(
        DOMAIN, context={"source": SOURCE_USER}
    )
    assert result["type"] is FlowResultType.FORM

    result = await hass.config_entries.flow.async_configure(
        result["flow_id"],
        {CONF_DEVICE_ID: smoke_alarm.id, CONF_NOTE: "CR2032"},
    )
    await hass.async_block_till_done()

    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert result["title"] == "Smoke alarm"
    assert result["options"] == {CONF_DEVICE_ID: smoke_alarm.id, CONF_NOTE: "CR2032"}
    assert hass.states.get(_NOTE).state == "CR2032"


async def test_the_config_flow_takes_the_name_given_by_the_user(
    hass: HomeAssistant,
    device_registry: dr.DeviceRegistry,
    smoke_alarm: dr.DeviceEntry,
) -> None:
    """Test the title is the name people know the device by."""
    device_registry.async_update_device(smoke_alarm.id, name_by_user="Hallway alarm")

    result = await hass.config_entries.flow.async_init(
        DOMAIN, context={"source": SOURCE_USER}
    )
    result = await hass.config_entries.flow.async_configure(
        result["flow_id"], {CONF_DEVICE_ID: smoke_alarm.id}
    )
    await hass.async_block_till_done()

    assert result["title"] == "Hallway alarm"


async def test_the_config_flow_refuses_a_second_note(
    hass: HomeAssistant, smoke_alarm: dr.DeviceEntry
) -> None:
    """Test one note per device: a second would be another field named Note."""
    await _set_up(hass, smoke_alarm.id)

    result = await hass.config_entries.flow.async_init(
        DOMAIN, context={"source": SOURCE_USER}
    )
    result = await hass.config_entries.flow.async_configure(
        result["flow_id"], {CONF_DEVICE_ID: smoke_alarm.id}
    )

    assert result["type"] is FlowResultType.FORM
    assert result["errors"] == {"base": "device_has_a_note"}


async def test_the_config_flow_refuses_a_note_too_long(
    hass: HomeAssistant, smoke_alarm: dr.DeviceEntry
) -> None:
    """Test the flow refuses a note no state can hold."""
    result = await hass.config_entries.flow.async_init(
        DOMAIN, context={"source": SOURCE_USER}
    )
    result = await hass.config_entries.flow.async_configure(
        result["flow_id"],
        {CONF_DEVICE_ID: smoke_alarm.id, CONF_NOTE: "x" * (_MAX_STATE_LENGTH + 1)},
    )

    assert result["type"] is FlowResultType.FORM
    assert result["errors"] == {"base": "note_too_long"}


async def test_the_options_move_the_note(
    hass: HomeAssistant,
    entity_registry: er.EntityRegistry,
    device_registry: dr.DeviceRegistry,
    owner: MockConfigEntry,
    smoke_alarm: dr.DeviceEntry,
) -> None:
    """Test moving the note to another device, and the note going along."""
    replacement = device_registry.async_get_or_create(
        config_entry_id=owner.entry_id,
        identifiers={("test", "new_smoke_alarm")},
        name="New smoke alarm",
    )
    entry = await _set_up(hass, smoke_alarm.id, "CR2032")

    result = await hass.config_entries.options.async_init(entry.entry_id)
    assert result["type"] is FlowResultType.FORM
    result = await hass.config_entries.options.async_configure(
        result["flow_id"], {CONF_DEVICE_ID: replacement.id}
    )
    await hass.async_block_till_done()

    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert entry.options == {CONF_DEVICE_ID: replacement.id, CONF_NOTE: "CR2032"}
    (note,) = er.async_entries_for_config_entry(entity_registry, entry.entry_id)
    assert note.device_id == replacement.id
    assert hass.states.get(note.entity_id).state == "CR2032"

    # The old device goes, and takes nothing along: the note moved.
    device_registry.async_remove_device(smoke_alarm.id)
    await hass.async_block_till_done()
    assert hass.config_entries.async_get_entry(entry.entry_id) is not None


async def test_the_options_refuse_a_device_with_a_note(
    hass: HomeAssistant,
    device_registry: dr.DeviceRegistry,
    owner: MockConfigEntry,
    smoke_alarm: dr.DeviceEntry,
) -> None:
    """Test a note cannot move onto a device that has one, but can stay put."""
    doorbell = device_registry.async_get_or_create(
        config_entry_id=owner.entry_id,
        identifiers={("test", "doorbell")},
        name="Doorbell",
    )
    await _set_up(hass, doorbell.id)
    entry = await _set_up(hass, smoke_alarm.id)

    result = await hass.config_entries.options.async_init(entry.entry_id)
    result = await hass.config_entries.options.async_configure(
        result["flow_id"], {CONF_DEVICE_ID: doorbell.id}
    )
    assert result["type"] is FlowResultType.FORM
    assert result["errors"] == {"base": "device_has_a_note"}

    result = await hass.config_entries.options.async_configure(
        result["flow_id"], {CONF_DEVICE_ID: smoke_alarm.id}
    )
    assert result["type"] is FlowResultType.CREATE_ENTRY
