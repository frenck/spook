"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.components.media_player import (
    ATTR_MEDIA_VOLUME_LEVEL,
    DOMAIN,
    MediaPlayerEntityFeature,
)
from homeassistant.const import ATTR_SUPPORTED_FEATURES
from homeassistant.core import callback
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import config_validation as cv

from ....const import DOMAIN as SPOOK_DOMAIN
from ....fading import AWAY
from ....services import AbstractSpookService
from ....timed_states import a_stretch_of_time
from ..fading import async_get_volume_fades, async_players_aimed_at, volume_of

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall, State

CONF_DURATION = "duration"
CONF_INTERVAL = "interval"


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
            vol.Required(ATTR_MEDIA_VOLUME_LEVEL): vol.All(
                vol.Coerce(float), vol.Range(min=0, max=1)
            ),
            vol.Required(CONF_DURATION): a_stretch_of_time,
            vol.Optional(CONF_INTERVAL, default=1): vol.All(
                vol.Coerce(float), vol.Range(min=1)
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

        fades = async_get_volume_fades(self.hass)
        turns = {entity_id: fades.async_ask(entity_id) for entity_id in fadeable}
        for entity_id in fadeable:
            # Asked for since, while this was waiting on a player before it:
            # that one is newer, and stopping its fade is not this call's to do.
            if not fades.async_has_turn(entity_id, turns[entity_id]):
                continue

            # A fade it replaces is let go first, and its step on the way is
            # waited for, so the volume gets read after that landed. Somebody
            # asking for the player meanwhile, or Spook going away, has the
            # last word.
            await fades.async_stop_and_settle(entity_id)
            if not fades.async_has_turn(entity_id, turns[entity_id]):
                continue

            state = self._async_fadeable(entity_id)
            if isinstance(state, ServiceValidationError):
                continue

            fades.async_start(
                state,
                call.data[ATTR_MEDIA_VOLUME_LEVEL],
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
