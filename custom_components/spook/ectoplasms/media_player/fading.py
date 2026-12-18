"""Spook - Your homie. Media players fading their volume to somewhere else."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components.media_player import (
    DOMAIN as MEDIA_PLAYER_DOMAIN,
    MediaPlayerEntityStateAttribute,
    MediaPlayerService,
    MediaPlayerServiceArgument,
)
from homeassistant.const import ATTR_ENTITY_ID, ENTITY_MATCH_ALL
from homeassistant.core import callback
from homeassistant.exceptions import ServiceValidationError
from homeassistant.util.hass_dict import HassKey

from ...const import DOMAIN as SPOOK_DOMAIN
from ...controls.fading import (
    Fade,
    Fades,
    async_aimed_at,
    async_named_stranger,
    async_setup_fades,
    within,
)

if TYPE_CHECKING:
    from collections.abc import Callable
    from datetime import timedelta

    from homeassistant.core import (
        CALLBACK_TYPE,
        Context,
        HomeAssistant,
        ServiceCall,
        State,
    )

DATA_VOLUME_FADES: HassKey[Fades[float]] = HassKey("spook_volume_fades")

# How far a player may report off from where Spook put it, and still be where
# Spook put it. A player keeps its own scale: 0 to 100, half decibels, or a
# few dozen steps, and what it hands back is what it was told, rounded
# through that scale.
_SLACK = 0.02

# Steps go in whole percents. Finer than that, nobody hears the difference,
# and a long fade would be a call every interval for nothing.
_DECIMALS = 2


@callback
def volume_of(state: State) -> float | None:
    """Return the volume a player says it is at, nothing when it says none.

    Off or unavailable, a player says no volume: Home Assistant leaves it out.
    """
    return state.attributes.get(MediaPlayerEntityStateAttribute.MEDIA_VOLUME_LEVEL)


class _VolumeFade(Fade[float]):
    """One media player on its way from one volume to another."""

    domain = MEDIA_PLAYER_DOMAIN

    def __init__(  # noqa: PLR0913  # pylint: disable=too-many-arguments
        self,
        hass: HomeAssistant,
        state: State,
        target: float,
        *,
        duration: timedelta,
        interval: float,
        context: Context,
        done: Callable[[Fade[float]], None],
    ) -> None:
        """Work out the steps, nothing sent yet."""
        super().__init__(
            hass,
            state,
            target,
            duration=duration,
            interval=interval,
            context=context,
            done=done,
        )

        # Only a player that says its volume fades, so there is always one
        # to start from. Muted or not: the level is still there to fade.
        volume = self._reported_by(state)
        self._start = self._previous = self._sent = self._reported = volume

    @callback
    def _levels_at(self, step: int) -> float:
        """Return the volume after a step, the last one exactly on the target."""
        if step == self._steps:
            return self._target

        volume = round(
            self._start + (self._target - self._start) * step / self._steps,
            _DECIMALS,
        )

        # Rounded, but never past either end: a player already where it is
        # going would be sent a step away and back for the rounding.
        lowest, highest = sorted((self._start, self._target))
        return min(max(volume, lowest), highest)

    async def _async_send(self, levels: float) -> None:
        """Set the volume, with the caller's context, as the caller would."""
        await self._async_call(
            MediaPlayerService.VOLUME_SET,
            {
                ATTR_ENTITY_ID: self.entity_id,
                MediaPlayerServiceArgument.VOLUME_LEVEL: levels,
            },
        )

    @callback
    def _gone(self, state: State) -> bool:
        """Return whether a player no longer says where it is, or its volume.

        Unknown counts too, even with a volume still on it: that player would
        have been refused a fade, and is no better to carry one on.
        """
        return super()._gone(state) or volume_of(state) is None

    @callback
    def _reported_by(self, state: State) -> float:
        """Return the volume of a player that says one."""
        return state.attributes[MediaPlayerEntityStateAttribute.MEDIA_VOLUME_LEVEL]

    @callback
    def _async_on_course(self, state: State) -> bool:
        """Return whether a player is where Spook has been putting it.

        Between the step before and the latest, give or take a rounding, and
        late: plenty of players say where they are after the call that moved
        them. Anything else a player reports, like the next song or being
        muted, leaves its volume where it was, which is on course too.
        """
        ends = [self._previous, self._sent]
        if self._reported_on_latest_step():
            ends.append(self._reported)

        return within(volume_of(state), ends, _SLACK)


@callback
def async_get_volume_fades(hass: HomeAssistant) -> Fades[float]:
    """Return the fades."""
    return hass.data[DATA_VOLUME_FADES]


@callback
def async_setup_volume_fades(hass: HomeAssistant) -> CALLBACK_TYPE:
    """Start with nothing fading, and return what stops every fade."""
    return async_setup_fades(hass, DATA_VOLUME_FADES, _VolumeFade)


async def async_players_aimed_at(
    hass: HomeAssistant, call: ServiceCall
) -> tuple[set[str], set[str]]:
    """Return the players named outright, and every player a call is aimed at.

    What the fade and its stop refuse alike, refused: everything at once, and
    anything named outright that is not a media player.
    """
    if call.data.get(ATTR_ENTITY_ID) == ENTITY_MATCH_ALL:
        # Every speaker in the house at once, because a selector said "all".
        raise ServiceValidationError(
            translation_domain=SPOOK_DOMAIN,
            translation_key="fade_volume_everything",
        )

    if (stranger := async_named_stranger(hass, call, MEDIA_PLAYER_DOMAIN)) is not None:
        raise ServiceValidationError(
            translation_domain=SPOOK_DOMAIN,
            translation_key="fade_volume_not_a_media_player",
            translation_placeholders={"entity_id": stranger},
        )

    return await async_aimed_at(hass, call, MEDIA_PLAYER_DOMAIN)
