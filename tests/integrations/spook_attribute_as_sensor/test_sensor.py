"""Tests for the attribute as sensor helper."""

from __future__ import annotations

from datetime import date, datetime
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry
import pytest

from homeassistant import config_entries
from homeassistant.components.sensor import CONF_STATE_CLASS
from homeassistant.const import (
    ATTR_DEVICE_CLASS,
    ATTR_UNIT_OF_MEASUREMENT,
    CONF_ATTRIBUTE,
    CONF_DEVICE_CLASS,
    CONF_ENTITY_ID,
    CONF_NAME,
    CONF_UNIT_OF_MEASUREMENT,
    STATE_OFF,
    STATE_ON,
    STATE_UNAVAILABLE,
    STATE_UNKNOWN,
)
from homeassistant.core import Context
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.util import dt as dt_util

from custom_components.spook.integrations.spook_attribute_as_sensor.const import (
    DOMAIN,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import device_registry as dr, entity_registry as er

_SOURCE = "climate.living_room"
_SENSOR = "sensor.living_room_setpoint"
_TEMPERATURE = {
    CONF_UNIT_OF_MEASUREMENT: "°C",
    CONF_DEVICE_CLASS: "temperature",
    CONF_STATE_CLASS: "measurement",
}


async def _set_up(
    hass: HomeAssistant, attribute: str = "temperature", **options: Any
) -> MockConfigEntry:
    """Set the helper up for real."""
    entry = MockConfigEntry(
        domain=DOMAIN,
        title="Living room setpoint",
        options={
            CONF_NAME: "Living room setpoint",
            CONF_ENTITY_ID: _SOURCE,
            CONF_ATTRIBUTE: attribute,
            **options,
        },
    )
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    return entry


def _state(hass: HomeAssistant) -> str:
    """Return what the sensor says."""
    return hass.states.get(_SENSOR).state


async def test_it_takes_the_attribute(hass: HomeAssistant) -> None:
    """Test the value is the attribute's, with the unit and classes picked.

    The state class is what gets it long-term statistics: the reason most
    people write a template sensor for an attribute in the first place.
    """
    hass.states.async_set(_SOURCE, "heat", {"temperature": 21.5})
    await _set_up(hass, **_TEMPERATURE)

    state = hass.states.get(_SENSOR)
    assert state.state == "21.5"
    assert state.attributes[ATTR_UNIT_OF_MEASUREMENT] == "°C"
    assert state.attributes[ATTR_DEVICE_CLASS] == "temperature"
    assert state.attributes["state_class"] == "measurement"
    assert state.attributes["entity_id"] == _SOURCE
    assert state.attributes["attribute"] == "temperature"


async def test_it_follows_the_source(hass: HomeAssistant) -> None:
    """Test a new value is taken, under the change that caused it."""
    hass.states.async_set(_SOURCE, "heat", {"temperature": 21.5})
    await _set_up(hass, **_TEMPERATURE)

    context = Context()
    hass.states.async_set(_SOURCE, "heat", {"temperature": 19}, context=context)
    await hass.async_block_till_done()

    state = hass.states.get(_SENSOR)
    assert state.state == "19"
    assert state.context.id == context.id


async def test_a_number_written_as_text_is_a_number(hass: HomeAssistant) -> None:
    """Test an attribute holding "21.5" still counts as a number."""
    hass.states.async_set(_SOURCE, "heat", {"temperature": "21.5"})
    await _set_up(hass, **_TEMPERATURE)

    assert _state(hass) == "21.5"


@pytest.mark.parametrize(
    "not_a_number",
    ["warm", True, [21, 22], {"low": 19}, "nan", float("inf")],
)
async def test_an_amount_takes_numbers_only(
    hass: HomeAssistant, not_a_number: object
) -> None:
    """Test a sensor with a unit or a class is unavailable without a number.

    A state class on a value that is not a number breaks the statistics, and
    true is no number to anyone but Python.
    """
    hass.states.async_set(_SOURCE, "heat", {"temperature": not_a_number})
    await _set_up(hass, **_TEMPERATURE)
    assert _state(hass) == STATE_UNAVAILABLE

    hass.states.async_set(_SOURCE, "heat", {"temperature": 20})
    await hass.async_block_till_done()
    assert _state(hass) == "20"


@pytest.mark.parametrize(
    "options",
    [
        {CONF_UNIT_OF_MEASUREMENT: "°C"},
        {CONF_STATE_CLASS: "measurement"},
        {CONF_DEVICE_CLASS: "temperature"},
    ],
)
async def test_any_of_unit_or_class_makes_it_an_amount(
    hass: HomeAssistant, options: dict[str, str]
) -> None:
    """Test each of the three on its own asks for a number."""
    hass.states.async_set(_SOURCE, "heat", {"temperature": "warm"})
    await _set_up(hass, **options)

    assert _state(hass) == STATE_UNAVAILABLE


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        ("heating", "heating"),
        (21.5, "21.5"),
        (True, "True"),
        (
            datetime(2026, 12, 1, 7, 0, tzinfo=dt_util.UTC),
            "2026-12-01T07:00:00+00:00",
        ),
    ],
)
async def test_without_unit_or_class_it_takes_the_value_as_it_is(
    hass: HomeAssistant, value: object, expected: str
) -> None:
    """Test text, numbers, true or false and moments make it into the state."""
    hass.states.async_set(_SOURCE, "heat", {"hvac_action": value})
    await _set_up(hass, attribute="hvac_action")

    assert _state(hass) == expected


