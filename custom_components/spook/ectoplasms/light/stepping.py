"""Spook - Your homie."""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, Any

import voluptuous as vol

from homeassistant.components.light import (
    DOMAIN,
    LightEntityCapabilityAttribute,
    LightEntityStateAttribute,
    LightServiceArgument,
)
from homeassistant.const import ATTR_ENTITY_ID, SERVICE_TURN_ON
from homeassistant.helpers import config_validation as cv

from ...controls.setpoints import moved_setpoint
from . import async_lights_that_are_on
from .adjusting import AbstractAdjustLightService

if TYPE_CHECKING:
    from collections.abc import Coroutine

    from homeassistant.core import ServiceCall, State

CONF_STEP_PCT = "step_pct"
CONF_STEP_KELVIN = "step_kelvin"

# Full brightness in the numbers the light platform actually uses.
_FULL = 255

# One, not zero, because zero is off and these actions do not switch lights.
_DIMMEST = 1


class AbstractStepBrightnessService(AbstractAdjustLightService):
    """Shared half of stepping brightness up and down.

    The whole point is doing it per light. Stepping a group entity has Home
    Assistant average its members, apply the step to that average, and then
    set every member to the result, so a room with one lamp at 10% and one at
    100% ends up with both at 65% after asking for a little more light.
    """

    schema = cv.make_entity_service_schema(
        {
            vol.Required(CONF_STEP_PCT): vol.All(
                vol.Coerce(int), vol.Range(min=1, max=100)
            ),
            vol.Optional(LightServiceArgument.TRANSITION): cv.positive_float,
        }
    )

    #: Which way this one goes.
    direction: int

    async def async_adjust(self, entity_id: str, call: ServiceCall) -> None:
        """Step the lights behind one target."""
        step = round(_FULL * call.data[CONF_STEP_PCT] / 100) * self.direction
        transition = call.data.get(LightServiceArgument.TRANSITION)

        def _call(light: State) -> Coroutine[Any, Any, Any]:
            """Return the call that steps one light from where it is."""
            brightness = light.attributes[LightEntityStateAttribute.BRIGHTNESS] + step
            data: dict[str, Any] = {
                ATTR_ENTITY_ID: light.entity_id,
                LightServiceArgument.BRIGHTNESS: min(max(brightness, _DIMMEST), _FULL),
            }

            if transition is not None:
                data[LightServiceArgument.TRANSITION] = transition

            return self.hass.services.async_call(
                DOMAIN, SERVICE_TURN_ON, data, blocking=True, context=call.context
            )

        # Every light lands on a different level, so this cannot be one call.
        # Waiting for each in turn can, though: a room full of lights would
        # take as long as all of them added together, and slow ones are
        # exactly what somebody is dimming.
        # A light with no dimmer has no level to step, and it is still a
        # light: it lands in a group and in an area target like any other.
        await asyncio.gather(
            *(
                _call(light)
                for light in async_lights_that_are_on(self.hass, entity_id)
                if light.attributes.get(LightEntityStateAttribute.BRIGHTNESS)
                is not None
            )
        )


class AbstractStepColorTemperatureService(AbstractAdjustLightService):
    """Shared half of stepping colour temperature up and down.

    Per light, for the same reason as brightness: stepping a group entity
    steps the average of its members. And per light because every light has
    its own range, so the step stops where each one stops.
    """

    schema = cv.make_entity_service_schema(
        {
            vol.Required(CONF_STEP_KELVIN): vol.All(vol.Coerce(int), vol.Range(min=1)),
            vol.Optional(LightServiceArgument.TRANSITION): cv.positive_float,
        }
    )

    #: Which way this one goes. Up is cooler: more kelvin is bluer light.
    direction: int

    async def async_adjust(self, entity_id: str, call: ServiceCall) -> None:
        """Step the lights behind one target."""
        step = call.data[CONF_STEP_KELVIN] * self.direction
        transition = call.data.get(LightServiceArgument.TRANSITION)

        def _call(light: State, kelvin: int) -> Coroutine[Any, Any, Any]:
            """Return the call that sets one light to its next temperature."""
            data: dict[str, Any] = {
                ATTR_ENTITY_ID: light.entity_id,
                LightServiceArgument.COLOR_TEMP_KELVIN: kelvin,
            }

            if transition is not None:
                data[LightServiceArgument.TRANSITION] = transition

            return self.hass.services.async_call(
                DOMAIN, SERVICE_TURN_ON, data, blocking=True, context=call.context
            )

        calls: list[Coroutine[Any, Any, Any]] = []
        for light in async_lights_that_are_on(self.hass, entity_id):
            # Only a light showing white has a temperature to step from. One
            # showing a colour reports none, even when it can do white, and
            # stepping it would swap the colour for white: a different change
            # than the one asked for.
            if (
                kelvin := light.attributes.get(
                    LightEntityStateAttribute.COLOR_TEMP_KELVIN
                )
            ) is None:
                continue

            # Nothing to send for a light already at the end of its range, or
            # past it, which some report: pulled back inside, "cooler" would
            # make it warmer.
            moved = moved_setpoint(
                kelvin,
                step,
                light.attributes.get(
                    LightEntityCapabilityAttribute.MIN_COLOR_TEMP_KELVIN
                ),
                light.attributes.get(
                    LightEntityCapabilityAttribute.MAX_COLOR_TEMP_KELVIN
                ),
                decimals=0,
            )
            if moved is not None:
                calls.append(_call(light, int(moved)))

        await asyncio.gather(*calls)
