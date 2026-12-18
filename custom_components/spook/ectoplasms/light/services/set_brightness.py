"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.components.light import (
    DOMAIN,
    LightEntityStateAttribute,
    LightServiceArgument,
)
from homeassistant.const import ATTR_ENTITY_ID, SERVICE_TURN_ON
from homeassistant.helpers import config_validation as cv

from .. import async_lights_that_are_on
from ..adjusting import AbstractAdjustLightService

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall

CONF_BRIGHTNESS_PCT = "brightness_pct"


class SpookService(AbstractAdjustLightService):
    """Light service that sets brightness on what is already lit.

    `light.turn_on` with a brightness does two things at once: it sets the
    level and it switches the light on. Most of the time somebody adjusting a
    room means the first without the second, and there is no way to ask for
    that.
    """

    service = "set_brightness"
    schema = cv.make_entity_service_schema(
        {
            vol.Required(CONF_BRIGHTNESS_PCT): vol.All(
                vol.Coerce(int), vol.Range(min=1, max=100)
            ),
            vol.Optional(LightServiceArgument.TRANSITION): cv.positive_float,
        }
    )

    async def async_adjust(self, entity_id: str, call: ServiceCall) -> None:
        """Adjust the lights behind one target."""
        # A light with no dimmer has no level to set, and it is still a light:
        # it lands in a group and in an area target like any other.
        lights = [
            light
            for light in async_lights_that_are_on(self.hass, entity_id)
            if light.attributes.get(LightEntityStateAttribute.BRIGHTNESS) is not None
        ]
        if not lights:
            return

        # One call for all of them, rather than one call each: they are all
        # going to the same level, and this way Home Assistant fans it out
        # with the concurrency and per-platform limits it already has.
        data = {
            ATTR_ENTITY_ID: [light.entity_id for light in lights],
            LightServiceArgument.BRIGHTNESS_PCT: call.data[CONF_BRIGHTNESS_PCT],
        }

        if (transition := call.data.get(LightServiceArgument.TRANSITION)) is not None:
            data[LightServiceArgument.TRANSITION] = transition

        await self.hass.services.async_call(
            DOMAIN, SERVICE_TURN_ON, data, blocking=True, context=call.context
        )
