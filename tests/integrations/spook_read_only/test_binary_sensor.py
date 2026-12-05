"""Tests for the read-only copy."""

from __future__ import annotations

from typing import TYPE_CHECKING

import pytest
from pytest_homeassistant.common import MockConfigEntry

from homeassistant import config_entries
from homeassistant.components.binary_sensor import BinarySensorDeviceClass
from homeassistant.const import (
    ATTR_DEVICE_CLASS,
    ATTR_ENTITY_ID,
    CONF_ENTITY_ID,
    CONF_NAME,
    STATE_OFF,
    STATE_ON,
    STATE_UNAVAILABLE,
    STATE_UNKNOWN,
)
from homeassistant.core import Context
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.helpers import entity_registry as er
from homeassistant.setup import async_setup_component

from custom_components.spook.integrations.spook_read_only.const import (
    ATTR_SOURCE_STATE,
    DOMAIN,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import device_registry as dr

_COPY = "binary_sensor.read_only"
_HALF_OPEN = 40


async def _set_up(hass: HomeAssistant, source: str) -> MockConfigEntry:
    """Set a copy of this source up for real."""
    entry = MockConfigEntry(
        domain=DOMAIN,
        title="Read only",
        options={CONF_NAME: "Read only", CONF_ENTITY_ID: source},
    )
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    return entry


@pytest.mark.parametrize(
    ("source", "source_state", "expected", "device_class"),
    [
        # Secured, or not: off only for locked and closed.
        ("lock.front_door", "locked", STATE_OFF, BinarySensorDeviceClass.LOCK),
        ("lock.front_door", "unlocked", STATE_ON, BinarySensorDeviceClass.LOCK),
        ("lock.front_door", "jammed", STATE_ON, BinarySensorDeviceClass.LOCK),
        ("lock.front_door", "locking", STATE_ON, BinarySensorDeviceClass.LOCK),
        ("lock.front_door", "unlocking", STATE_ON, BinarySensorDeviceClass.LOCK),
        ("lock.front_door", "open", STATE_ON, BinarySensorDeviceClass.LOCK),
        ("lock.front_door", "opening", STATE_ON, BinarySensorDeviceClass.LOCK),
        ("cover.garage", "closed", STATE_OFF, BinarySensorDeviceClass.OPENING),
        ("cover.garage", "open", STATE_ON, BinarySensorDeviceClass.OPENING),
        ("cover.garage", "opening", STATE_ON, BinarySensorDeviceClass.OPENING),
        ("cover.garage", "closing", STATE_ON, BinarySensorDeviceClass.OPENING),
        ("valve.water", "closed", STATE_OFF, BinarySensorDeviceClass.OPENING),
        ("valve.water", "open", STATE_ON, BinarySensorDeviceClass.OPENING),
        ("valve.water", "closing", STATE_ON, BinarySensorDeviceClass.OPENING),
        # On or off, and nothing made up for anything else.
        ("switch.heating", STATE_ON, STATE_ON, None),
        ("switch.heating", STATE_OFF, STATE_OFF, None),
        ("switch.heating", "half", STATE_UNKNOWN, None),
        ("light.porch", STATE_ON, STATE_ON, None),
        ("fan.attic", STATE_OFF, STATE_OFF, None),
        ("siren.alarm", STATE_ON, STATE_ON, None),
        ("input_boolean.guests", STATE_ON, STATE_ON, None),
        ("humidifier.bedroom", STATE_OFF, STATE_OFF, None),
        # Nobody knows, so neither does the copy.
        ("lock.front_door", STATE_UNKNOWN, STATE_UNKNOWN, BinarySensorDeviceClass.LOCK),
        ("cover.garage", STATE_UNKNOWN, STATE_UNKNOWN, BinarySensorDeviceClass.OPENING),
        ("switch.heating", STATE_UNKNOWN, STATE_UNKNOWN, None),
    ],
)
async def test_it_shows_the_source(
    hass: HomeAssistant,
    source: str,
    source_state: str,
    expected: str,
    device_class: BinarySensorDeviceClass | None,
) -> None:
    """Test every kind of source reads right, the in-between states too."""
    hass.states.async_set(source, source_state)
    await _set_up(hass, source)

    state = hass.states.get(_COPY)
    assert state.state == expected
    assert state.attributes.get(ATTR_DEVICE_CLASS) == device_class
    assert state.attributes[ATTR_ENTITY_ID] == source
    assert state.attributes[ATTR_SOURCE_STATE] == source_state


@pytest.mark.parametrize(
    ("cover_device_class", "expected"),
    [
        ("garage", BinarySensorDeviceClass.GARAGE_DOOR),
        ("door", BinarySensorDeviceClass.DOOR),
        ("window", BinarySensorDeviceClass.WINDOW),
        ("blind", BinarySensorDeviceClass.OPENING),
        ("gate", BinarySensorDeviceClass.OPENING),
    ],
)
async def test_a_cover_is_shown_as_what_it_is(
    hass: HomeAssistant,
    cover_device_class: str,
    expected: BinarySensorDeviceClass,
) -> None:
    """Test a garage door stays a garage door, and a window a window."""
    hass.states.async_set(
        "cover.thing", "open", {ATTR_DEVICE_CLASS: cover_device_class}
    )
    await _set_up(hass, "cover.thing")

    assert hass.states.get(_COPY).attributes[ATTR_DEVICE_CLASS] == expected


async def test_it_takes_the_position_along(hass: HomeAssistant) -> None:
    """Test a cover half open says how far, and loses it when it is gone."""
    hass.states.async_set("cover.blind", "open", {"current_position": _HALF_OPEN})
    await _set_up(hass, "cover.blind")
    assert hass.states.get(_COPY).attributes["current_position"] == _HALF_OPEN

    # Unavailable shows no attributes of the state before it.
    hass.states.async_set("cover.blind", STATE_UNAVAILABLE)
    await hass.async_block_till_done()
    assert "current_position" not in hass.states.get(_COPY).attributes

    hass.states.async_set("cover.blind", "open")
    await hass.async_block_till_done()
    assert "current_position" not in hass.states.get(_COPY).attributes


async def test_a_light_gets_no_brightness(hass: HomeAssistant) -> None:
    """Test only the state and the position are copied, nothing else."""
    hass.states.async_set("light.porch", STATE_ON, {"brightness": 128})
    await _set_up(hass, "light.porch")

    assert set(hass.states.get(_COPY).attributes) == {
        ATTR_ENTITY_ID,
        ATTR_SOURCE_STATE,
        "friendly_name",
    }


async def test_it_follows_the_source(hass: HomeAssistant) -> None:
    """Test a change of the source shows up, under the change that caused it."""
    hass.states.async_set("lock.front_door", "locked")
    await _set_up(hass, "lock.front_door")

    context = Context()
    hass.states.async_set("lock.front_door", "jammed", context=context)
    await hass.async_block_till_done()

    state = hass.states.get(_COPY)
    assert state.state == STATE_ON
    assert state.attributes[ATTR_SOURCE_STATE] == "jammed"
    assert state.context.id == context.id


async def test_it_is_unavailable_with_its_source(hass: HomeAssistant) -> None:
    """Test it does not go on showing the last state it had."""
    hass.states.async_set("lock.front_door", "locked")
    await _set_up(hass, "lock.front_door")

    hass.states.async_set("lock.front_door", STATE_UNAVAILABLE)
    await hass.async_block_till_done()
    state = hass.states.get(_COPY)
    assert state.state == STATE_UNAVAILABLE
    assert ATTR_SOURCE_STATE not in state.attributes

    hass.states.async_set("lock.front_door", "unlocked")
    await hass.async_block_till_done()
    assert hass.states.get(_COPY).state == STATE_ON


async def test_a_missing_source_is_unavailable(hass: HomeAssistant) -> None:
    """Test a source that is not there makes no state up."""
    await _set_up(hass, "lock.front_door")

    assert hass.states.get(_COPY).state == STATE_UNAVAILABLE


async def test_it_cannot_control_the_source(hass: HomeAssistant) -> None:
    """Test no action reaches the source through the copy.

    A binary sensor has no actions of its own, and the generic ones turn
    nothing on or off that is not theirs.
    """
    assert await async_setup_component(hass, "homeassistant", {})
    assert await async_setup_component(
        hass, "input_boolean", {"input_boolean": {"guests": {"initial": True}}}
    )
    await hass.async_block_till_done()
    await _set_up(hass, "input_boolean.guests")
    assert hass.states.get(_COPY).state == STATE_ON

    assert not hass.services.async_services_for_domain(DOMAIN)
    assert not hass.services.async_services_for_domain("binary_sensor")

    for service in ("turn_off", "toggle"):
        await hass.services.async_call(
            "homeassistant", service, {ATTR_ENTITY_ID: _COPY}, blocking=True
        )
    await hass.services.async_call(
        "input_boolean", "turn_off", {ATTR_ENTITY_ID: _COPY}, blocking=True
    )
    await hass.async_block_till_done()

    assert hass.states.get("input_boolean.guests").state == STATE_ON
    assert hass.states.get(_COPY).state == STATE_ON


async def test_a_renamed_source_is_followed(
    hass: HomeAssistant,
    entity_registry: er.EntityRegistry,
) -> None:
    """Test the copy keeps showing the source under its new name."""
    entity_registry.async_get_or_create(
        "lock", "test", "front", suggested_object_id="front_door"
    )
    hass.states.async_set("lock.front_door", "locked")
    entry = await _set_up(hass, "lock.front_door")

    entity_registry.async_update_entity(
        "lock.front_door", new_entity_id="lock.voordeur"
    )
    await hass.async_block_till_done()
    hass.states.async_set("lock.voordeur", "unlocked")
    await hass.async_block_till_done()

    assert entry.options[CONF_ENTITY_ID] == "lock.voordeur"
    state = hass.states.get(_COPY)
    assert state.state == STATE_ON
    assert state.attributes[ATTR_ENTITY_ID] == "lock.voordeur"


async def test_a_source_given_by_its_registry_id_is_followed(
    hass: HomeAssistant,
    entity_registry: er.EntityRegistry,
) -> None:
    """Test a source stored as its registry ID is not stuck unavailable."""
    source = entity_registry.async_get_or_create(
        "lock", "test", "front", suggested_object_id="front_door"
    )
    hass.states.async_set("lock.front_door", "locked")
    await _set_up(hass, source.id)

    assert hass.states.get(_COPY).state == STATE_OFF


async def test_a_registry_id_that_is_gone_is_unavailable(
    hass: HomeAssistant,
) -> None:
    """Test a source stored as a registry ID nobody knows sets up, unavailable.

    It has no domain to read: splitting one off raised, and the copy failed to
    set up instead of saying it has nothing to show.
    """
    await _set_up(hass, "0123456789abcdef0123456789abcdef")

    assert hass.states.get(_COPY).state == STATE_UNAVAILABLE


async def test_a_removed_source_takes_the_copy_with_it(
    hass: HomeAssistant,
    entity_registry: er.EntityRegistry,
) -> None:
    """Test the helper is cleaned up once its source is gone for good."""
    entity_registry.async_get_or_create(
        "lock", "test", "front", suggested_object_id="front_door"
    )
    hass.states.async_set("lock.front_door", "locked")
    entry = await _set_up(hass, "lock.front_door")

    entity_registry.async_remove("lock.front_door")
    await hass.async_block_till_done()

    assert hass.config_entries.async_get_entry(entry.entry_id) is None
    assert entity_registry.async_get(_COPY) is None


async def test_the_copy_joins_the_source_device(
    hass: HomeAssistant,
    entity_registry: er.EntityRegistry,
    device_registry: dr.DeviceRegistry,
) -> None:
    """Test the copy shows up on the device of what it copies."""
    device_entry = MockConfigEntry(domain="test")
    device_entry.add_to_hass(hass)
    device = device_registry.async_get_or_create(
        config_entry_id=device_entry.entry_id, identifiers={("test", "door")}
    )
    entity_registry.async_get_or_create(
        "lock",
        "test",
        "front",
        suggested_object_id="front_door",
        device_id=device.id,
    )
    hass.states.async_set("lock.front_door", "locked")
    entry = await _set_up(hass, "lock.front_door")

    (copy,) = er.async_entries_for_config_entry(entity_registry, entry.entry_id)
    assert copy.device_id == device.id


async def test_the_config_flow_creates_the_helper(hass: HomeAssistant) -> None:
    """Test the flow takes a name and a source, and nothing else."""
    hass.states.async_set("lock.front_door", "locked")
    result = await hass.config_entries.flow.async_init(
        DOMAIN, context={"source": config_entries.SOURCE_USER}
    )
    assert result["type"] is FlowResultType.FORM

    result = await hass.config_entries.flow.async_configure(
        result["flow_id"],
        {CONF_NAME: "Front door", CONF_ENTITY_ID: "lock.front_door"},
    )
    await hass.async_block_till_done()

    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert result["title"] == "Front door"
    assert result["options"] == {
        CONF_NAME: "Front door",
        CONF_ENTITY_ID: "lock.front_door",
    }
    assert hass.states.get("binary_sensor.front_door").state == STATE_OFF


async def test_the_config_flow_takes_no_sensor(hass: HomeAssistant) -> None:
    """Test a source that is already read-only, or no on and off, is refused."""
    result = await hass.config_entries.flow.async_init(
        DOMAIN, context={"source": config_entries.SOURCE_USER}
    )

    with pytest.raises(Exception, match="entity_id"):
        await hass.config_entries.flow.async_configure(
            result["flow_id"],
            {CONF_NAME: "Nope", CONF_ENTITY_ID: "climate.living_room"},
        )


async def test_the_options_change_the_source(hass: HomeAssistant) -> None:
    """Test pointing the copy at another source, without starting over."""
    hass.states.async_set("lock.front_door", "locked")
    hass.states.async_set("lock.back_door", "unlocked")
    entry = await _set_up(hass, "lock.front_door")
    assert hass.states.get(_COPY).state == STATE_OFF

    result = await hass.config_entries.options.async_init(entry.entry_id)
    assert result["type"] is FlowResultType.FORM
    result = await hass.config_entries.options.async_configure(
        result["flow_id"], {CONF_ENTITY_ID: "lock.back_door"}
    )
    await hass.async_block_till_done()

    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert entry.options[CONF_ENTITY_ID] == "lock.back_door"
    assert hass.states.get(_COPY).state == STATE_ON
