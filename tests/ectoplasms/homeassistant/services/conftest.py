"""Lights to hold on or off for a while, and the actions that do it."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.components.light import (
    ColorMode,
    LightEntity,
    LightEntityFeature,
    LightServiceArgument,
)
from homeassistant.config_entries import ConfigEntry, ConfigFlow
from homeassistant.const import Platform
from homeassistant.core import CoreState
from homeassistant.setup import async_setup_component
from pytest_homeassistant.common import (
    MockConfigEntry,
    MockModule,
    MockPlatform,
    async_fire_time_changed,
    mock_config_flow,
    mock_integration,
    mock_platform,
)

from custom_components.spook.ectoplasms.homeassistant.services import (
    turn_off_for,
    turn_on_for,
)
from custom_components.spook.controls.timed_states import (
    TimedStates,
    async_setup_timed_states,
)

if TYPE_CHECKING:
    from datetime import timedelta

    from freezegun.api import FrozenDateTimeFactory

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.entity_platform import (
        AddConfigEntryEntitiesCallback,
    )

PORCH = "light.porch"
HALLWAY = "light.hallway"
BULB = "light.bulb"


class SwitchedLight(LightEntity):
    """A light with a relay behind it, that counts what it was told."""

    _attr_supported_color_modes = {ColorMode.ONOFF}
    _attr_color_mode = ColorMode.ONOFF
    _attr_should_poll = False

    def __init__(self, name: str, *, on: bool) -> None:
        """Initialize the light."""
        self._attr_name = name
        self._attr_unique_id = name
        self._attr_is_on = on
        self.calls: list[str] = []

    async def async_turn_on(self, **_kwargs: Any) -> None:
        """Turn the light on."""
        self.calls.append("on")
        self._attr_is_on = True
        self.async_write_ha_state()

    async def async_turn_off(self, **_kwargs: Any) -> None:
        """Turn the light off."""
        self.calls.append("off")
        self._attr_is_on = False
        self.async_write_ha_state()

    def flip(self, *, on: bool) -> None:
        """Change by itself, the way a wall switch or a report does."""
        self._attr_is_on = on
        self.async_write_ha_state()

    def reach(self, *, available: bool) -> None:
        """Drop off the network, or come back on it."""
        self._attr_available = available
        self.async_write_ha_state()


class WhiteLight(SwitchedLight):
    """A dimmable white light, that keeps everything it was asked for.

    With a color temperature from 2000 to 6500 K, or brightness only, and
    with or without transitions, the way bulbs come.
    """

    _attr_min_color_temp_kelvin = 2000
    _attr_max_color_temp_kelvin = 6500

    def __init__(
        self,
        name: str,
        *,
        brightness: int | None = None,
        kelvin: int | None = 2700,
        transition: bool = True,
    ) -> None:
        """Initialize the light, on at a brightness, or off without one."""
        super().__init__(name, on=brightness is not None)
        self._attr_brightness = brightness or 255
        self._attr_color_temp_kelvin = kelvin
        mode = ColorMode.BRIGHTNESS if kelvin is None else ColorMode.COLOR_TEMP
        self._attr_supported_color_modes = {mode}
        self._attr_color_mode = mode
        self._attr_supported_features = (
            LightEntityFeature.TRANSITION if transition else LightEntityFeature(0)
        )
        self.asked: list[dict[str, Any]] = []

    async def async_turn_on(self, **kwargs: Any) -> None:
        """Turn the light on, at what was asked for."""
        self.asked.append(kwargs)
        self._attr_brightness = kwargs.get(
            LightServiceArgument.BRIGHTNESS, self._attr_brightness
        )
        self._attr_color_temp_kelvin = kwargs.get(
            LightServiceArgument.COLOR_TEMP_KELVIN, self._attr_color_temp_kelvin
        )
        await super().async_turn_on()

    async def async_turn_off(self, **kwargs: Any) -> None:
        """Turn the light off, keeping what it was asked for too."""
        self.asked.append({"off": True, **kwargs})
        await super().async_turn_off()

    def report(
        self, *, brightness: int | None = None, kelvin: int | None = None
    ) -> None:
        """Say it is somewhere else, the way a light reporting by itself does."""
        if brightness is not None:
            self._attr_brightness = brightness
        if kelvin is not None:
            self._attr_color_temp_kelvin = kelvin
        self.async_write_ha_state()


async def async_set_up_lights(
    hass: HomeAssistant, more: dict[str, LightEntity] | None = None
) -> dict[str, SwitchedLight]:
    """Set up a porch light that is off, a hallway light that is on, a bulb.

    The bulb is off, and is the one the tests take out of reach. More lights
    can come along, for a test that needs another kind.
    """
    lights = {
        PORCH: SwitchedLight("porch", on=False),
        HALLWAY: SwitchedLight("hallway", on=True),
        BULB: SwitchedLight("bulb", on=False),
    }

    async def _setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> None:
        await hass.config_entries.async_forward_entry_setups(entry, [Platform.LIGHT])

    async def _setup_platform(
        _hass: HomeAssistant,
        _entry: ConfigEntry,
        add: AddConfigEntryEntitiesCallback,
    ) -> None:
        add([*lights.values(), *(more or {}).values()])

    mock_integration(hass, MockModule("fake", async_setup_entry=_setup_entry))
    mock_platform(hass, "fake.config_flow")
    mock_platform(hass, "fake.light", MockPlatform(async_setup_entry=_setup_platform))

    class _Flow(ConfigFlow, domain="fake"):
        """A config flow that does nothing."""

    with mock_config_flow("fake", _Flow):
        entry = MockConfigEntry(domain="fake")
        entry.add_to_hass(hass)
        assert await hass.config_entries.async_setup(entry.entry_id)
        await hass.async_block_till_done()

    return lights


async def async_set_up_holding(hass: HomeAssistant) -> dict[str, SwitchedLight]:
    """Set up the lights, the register and both actions."""
    assert await async_setup_component(hass, "homeassistant", {})
    lights = await async_set_up_lights(hass)

    await async_restart_the_register(hass)
    turn_on_for.SpookService(hass).async_register()
    turn_off_for.SpookService(hass).async_register()
    await hass.async_block_till_done()

    return lights


async def async_restart_the_register(hass: HomeAssistant) -> TimedStates:
    """Start a register from what is on disk, the way a restart does.

    A register already running is stopped first, without putting anything
    back, which is what Home Assistant going down does to it.
    """
    if (running := hass.data.get("spook_timed_states")) is not None:
        running.async_stop()

    hass.set_state(CoreState.running)
    await async_setup_timed_states(hass)
    await hass.async_block_till_done()
    return hass.data["spook_timed_states"]


def register(hass: HomeAssistant) -> TimedStates:
    """Return the register the actions use."""
    return hass.data["spook_timed_states"]


async def async_pass(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, amount: timedelta
) -> None:
    """Let a stretch of time go by."""
    freezer.tick(amount)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()
