"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components.light import DOMAIN
from homeassistant.helpers import config_validation as cv

from ....services import AbstractSpookService
from ..fading import async_get_light_fades, async_lights_aimed_at

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall


class SpookService(AbstractSpookService):
    """Light service that stops the fades `light.fade` started, where they are."""

    domain = DOMAIN
    service = "stop_fade"
    schema = cv.make_entity_service_schema({})

    async def async_handle_service(self, call: ServiceCall) -> None:
        """Stop the fade on every light the call is aimed at."""
        _named, lights = await async_lights_aimed_at(self.hass, call)

        fades = async_get_light_fades(self.hass)
        for entity_id in sorted(lights):
            # Asked for last, so a fade still waiting to replace one gives way.
            fades.async_ask(entity_id)
            fades.async_stop(entity_id)
