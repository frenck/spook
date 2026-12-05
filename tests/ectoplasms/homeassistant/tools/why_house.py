"""A house for the tests of spook__why and spook__why_not.

Real lights, real automations and scripts, with real triggers and real
traces, and a real recorder. Only the motion sensors are made up: states
set the way their integration would set them, with a context of their own.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import setup_test_component_platform
from pytest_homeassistant.components.recorder.common import (
    async_wait_recording_done,
)

from homeassistant.components.light import ColorMode, LightEntity
from homeassistant.setup import async_setup_component

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


class Light(LightEntity):
    """A light that does what it is told, and can be out of reach."""

    _attr_color_mode = ColorMode.ONOFF
    _attr_supported_color_modes = frozenset({ColorMode.ONOFF})
    _attr_should_poll = False

    def __init__(self, name: str, *, registered: bool = True) -> None:
        """Start off, in the entity registry unless asked not to be."""
        self._attr_name = name
        if registered:
            self._attr_unique_id = name.lower().replace(" ", "_")
        self._attr_is_on = False

    async def async_turn_on(self, **kwargs: Any) -> None:  # noqa: ARG002
        """Turn on."""
        self._attr_is_on = True
        self.async_write_ha_state()

    async def async_turn_off(self, **kwargs: Any) -> None:  # noqa: ARG002
        """Turn off."""
        self._attr_is_on = False
        self.async_write_ha_state()

    def make_unavailable(self) -> None:
        """Drop off the network."""
        self._attr_available = False
        self.async_write_ha_state()

    def make_available(self) -> None:
        """Come back on the network."""
        self._attr_available = True
        self.async_write_ha_state()


async def async_lights(hass: HomeAssistant, *names: str) -> dict[str, Light]:
    """Set up lights, by name, through the light integration."""
    lights = {name: Light(name) for name in names}
    setup_test_component_platform(hass, "light", lights.values())
    assert await async_setup_component(hass, "light", {"light": {"platform": "test"}})
    await hass.async_block_till_done()
    return lights


async def async_automations(hass: HomeAssistant, *automations: dict[str, Any]) -> None:
    """Set up automations, the way they come from YAML."""
    assert await async_setup_component(
        hass, "automation", {"automation": list(automations)}
    )
    await hass.async_block_till_done()


async def async_recorded(hass: HomeAssistant) -> None:
    """Wait until everything is in the recorder."""
    await hass.async_block_till_done()
    await async_wait_recording_done(hass)
