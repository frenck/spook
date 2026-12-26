"""Fixtures for the tests of Spook's energy tools.

The energy dashboard is Home Assistant's own, with the recorder it reads
from and the preferences written through its own manager. The integral
helper is made through its own config flow. Only the sensors are made up:
states with the attributes their integrations would give them, on devices
in areas, the way the user knows them.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import copy
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry

from homeassistant.components.energy.data import async_get_manager
from homeassistant.core import Context
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
)
from homeassistant.helpers.llm import LLMContext, ToolInput
from homeassistant.setup import async_setup_component

from custom_components.spook.llm_tools import base as llm_tools
from custom_components.spook.const import DOMAIN
import pytest
from tests.energy_settings_helpers import (
    async_save_energy,
    checked_device,
    checked_sources,
    energy_lists,
)

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable

    from pytest_homeassistant.common import MockUser

    from homeassistant.components.energy.data import EnergyManager
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import ToolResult

type CallTool = Callable[..., Awaitable[ToolResult]]

ENERGY_TOOLS = {
    "spook__add_to_energy",
    "spook__create_energy_sensor",
    "spook__energy_gaps",
    "spook__energy_report",
    "spook__energy_setup",
    "spook__energy_validate",
    "spook__remove_energy_device",
}

POWER = {"device_class": "power", "state_class": "measurement"}
ENERGY = {"device_class": "energy", "state_class": "total_increasing"}

# What is on the energy dashboard before each test: a grid connection, and
# the fridge as an individual device. Every change must leave them be.
PREFERENCES: dict[str, Any] = {
    "energy_sources": checked_sources(
        [
            {
                "type": "grid",
                "stat_energy_from": "sensor.grid_import",
                "stat_rate": "sensor.grid_power",
                "cost_adjustment_day": 0,
            }
        ]
    ),
    "device_consumption": [
        checked_device({"stat_consumption": "sensor.fridge_energy", "name": "Fridge"})
    ],
    "device_consumption_water": [],
}

# The sensors of the house: entity ID, the device they are on and its area,
# their state, unit and attributes.
SENSORS: tuple[tuple[str, str | None, str | None, str, str, dict[str, Any]], ...] = (
    ("washing_machine_power", "Washing machine", "Laundry", "120", "W", POWER),
    ("dishwasher_power", "Dishwasher", "Kitchen", "0.5", "kW", POWER),
    ("smart_plug_power", "Smart plug", "Office", "12", "W", POWER),
    ("smart_plug_energy", "Smart plug", "Office", "3.2", "kWh", ENERGY),
    ("heater_power", "Heater", "Attic", "4000", "BTU/h", POWER),
    ("grid_power", None, None, "800", "W", POWER),
    ("grid_import", None, None, "1234", "kWh", ENERGY),
    ("fridge_energy", "Fridge", "Kitchen", "56", "kWh", ENERGY),
    ("solar_production", None, None, "789", "kWh", ENERGY),
    ("gas_meter", None, None, "321", "m³", {**ENERGY, "device_class": "gas"}),
    ("water_meter", None, None, "45", "m³", {**ENERGY, "device_class": "water"}),
    ("living_room_temperature", None, "Living room", "21", "°C", {}),
)


def llm_context(user: MockUser | None) -> LLMContext:
    """Return the context a conversation agent hands a tool."""
    return LLMContext(
        platform="test",
        context=None if user is None else Context(user_id=user.id),
        language="en",
        assistant="conversation",
        device_id=None,
    )


def offered(hass: HomeAssistant) -> set[str]:
    """Return the names of the tools on offer right now."""
    return {tool.name for tool in llm_tools.async_get_spook_tools(hass)}


def set_sensor(
    hass: HomeAssistant,
    object_id: str,
    state: str,
    unit: str | None,
    attributes: dict[str, Any] | None = None,
) -> None:
    """Set the state of a sensor, the way its integration would."""
    hass.states.async_set(
        f"sensor.{object_id}",
        state,
        {
            "friendly_name": object_id.replace("_", " ").capitalize(),
            **({"unit_of_measurement": unit} if unit else {}),
            **(attributes or {}),
        },
    )


def add_powercalc_energy(
    hass: HomeAssistant,
    object_id: str,
    device_name: str | None,
    sensor_type: str | None = "virtual_power",
    *,
    power: str | None = None,
) -> str:
    """Put an energy sensor of PowerCalc on a device, the way PowerCalc does.

    PowerCalc puts its sensors on the device they are about, each from a
    config entry of the sensor type asked for. None is one set up in YAML,
    with no config entry. With power, the object ID of its power sensor,
    that one comes along from the same entry. Without a device name, on no
    device, like a group. Returns its entity ID.
    """
    config_entry = _powercalc_entry(hass, sensor_type)
    if power is not None:
        _powercalc_sensor(hass, power, device_name, config_entry, "12", "W", POWER)
    return _powercalc_sensor(
        hass, object_id, device_name, config_entry, "1.5", "kWh", ENERGY
    )


def add_powercalc_power(
    hass: HomeAssistant,
    object_id: str,
    device_name: str | None,
    sensor_type: str | None = "virtual_power",
) -> str:
    """Put a power sensor of PowerCalc on a device, without its energy sensor.

    The way PowerCalc does with its energy sensor turned off in its options.
    Returns its entity ID.
    """
    config_entry = _powercalc_entry(hass, sensor_type)
    return _powercalc_sensor(
        hass, object_id, device_name, config_entry, "12", "W", POWER
    )


def _powercalc_entry(
    hass: HomeAssistant, sensor_type: str | None
) -> MockConfigEntry | None:
    """Return a config entry of PowerCalc of this sensor type, None for YAML."""
    if sensor_type is None:
        return None
    config_entry = MockConfigEntry(
        domain="powercalc", data={"sensor_type": sensor_type}
    )
    config_entry.add_to_hass(hass)
    return config_entry


def _powercalc_sensor(  # noqa: PLR0913, PLR0917  # pylint: disable=too-many-arguments,too-many-positional-arguments
    hass: HomeAssistant,
    object_id: str,
    device_name: str | None,
    config_entry: MockConfigEntry | None,
    state: str,
    unit: str,
    attributes: dict[str, Any],
) -> str:
    """Put one sensor of PowerCalc on a device, and return its entity ID."""
    device_id = None
    if device_name is not None:
        device_id = next(
            device.id
            for device in dr.async_get(hass).devices
            if device.name == device_name
        )
    entry = er.async_get(hass).async_get_or_create(
        "sensor",
        "powercalc",
        object_id,
        suggested_object_id=object_id,
        config_entry=config_entry,
        device_id=device_id,
    )
    set_sensor(hass, object_id, state, unit, attributes)
    return entry.entity_id


@pytest.fixture(autouse=True)
def auto_enable_custom_integrations(
    recorder_db_url: str,
    enable_custom_integrations: None,
) -> None:
    """Prepare the recorder's database before Home Assistant starts.

    The recorder fixtures insist on going first, and the shared fixture that
    enables custom integrations starts Home Assistant.
    """
    _ = recorder_db_url, enable_custom_integrations


@pytest.fixture(autouse=True)
async def spook_tools(hass: HomeAssistant) -> None:
    """Find Spook's tools, the way setting Spook up does."""
    assert await async_setup_component(hass, "homeassistant", {})
    hass.config.components.add(DOMAIN)
    await llm_tools.async_setup_spook_tools(hass)


