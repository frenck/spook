"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components.media_player import DOMAIN
from homeassistant.helpers import config_validation as cv

from ....services import AbstractSpookService
from ..fading import async_get_volume_fades, async_players_aimed_at

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall


class SpookService(AbstractSpookService):
    """Media player service that stops the fades `fade_volume` started."""

    domain = DOMAIN
    service = "stop_fade_volume"
    schema = cv.make_entity_service_schema({})

    async def async_handle_service(self, call: ServiceCall) -> None:
        """Stop the fade on every player the call is aimed at."""
        _named, players = await async_players_aimed_at(self.hass, call)

        fades = async_get_volume_fades(self.hass)
        for entity_id in sorted(players):
            # Asked for last, so a fade still waiting to replace one gives way.
            fades.async_ask(entity_id)
            fades.async_stop(entity_id)