@pytest.mark.parametrize(
    "not_one_value",
    [["heat", "cool"], {"low": 19, "high": 23}, "x" * 256],
)
async def test_without_unit_or_class_it_takes_one_value_only(
    hass: HomeAssistant, not_one_value: object
) -> None:
    """Test a list, a group of values, or text too long for a state is not taken.

    There is no one way to show a list as a state, and Home Assistant turns a
    state over 255 characters into unknown with an error in the log, every
    time it changes.
    """
    hass.states.async_set(_SOURCE, "heat", {"hvac_modes": not_one_value})
    await _set_up(hass, attribute="hvac_modes")

    assert _state(hass) == STATE_UNAVAILABLE


async def test_an_empty_attribute_is_unknown(hass: HomeAssistant) -> None:
    """Test an attribute that is there without a value is unknown, not gone."""
    hass.states.async_set(_SOURCE, "off", {"temperature": None})
    await _set_up(hass, **_TEMPERATURE)

    assert _state(hass) == STATE_UNKNOWN


async def test_a_missing_attribute_is_unavailable(hass: HomeAssistant) -> None:
    """Test an attribute that is not there makes no value up."""
    hass.states.async_set(_SOURCE, "heat", {"temperature": 21.5})
    await _set_up(hass, **_TEMPERATURE)

    hass.states.async_set(_SOURCE, "off", {})
    await hass.async_block_till_done()
    assert _state(hass) == STATE_UNAVAILABLE


async def test_an_unavailable_source_is_unavailable(hass: HomeAssistant) -> None:
    """Test attributes left on an unavailable source are not trusted."""
    hass.states.async_set(_SOURCE, "heat", {"temperature": 21.5})
    await _set_up(hass, **_TEMPERATURE)

    hass.states.async_set(_SOURCE, STATE_UNAVAILABLE, {"temperature": 21.5})
    await hass.async_block_till_done()
    assert _state(hass) == STATE_UNAVAILABLE


async def test_a_missing_source_is_unavailable(hass: HomeAssistant) -> None:
    """Test a source that is not there yet makes no value up."""
    await _set_up(hass, **_TEMPERATURE)

    assert _state(hass) == STATE_UNAVAILABLE


