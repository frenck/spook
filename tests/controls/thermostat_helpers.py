"""Thermostats to hold in a mode for a while, set up the way an integration does."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components.climate import (
    ClimateEntity,
    ClimateEntityFeature,
    HVACMode,
)
from homeassistant.config_entries import ConfigEntry, ConfigFlow
from homeassistant.const import Platform, UnitOfTemperature
from pytest_homeassistant.common import (
    MockConfigEntry,
    MockModule,
    MockPlatform,
    mock_config_flow,
    mock_integration,
    mock_platform,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.entity_platform import (
        AddConfigEntryEntitiesCallback,
    )

LIVING_ROOM = "climate.living_room"
BEDROOM = "climate.bedroom"

SWITCHES = ClimateEntityFeature.TURN_ON | ClimateEntityFeature.TURN_OFF
EVERY_MODE = (HVACMode.OFF, HVACMode.HEAT, HVACMode.COOL, HVACMode.AUTO)


class Thermostat(ClimateEntity):
    """A thermostat that counts what it was told.

    Turned on, it picks `auto` for itself, so a test can tell that apart from
    being put back in a mode.
    """

    _attr_should_poll = False
    _attr_temperature_unit = UnitOfTemperature.CELSIUS

    def __init__(
        self,
        name: str,
        mode: HVACMode | None,
        *,
        modes: tuple[HVACMode, ...] = EVERY_MODE,
        features: ClimateEntityFeature = SWITCHES,
    ) -> None:
        """Initialize the thermostat."""
        self._attr_name = name
        self._attr_unique_id = name
        self._attr_hvac_mode = mode
        self._attr_hvac_modes = list(modes)
        self._attr_supported_features = features
        self.calls: list[str] = []

    async def async_set_hvac_mode(self, hvac_mode: HVACMode) -> None:
        """Go to a mode."""
        self.calls.append(hvac_mode)
        self._attr_hvac_mode = hvac_mode
        self.async_write_ha_state()

    async def async_turn_on(self) -> None:
        """Turn on, in the mode it picks."""
        self.calls.append("turn_on")
        self._attr_hvac_mode = HVACMode.AUTO
        self.async_write_ha_state()

    async def async_turn_off(self) -> None:
        """Turn off."""
        self.calls.append("turn_off")
        self._attr_hvac_mode = HVACMode.OFF
        self.async_write_ha_state()

    def flip(self, mode: HVACMode | None) -> None:
        """Change by itself, the way a hand on the thermostat or a report does."""
        self._attr_hvac_mode = mode
        self.async_write_ha_state()

    def reach(self, *, available: bool) -> None:
        """Drop off the network, or come back on it."""
        self._attr_available = available
        self.async_write_ha_state()


async def async_set_up_thermostats(
    hass: HomeAssistant, *thermostats: Thermostat, parallel_updates: int = 0
) -> dict[str, Thermostat]:
    """Set up thermostats, or one heating living room and one bedroom that is off.

    With `parallel_updates`, the platform lets that many of them be updated
    at once, the way an integration that talks to one device at a time does.
    """
    if not thermostats:
        thermostats = (
            Thermostat("living room", HVACMode.HEAT),
            Thermostat("bedroom", HVACMode.OFF),
        )

    async def _setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> None:
        await hass.config_entries.async_forward_entry_setups(entry, [Platform.CLIMATE])

    async def _setup_platform(
        _hass: HomeAssistant,
        _entry: ConfigEntry,
        add: AddConfigEntryEntitiesCallback,
    ) -> None:
        add(list(thermostats))

    mock_integration(
        hass, MockModule("fake_thermostats", async_setup_entry=_setup_entry)
    )
    mock_platform(hass, "fake_thermostats.config_flow")
    platform = MockPlatform(async_setup_entry=_setup_platform)
    if parallel_updates:
        platform.PARALLEL_UPDATES = parallel_updates  # type: ignore[attr-defined]
    mock_platform(hass, "fake_thermostats.climate", platform)

    class _Flow(ConfigFlow, domain="fake_thermostats"):
        """A config flow that does nothing."""

    with mock_config_flow("fake_thermostats", _Flow):
        entry = MockConfigEntry(domain="fake_thermostats")
        entry.add_to_hass(hass)
        assert await hass.config_entries.async_setup(entry.entry_id)
        await hass.async_block_till_done()

    return {thermostat.entity_id: thermostat for thermostat in thermostats}