@pytest.fixture
def sensors(hass: HomeAssistant) -> None:
    """Put the sensors of the house in place, on their devices in their areas."""
    entry = MockConfigEntry(domain="test")
    entry.add_to_hass(hass)

    for object_id, device_name, area_name, state, unit, attributes in SENSORS:
        area_id = (
            ar.async_get(hass).async_get_or_create(area_name).id if area_name else None
        )
        device_id = None
        if device_name is not None:
            device = dr.async_get(hass).async_get_or_create(
                config_entry_id=entry.entry_id,
                identifiers={("test", device_name)},
                name=device_name,
            )
            dr.async_get(hass).async_update_device(device.id, area_id=area_id)
            device_id = device.id

        er.async_get(hass).async_get_or_create(
            "sensor",
            "test",
            object_id,
            suggested_object_id=object_id,
            config_entry=entry,
            device_id=device_id,
        )
        set_sensor(hass, object_id, state, unit, attributes)


@pytest.fixture
async def energy(
    recorder_mock: Any, hass: HomeAssistant, sensors: None
) -> EnergyManager:
    """Set the energy dashboard up, with a grid connection and the fridge on it."""
    _ = recorder_mock, sensors
    assert await async_setup_component(hass, "energy", {})
    await hass.async_block_till_done()

    manager = await async_get_manager(hass)
    await async_save_energy(manager, copy.deepcopy(PREFERENCES))  # type: ignore[arg-type]
    return manager


def before(manager: EnergyManager) -> dict[str, Any]:
    """Return what was on the energy dashboard before the tool ran."""
    return energy_lists(manager)


def integral_entries(hass: HomeAssistant) -> list[MockConfigEntry]:
    """Return the integral helpers there are."""
    return hass.config_entries.async_entries("integration")


@pytest.fixture
def call(hass: HomeAssistant) -> CallTool:
    """Return what calls one of Spook's tools the way Home Assistant would."""

    # Positional only: a tool takes a `name` of its own.
    async def _call(
        tool_name: str, user: MockUser | None, /, **tool_args: Any
    ) -> ToolResult:
        tools = llm_tools.async_get_spook_tools(hass)
        tool = next(tool for tool in tools if tool.name == tool_name)
        return await tool.async_call(
            hass,
            ToolInput(tool_name=tool_name, tool_args=tool_args),
            llm_context(user),
        )

    return _call
