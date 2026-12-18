"""Spook - Your homie."""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, Any

import voluptuous as vol

from homeassistant.components.light import (
    DOMAIN,
    LightEntityCapabilityAttribute,
    LightServiceArgument,
    color_temp_supported,
)
from homeassistant.const import ATTR_ENTITY_ID, SERVICE_TURN_ON
from homeassistant.helpers import config_validation as cv

from .. import async_lights_that_are_on
from ..adjusting import AbstractAdjustLightService

if TYPE_CHECKING:
    from collections.abc import Coroutine

    from homeassistant.core import ServiceCall, State

CONF_KELVIN = "kelvin"


class SpookService(AbstractAdjustLightService):
    """Light service that sets colour temperature on what is already lit.

    Kept inside each light's own range, because warm white on one lamp is a
    number another one cannot reach, and a group is rarely all the same model.
    """

    service = "set_color_temperature"
    schema = cv.make_entity_service_schema(
        {
            vol.Required(CONF_KELVIN): vol.All(vol.Coerce(int), vol.Range(min=1)),
            vol.Optional(LightServiceArgument.TRANSITION): cv.positive_float,
        }
    )

    async def async_adjust(self, entity_id: str, call: ServiceCall) -> None:
        """Adjust the lights behind one target."""
        kelvin = call.data[CONF_KELVIN]
        transition = call.data.get(LightServiceArgument.TRANSITION)

        def _call(light: State) -> Coroutine[Any, Any, Any]:
            """Return the call that sets one light, within what it can do."""
            coolest = light.attributes.get(
                LightEntityCapabilityAttribute.MAX_COLOR_TEMP_KELVIN, kelvin
            )
            warmest = light.attributes.get(
                LightEntityCapabilityAttribute.MIN_COLOR_TEMP_KELVIN, kelvin
            )

            data: dict[str, Any] = {
                ATTR_ENTITY_ID: light.entity_id,
                LightServiceArgument.COLOR_TEMP_KELVIN: min(
                    max(kelvin, warmest), coolest
                ),
            }

            if transition is not None:
                data[LightServiceArgument.TRANSITION] = transition

            return self.hass.services.async_call(
                DOMAIN, SERVICE_TURN_ON, data, blocking=True, context=call.context
            )

        # One call each, since each light is held to its own range, and all at
        # once, since waiting for them in turn adds up over a room.
        await asyncio.gather(
            *(
                _call(light)
                for light in async_lights_that_are_on(self.hass, entity_id)
                if color_temp_supported(
                    light.attributes.get(
                        LightEntityCapabilityAttribute.SUPPORTED_COLOR_MODES
                    )
                )
            )
        )
