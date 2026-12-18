"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.components.light import (
    DOMAIN,
    LightEntityCapabilityAttribute,
    LightServiceArgument,
)
from homeassistant.const import ATTR_ENTITY_ID, SERVICE_TURN_ON
from homeassistant.helpers import config_validation as cv

from .. import async_lights_that_are_on
from ..adjusting import AbstractAdjustLightService

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall


class SpookService(AbstractAdjustLightService):
    """Light service that sets an effect on what is already lit.

    Only on lights that have the effect asked for. Effect names are per
    manufacturer and rarely agree, so a room is usually a mix of lights that
    know "Colorloop" and lights that have never heard of it.
    """

    service = "set_effect"
    schema = cv.make_entity_service_schema(
        {vol.Required(LightServiceArgument.EFFECT): cv.string}
    )

    async def async_adjust(self, entity_id: str, call: ServiceCall) -> None:
        """Adjust the lights behind one target."""
        effect = call.data[LightServiceArgument.EFFECT]

        lights = [
            light
            for light in async_lights_that_are_on(self.hass, entity_id)
            if effect
            in (light.attributes.get(LightEntityCapabilityAttribute.EFFECT_LIST) or ())
        ]
        if not lights:
            return

        await self.hass.services.async_call(
            DOMAIN,
            SERVICE_TURN_ON,
            {
                ATTR_ENTITY_ID: [light.entity_id for light in lights],
                LightServiceArgument.EFFECT: effect,
            },
            blocking=True,
            context=call.context,
        )
