"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.components.media_player import (
    DOMAIN,
    MediaPlayerEntityFeature,
    MediaPlayerServiceArgument,
)
from homeassistant.const import ATTR_SUPPORTED_FEATURES
from homeassistant.core import callback
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import config_validation as cv

from ....const import DOMAIN as SPOOK_DOMAIN
from ....controls.fading import AWAY
from ....controls.timed_states import a_stretch_of_time
from ....services import AbstractSpookService
from ..fading import async_get_volume_fades, async_players_aimed_at, volume_of

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall, State

CONF_DURATION = "duration"
CONF_INTERVAL = "interval"

# The longest wait between two steps, as far as the selector goes. Much more
# and the time of a step is past what a date can hold.
MAX_INTERVAL = 3600


class SpookService(AbstractSpookService):
    """Media player service that fades the volume over minutes or hours, in steps.

    `media_player.volume_set` goes there at once. A wake-up alarm that starts
    quiet, or music that dies down at bedtime, is a script with a loop in it,
    one per player. This sends the steps itself, through
    `media_player.volume_set`, with the caller's context.

    A plain action that finds its own players, rather than an entity action:
    each step is a `media_player.volume_set`, and called from inside a media
    player entity action it waits for the platform's parallel updates lock,
    which that entity action is holding, and never gets it.
    """

    domain = DOMAIN
    service = "fade_volume"
    schema = cv.make_entity_service_schema(
        {
            vol.Required(MediaPlayerServiceArgument.VOLUME_LEVEL): vol.All(
                vol.Coerce(float), vol.Range(min=0, max=1)
            ),
            vol.Required(CONF_DURATION): a_stretch_of_time,
            vol.Optional(CONF_INTERVAL, default=1): vol.All(
                vol.Coerce(float), vol.Range(min=1, max=MAX_INTERVAL)
            ),
        }
    )

    async def async_handle_service(self, call: ServiceCall) -> None:
        """Start a fade on every player the call is aimed at, and return."""
        named, players = await async_players_aimed_at(self.hass, call)

        # Named outright, a player has to be able to fade, or the call says
        # why. Picked up through an area or a group, it is passed over: a room
        # with a television that is off should still fade the speakers.
        for entity_id in sorted(named):
            if isinstance(
                refusal := self._async_fadeable(entity_id), ServiceValidationError
            ):
                raise refusal

        # Only the players this fade can take: one it passes over keeps the
        # fade it has.
        fadeable = sorted(
            entity_id
            for entity_id in players
            if not isinstance(self._async_fadeable(entity_id), ServiceValidationError)
        )

        @callback
        def _async_ready(entity_id: str) -> tuple[State, float] | None:
            """Return the player as it is now, and its target, if it can still fade."""
            state = self._async_fadeable(entity_id)
            if isinstance(state, ServiceValidationError):
                return None

            return state, call.data[MediaPlayerServiceArgument.VOLUME_LEVEL]

        await async_get_volume_fades(self.hass).async_take_over(
            fadeable,
            _async_ready,
            duration=call.data[CONF_DURATION],
            interval=call.data[CONF_INTERVAL],
            context=call.context,
        )

    @callback
    def _async_fadeable(self, entity_id: str) -> State | ServiceValidationError:
        """Return the player as it is now, or why it cannot fade."""
        state = self.hass.states.get(entity_id)
        if state is None or state.state in AWAY:
            return ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="fade_volume_unavailable",
                translation_placeholders={"entity_id": entity_id},
            )

        features = state.attributes.get(ATTR_SUPPORTED_FEATURES, 0)
        if not features & MediaPlayerEntityFeature.VOLUME_SET:
            return ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="fade_volume_not_supported",
                translation_placeholders={"entity_id": entity_id},
            )

        # Not turned on for it: a player that is off says no volume, and one
        # turned on to fade would start blaring at whatever it had last.
        if volume_of(state) is None:
            return ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="fade_volume_unknown",
                translation_placeholders={"entity_id": entity_id},
            )

        return state