@pytest.mark.parametrize(
    "next_event",
    [
        datetime(2026, 12, 1, 7, 0, tzinfo=dt_util.UTC),
        "2026-12-01T07:00:00+00:00",
    ],
)
async def test_a_moment_becomes_a_timestamp(
    hass: HomeAssistant, next_event: object
) -> None:
    """Test a schedule's next event, as a moment or as text, is a timestamp."""
    hass.states.async_set("schedule.heating", STATE_ON, {"next_event": next_event})
    entry = MockConfigEntry(
        domain=DOMAIN,
        title="Heating next",
        options={
            CONF_NAME: "Heating next",
            CONF_ENTITY_ID: "schedule.heating",
            CONF_ATTRIBUTE: "next_event",
            CONF_DEVICE_CLASS: "timestamp",
        },
    )
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()

    assert hass.states.get("sensor.heating_next").state == "2026-12-01T07:00:00+00:00"


async def test_a_moment_without_a_time_zone_is_not_made_up(
    hass: HomeAssistant,
) -> None:
    """Test a moment without a time zone could be any of 24, and is unavailable."""
    hass.states.async_set(_SOURCE, "heat", {"since": "2026-12-01T07:00:00"})
    await _set_up(hass, attribute="since", **{CONF_DEVICE_CLASS: "timestamp"})

    assert _state(hass) == STATE_UNAVAILABLE


@pytest.mark.parametrize("value", [date(2026, 12, 24), "2026-12-24"])
async def test_a_date_becomes_a_date(hass: HomeAssistant, value: object) -> None:
    """Test a date, or a date written as text, makes a date sensor."""
    hass.states.async_set(_SOURCE, "heat", {"service_due": value})
    await _set_up(hass, attribute="service_due", **{CONF_DEVICE_CLASS: "date"})

    assert _state(hass) == "2026-12-24"


async def test_a_renamed_source_is_followed(
    hass: HomeAssistant,
    entity_registry: er.EntityRegistry,
) -> None:
    """Test the helper keeps reading the source under its new name."""
    entity_registry.async_get_or_create(
        "climate", "test", "thermostat", suggested_object_id="living_room"
    )
    hass.states.async_set(_SOURCE, "heat", {"temperature": 21.5})
    entry = await _set_up(hass, **_TEMPERATURE)

    entity_registry.async_update_entity(_SOURCE, new_entity_id="climate.lounge")
    await hass.async_block_till_done()
    hass.states.async_set("climate.lounge", "heat", {"temperature": 22})
    await hass.async_block_till_done()

    assert entry.options[CONF_ENTITY_ID] == "climate.lounge"
    assert _state(hass) == "22"


async def test_it_goes_when_the_source_goes(
    hass: HomeAssistant,
    entity_registry: er.EntityRegistry,
) -> None:
    """Test removing the source removes the helper, and its sensor."""
    entity_registry.async_get_or_create(
        "climate", "test", "thermostat", suggested_object_id="living_room"
    )
    hass.states.async_set(_SOURCE, "heat", {"temperature": 21.5})
    entry = await _set_up(hass, **_TEMPERATURE)
    assert entity_registry.async_get(_SENSOR)

    entity_registry.async_remove(_SOURCE)
    await hass.async_block_till_done()

    assert hass.config_entries.async_get_entry(entry.entry_id) is None
    assert entity_registry.async_get(_SENSOR) is None


async def test_it_sits_on_the_source_device(
    hass: HomeAssistant,
    device_registry: dr.DeviceRegistry,
    entity_registry: er.EntityRegistry,
) -> None:
    """Test the sensor is added to the device the source belongs to."""
    source_entry = MockConfigEntry(domain="test")
    source_entry.add_to_hass(hass)
    device = device_registry.async_get_or_create(
        config_entry_id=source_entry.entry_id, identifiers={("test", "thermostat")}
    )
    entity_registry.async_get_or_create(
        "climate",
        "test",
        "thermostat",
        suggested_object_id="living_room",
        device_id=device.id,
    )
    hass.states.async_set(_SOURCE, "heat", {"temperature": 21.5})
    entry = await _set_up(hass, **_TEMPERATURE)

    (sensor,) = entity_registry.entities.get_entries_for_config_entry_id(entry.entry_id)
    assert sensor.device_id == device.id


