"""Spook - Your homie."""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, Any

import voluptuous as vol

from homeassistant.components.media_player import (
    DOMAIN,
    MediaPlayerEntityFeature,
    MediaPlayerServiceArgument,
)
from homeassistant.const import (
    ATTR_ENTITY_ID,
    ATTR_SUPPORTED_FEATURES,
    ENTITY_MATCH_ALL,
)
from homeassistant.core import SupportsResponse
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import config_validation as cv

from ....const import DOMAIN as SPOOK_DOMAIN
from ....controls.fading import AWAY, async_aimed_at, async_named_stranger
from ....services import AbstractSpookService
from ..announcing import async_announce

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall, ServiceResponse

CONF_TIMEOUT = "timeout"
CONF_VOLUME = "volume"

# Long enough for a doorbell chime or a few sentences, and a player that
# never says it is done gets its volume back within half a minute.
DEFAULT_TIMEOUT = 30

# The longest an announcement holds a player's volume. ESPHome gives up on
# an announcement after five minutes as well.
MAX_TIMEOUT = 300


def _media_taken_apart(data: Any) -> Any:
    """Take what the media selector picked apart, the way `play_media` does.

    The selector hands over one mapping; YAML written by hand often has the
    two fields of `media_player.play_media` instead. Both are fine, not both
    at once.
    """
    if not isinstance(data, dict) or not isinstance(
        media := data.get(MediaPlayerServiceArgument.MEDIA), dict
    ):
        return data

    if (
        MediaPlayerServiceArgument.MEDIA_CONTENT_ID in data
        or MediaPlayerServiceArgument.MEDIA_CONTENT_TYPE in data
    ):
        msg = (
            f"Give either {MediaPlayerServiceArgument.MEDIA}, or {MediaPlayerServiceArgument.MEDIA_CONTENT_ID} and "
            f"{MediaPlayerServiceArgument.MEDIA_CONTENT_TYPE}, not both"
        )
        raise vol.Invalid(msg)

    data = {
        key: value
        for key, value in data.items()
        if key != MediaPlayerServiceArgument.MEDIA
    }
    for key in (
        MediaPlayerServiceArgument.MEDIA_CONTENT_ID,
        MediaPlayerServiceArgument.MEDIA_CONTENT_TYPE,
    ):
        if key in media:
            data[key] = media[key]
    return data


class SpookService(AbstractSpookService):
    """Media player service that plays an announcement at a volume, and puts it back.

    A doorbell chime at 60 percent is a script everyone writes: remember the
    volume, set it, play, wait for the end, put the volume back. Easy to get
    wrong: the wait is a guess, and two at once put the first one's
    announcement volume back for good.

    A plain action that finds its own players, rather than an entity action.
    Each move is a media player action of Home Assistant, with the caller's
    context. Called from inside a media player entity action, those wait for
    the platform's parallel updates lock, which that entity action would be
    holding for the whole announcement.
    """

    domain = DOMAIN
    service = "announce"
    supports_response = SupportsResponse.OPTIONAL
    schema = vol.All(
        _media_taken_apart,
        cv.make_entity_service_schema(
            {
                vol.Required(MediaPlayerServiceArgument.MEDIA_CONTENT_ID): cv.string,
                vol.Required(MediaPlayerServiceArgument.MEDIA_CONTENT_TYPE): cv.string,
                vol.Optional(CONF_VOLUME): vol.All(
                    vol.Coerce(float), vol.Range(min=0, max=1)
                ),
                vol.Optional(CONF_TIMEOUT, default=DEFAULT_TIMEOUT): vol.All(
                    vol.Coerce(float), vol.Range(min=1, max=MAX_TIMEOUT)
                ),
            }
        ),
    )

    async def async_handle_service(self, call: ServiceCall) -> ServiceResponse:
        """Announce on every player the call is aimed at, each on its own."""
        if call.data.get(ATTR_ENTITY_ID) == ENTITY_MATCH_ALL:
            # Every television and receiver in the house too, because a
            # selector said "all".
            raise ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="announce_everything",
            )

        if (stranger := async_named_stranger(self.hass, call, DOMAIN)) is not None:
            raise ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="announce_not_a_media_player",
                translation_placeholders={"entity_id": stranger},
            )

        named, players = await async_aimed_at(self.hass, call, DOMAIN)

        # Named outright, a player has to be able to play it, or the call
        # says why. Picked up through an area or a group, it is passed over:
        # a television that is unavailable should not keep the doorbell from
        # sounding on the speakers next to it.
        for entity_id in sorted(named):
            if (refusal := self._async_refusal(entity_id)) is not None:
                raise refusal

        playable = sorted(
            entity_id for entity_id in players if self._async_refusal(entity_id) is None
        )

        # Each player on its own: one that is slow to finish does not keep
        # the next waiting at its announcement volume, and one that fails is
        # still put back, like every other, before the call says so.
        results = await asyncio.gather(
            *(
                async_announce(
                    self.hass,
                    entity_id,
                    media_content_id=call.data[
                        MediaPlayerServiceArgument.MEDIA_CONTENT_ID
                    ],
                    media_content_type=call.data[
                        MediaPlayerServiceArgument.MEDIA_CONTENT_TYPE
                    ],
                    volume=call.data.get(CONF_VOLUME),
                    wait_at_most=call.data[CONF_TIMEOUT],
                    context=call.context,
                )
                for entity_id in playable
            ),
            return_exceptions=True,
        )

        for result in results:
            if isinstance(result, BaseException):
                raise result

        return {
            entity_id: result
            for entity_id, result in zip(playable, results, strict=True)
            if result is not None
        }

    def _async_refusal(self, entity_id: str) -> ServiceValidationError | None:
        """Return why a player cannot play an announcement, or None if it can."""
        state = self.hass.states.get(entity_id)
        if state is None or state.state in AWAY:
            return ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="announce_unavailable",
                translation_placeholders={"entity_id": entity_id},
            )

        features = state.attributes.get(ATTR_SUPPORTED_FEATURES, 0)
        if not features & MediaPlayerEntityFeature.PLAY_MEDIA:
            return ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="announce_not_supported",
                translation_placeholders={"entity_id": entity_id},
            )

        return None