async def test_the_config_flow_creates_the_helper(hass: HomeAssistant) -> None:
    """Test the flow takes the source first, then its attribute."""
    hass.states.async_set(_SOURCE, "heat", {"temperature": 21.5})
    result = await hass.config_entries.flow.async_init(
        DOMAIN, context={"source": config_entries.SOURCE_USER}
    )
    assert result["type"] is FlowResultType.FORM
    assert result["step_id"] == "user"

    result = await hass.config_entries.flow.async_configure(
        result["flow_id"], {CONF_NAME: "Setpoint", CONF_ENTITY_ID: _SOURCE}
    )
    assert result["type"] is FlowResultType.FORM
    assert result["step_id"] == "attribute"

    result = await hass.config_entries.flow.async_configure(
        result["flow_id"], {CONF_ATTRIBUTE: "temperature", **_TEMPERATURE}
    )
    await hass.async_block_till_done()

    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert result["title"] == "Setpoint"
    assert result["options"] == {
        CONF_NAME: "Setpoint",
        CONF_ENTITY_ID: _SOURCE,
        CONF_ATTRIBUTE: "temperature",
        **_TEMPERATURE,
    }
    assert hass.states.get("sensor.setpoint").state == "21.5"


@pytest.mark.parametrize(
    ("options", "error"),
    [
        (
            {CONF_DEVICE_CLASS: "temperature", CONF_UNIT_OF_MEASUREMENT: "kWh"},
            "unit_does_not_fit",
        ),
        (
            {CONF_DEVICE_CLASS: "timestamp", CONF_UNIT_OF_MEASUREMENT: "s"},
            "unit_does_not_fit",
        ),
        (
            {CONF_DEVICE_CLASS: "energy", CONF_STATE_CLASS: "measurement"},
            "state_class_does_not_fit",
        ),
        (
            {CONF_DEVICE_CLASS: "timestamp", CONF_STATE_CLASS: "measurement"},
            "state_class_does_not_fit",
        ),
        ({CONF_DEVICE_CLASS: "enum"}, "enum_not_supported"),
    ],
)
async def test_the_config_flow_refuses_what_does_not_fit(
    hass: HomeAssistant, options: dict[str, str], error: str
) -> None:
    """Test a unit or state class that does not go with the device class."""
    result = await hass.config_entries.flow.async_init(
        DOMAIN, context={"source": config_entries.SOURCE_USER}
    )
    result = await hass.config_entries.flow.async_configure(
        result["flow_id"], {CONF_NAME: "Setpoint", CONF_ENTITY_ID: _SOURCE}
    )

    result = await hass.config_entries.flow.async_configure(
        result["flow_id"], {CONF_ATTRIBUTE: "temperature", **options}
    )

    assert result["type"] is FlowResultType.FORM
    assert result["errors"] == {"base": error}


async def test_the_options_flow_changes_it(hass: HomeAssistant) -> None:
    """Test the options change the attribute and classes, and drop a cleared one.

    The source stays: another entity has other attributes. A unit left empty
    is gone from the options, not kept from before.
    """
    hass.states.async_set(
        _SOURCE, "heat", {"temperature": 21.5, "hvac_action": STATE_OFF}
    )
    entry = await _set_up(hass, **_TEMPERATURE)

    result = await hass.config_entries.options.async_init(entry.entry_id)
    assert result["type"] is FlowResultType.FORM

    result = await hass.config_entries.options.async_configure(
        result["flow_id"], {CONF_ATTRIBUTE: "hvac_action"}
    )
    await hass.async_block_till_done()

    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert entry.options == {
        CONF_NAME: "Living room setpoint",
        CONF_ENTITY_ID: _SOURCE,
        CONF_ATTRIBUTE: "hvac_action",
    }
    state = hass.states.get(_SENSOR)
    assert state.state == STATE_OFF
    assert ATTR_UNIT_OF_MEASUREMENT not in state.attributes
