"""Spook - Your homie. Media players saying something, and going back to how loud they were.

A doorbell chime or a spoken message, at a volume of its own.

A player that makes announcements ducks what it plays, and resumes it by
itself. Its own volume is never touched: that would turn the music up with
it. Where the integration takes an announcement volume of its own, that is
what carries the volume.

Any other player gets its volume set, plays the announcement, and gets the
volume it had put back once it is done, or once it had long enough.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

from homeassistant.components.media_player import (
    ATTR_MEDIA_ANNOUNCE,
    ATTR_MEDIA_CONTENT_ID,
    ATTR_MEDIA_CONTENT_TYPE,
    ATTR_MEDIA_EXTRA,
    ATTR_MEDIA_VOLUME_LEVEL,
    ATTR_MEDIA_VOLUME_MUTED,
    DOMAIN as MEDIA_PLAYER_DOMAIN,
    SERVICE_PLAY_MEDIA,
    MediaPlayerEntityFeature,
    MediaPlayerState,
)
from homeassistant.const import (
    ATTR_ENTITY_ID,
    ATTR_SUPPORTED_FEATURES,
    SERVICE_VOLUME_MUTE,
    SERVICE_VOLUME_SET,
)
from homeassistant.core import callback
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.event import async_track_state_change_event
from homeassistant.util.hass_dict import HassKey

from ...const import LOGGER
from ...fading import AWAY, within
from .fading import volume_of

if TYPE_CHECKING:
    from collections.abc import Callable

    from homeassistant.core import Context, Event, HomeAssistant, State
    from homeassistant.helpers.event import EventStateChangedData

# What a player says while it is playing something.
PLAYING = (MediaPlayerState.PLAYING, MediaPlayerState.BUFFERING)

ANSWER_ANNOUNCE = "announce"
ANSWER_VOLUME = "volume"
ANSWER_FINISHED = "finished"

# How far a player may report off from the volume Spook set, and still be
# at it. The same give as a fade: players round through a scale of their own.
_SLACK = 0.02


def _percent(volume: float) -> int:
    """Return a volume in whole percents, 1 at least.

    Each of these takes 0 for "not given", and plays at the volume the
    player has: the quietest it takes is the closest to silent there is.
    """
    return max(round(volume * 100), 1)


# The integrations that take an announcement volume of their own, through
# the `extra` of `media_player.play_media`, each under a name and on a scale
# of its own. The player's own volume, and what it was playing, stay as
# they are.
ANNOUNCEMENT_VOLUMES: dict[str, Callable[[float], dict[str, Any]]] = {
    "bang_olufsen": lambda volume: {"overlay_absolute_volume": _percent(volume)},
    "music_assistant": lambda volume: {"announce_volume": _percent(volume)},
    "sonos": lambda volume: {"volume": _percent(volume)},
    # Above 0 and up to 1, or the integration refuses it.
    "squeezebox": lambda volume: {"announce_volume": max(volume, 0.01)},
}


@dataclass(slots=True)
class _PutBack:
    """What to put back on a player once its last announcement is done.

    Shared by the announcements on one player at the same time, so the one
    rung second does not remember the first one's announcement volume as
    the volume to go back to.
    """

    volume: float
    muted: bool
    #: The volume Spook set last. Anything else by then is somebody's hand.
    announcement_volume: float
    announcements: int = 0


DATA_PUT_BACK: HassKey[dict[str, _PutBack]] = HassKey("spook_announcement_put_back")

# How many of Spook's announcements each player is playing right now.
DATA_PLAYING: HassKey[dict[str, int]] = HassKey("spook_announcements_playing")


@callback
def _what_it_plays(state: State) -> tuple[str, Any]:
    """Return what a player says it is doing, by what it plays.

    Not by its title: some players fill that in a moment later, or change
    it while the same thing plays on, like a radio stream does.
    """
    return state.state, state.attributes.get(ATTR_MEDIA_CONTENT_ID)


# Watched, not called: what it has to say is in `done`.
# pylint: disable-next=too-few-public-methods
class _Playback:
    """One player playing an announcement, watched until it is done with it.

    Done is the player saying it stopped playing what Spook sent it: idle,
    paused, off or on again after playing it, or on to something else.
    That is what every player says, polled or pushed, where how long a sound
    lasts is something many of them never tell, and a spoken message that
    is still being made has no length yet at all.

    Started is the player saying it plays something new after the call:
    playing where it was not, playing something else than before, or
    playing again after it stopped for it. Until then, a player that stops
    is only putting away what it played before.

    Joining one of Spook's announcements still playing on the player, it
    counts as started: the doorbell rung twice may sound the same chime
    again, and a player playing the same thing says nothing new.
    """

    def __init__(
        self, hass: HomeAssistant, entity_id: str, before: State, *, joining: bool
    ) -> None:
        """Start watching, before the announcement is sent."""
        self._before = _what_it_plays(before)
        self._stopped = False
        self._started = joining
        # What the announcement is, once the player says so.
        self._announcement: Any = None
        self.done = asyncio.Event()
        self._unsubscribe = async_track_state_change_event(
            hass, entity_id, self._async_changed
        )

    @callback
    def async_stop(self) -> None:
        """Stop watching."""
        self._unsubscribe()

    @callback
    def _async_changed(self, event: Event[EventStateChangedData]) -> None:
        """Take note of what the player says it is doing now."""
        state = event.data["new_state"]

        # Gone or out of reach: it plays nothing Spook can wait for.
        if state is None or state.state in AWAY:
            self.done.set()
            return

        playing = state.state in PLAYING
        content = state.attributes.get(ATTR_MEDIA_CONTENT_ID)

        if not self._started:
            if playing and (self._stopped or _what_it_plays(state) != self._before):
                self._started = True
                self._announcement = content
            elif not playing:
                self._stopped = True
            return

        if not playing:
            self.done.set()
            return

        # Some players only say what they play a moment after they started.
        if self._announcement is None:
            self._announcement = content
            return

        if content is not None and content != self._announcement:
            self.done.set()


async def async_announce(  # noqa: PLR0913  # pylint: disable=too-many-arguments
    hass: HomeAssistant,
    entity_id: str,
    *,
    media_content_id: str,
    media_content_type: str,
    volume: float | None,
    wait_at_most: float,
    context: Context,
) -> dict[str, Any] | None:
    """Play an announcement on one player, at a volume.

    Returns what was done, or nothing when the player was out of reach.
    """
    state = hass.states.get(entity_id)
    if state is None or state.state in AWAY:
        return None

    announcer = _Announcer(hass, entity_id, context, wait_at_most)
    play: dict[str, Any] = {
        ATTR_MEDIA_CONTENT_ID: media_content_id,
        ATTR_MEDIA_CONTENT_TYPE: media_content_type,
    }

    features = state.attributes.get(ATTR_SUPPORTED_FEATURES, 0)
    if features & MediaPlayerEntityFeature.MEDIA_ANNOUNCE:
        return await announcer.async_duck(play, volume)

    return await announcer.async_play_and_put_back(state, play, volume)


class _Announcer:
    """One announcement on one player, and putting the player back after.

    Everything goes through the media player actions with the caller's
    context, as if they had called them.
    """

    def __init__(
        self,
        hass: HomeAssistant,
        entity_id: str,
        context: Context,
        wait_at_most: float,
    ) -> None:
        """Get ready to announce, nothing sent yet."""
        self._hass = hass
        self._entity_id = entity_id
        self._context = context
        self._wait_at_most = wait_at_most

    async def _async_call(self, service: str, data: dict[str, Any]) -> None:
        """Call a media player action on this player, as the caller."""
        await self._hass.services.async_call(
            MEDIA_PLAYER_DOMAIN,
            service,
            {ATTR_ENTITY_ID: self._entity_id, **data},
            blocking=True,
            context=self._context,
        )

    async def async_duck(
        self, play: dict[str, Any], volume: float | None
    ) -> dict[str, Any]:
        """Play an announcement on a player that ducks, and resumes by itself.

        Nothing to put back, so nothing to wait for: many of these never say
        when an announcement ends anyway. The volume goes along where the
        integration takes one of its own, and is left out where it does not.
        """
        extra: dict[str, Any] | None = None
        entry = er.async_get(self._hass).async_get(self._entity_id)
        if (
            volume is not None
            and entry is not None
            and (announcement_volume := ANNOUNCEMENT_VOLUMES.get(entry.platform))
        ):
            extra = announcement_volume(volume)

        play = {**play, ATTR_MEDIA_ANNOUNCE: True}
        if extra is not None:
            play[ATTR_MEDIA_EXTRA] = extra

        await self._async_call(SERVICE_PLAY_MEDIA, play)

        return {
            ANSWER_ANNOUNCE: True,
            ANSWER_VOLUME: volume if extra is not None else None,
            ANSWER_FINISHED: None,
        }

    async def async_play_and_put_back(
        self, state: State, play: dict[str, Any], volume: float | None
    ) -> dict[str, Any]:
        """Set the volume, play, wait until it is done, and put the volume back."""
        put_back = _async_join(self._hass, self._entity_id, state, volume)
        try:
            if put_back is not None:
                await self._async_call(
                    SERVICE_VOLUME_SET, {ATTR_MEDIA_VOLUME_LEVEL: volume}
                )
                # Only the first one found it muted: the ones after find it
                # unmuted by the first.
                if put_back.muted and put_back.announcements == 1:
                    await self._async_call(
                        SERVICE_VOLUME_MUTE, {ATTR_MEDIA_VOLUME_MUTED: False}
                    )

            finished = await self._async_play_and_wait(state, play)
        except asyncio.CancelledError:
            # A script that was stopped is not kept waiting on a player that
            # went out of reach: the volume goes back on the side.
            if put_back is not None:
                self._hass.async_create_background_task(
                    self._async_leave(put_back),
                    f"Spook putting back the volume of {self._entity_id}",
                )
            raise
        except BaseException:
            if put_back is not None:
                await self._async_leave(put_back)
            raise

        if put_back is not None and not await self._async_leave(put_back):
            finished = False

        return {
            ANSWER_ANNOUNCE: False,
            ANSWER_VOLUME: volume if put_back is not None else None,
            ANSWER_FINISHED: finished,
        }

    async def _async_play_and_wait(self, before: State, play: dict[str, Any]) -> bool:
        """Play it, and return whether the player said it was done in time.

        Watched from before it is sent: plenty of players say they play it
        while the call is still on its way back. Sending it counts towards
        the timeout too: a spoken message is made on the way, and a player
        that never answers should not keep its announcement volume for good.
        """
        playing = self._hass.data.setdefault(DATA_PLAYING, {})
        playback = _Playback(
            self._hass,
            self._entity_id,
            before,
            joining=playing.get(self._entity_id, 0) > 0,
        )
        playing[self._entity_id] = playing.get(self._entity_id, 0) + 1
        try:
            async with asyncio.timeout(self._wait_at_most) as waiting:
                await self._async_call(SERVICE_PLAY_MEDIA, play)
                await playback.done.wait()
        except TimeoutError:
            # One the player raised itself is an error of its own, not the
            # timeout running out.
            if not waiting.expired():
                raise
            LOGGER.debug(
                "Spook gave up waiting for the announcement on %s to finish",
                self._entity_id,
            )
            return False
        finally:
            playback.async_stop()
            playing[self._entity_id] -= 1
            if not playing[self._entity_id]:
                del playing[self._entity_id]

        return True

    async def _async_leave(self, put_back: _PutBack) -> bool:
        """Leave the player, the last announcement on it putting things back.

        Returns False when the player was out of reach for the whole wait,
        and nothing could be put back.
        """
        put_back.announcements -= 1
        if put_back.announcements:
            return True

        state = await self._async_reachable()

        # Another one started while this one waited for the player: that
        # one puts it back, once it is done.
        if put_back.announcements:
            return True

        put_backs = self._hass.data.get(DATA_PUT_BACK, {})
        if put_backs.get(self._entity_id) is put_back:
            del put_backs[self._entity_id]

        if state is None:
            LOGGER.debug(
                "Spook could not put back the volume of %s, it stayed out of reach",
                self._entity_id,
            )
            return False

        # Somebody turned it up or down meanwhile: where they put it stays. A
        # player that says no volume, like one that went off after playing,
        # shows no hand, and still gets its volume back.
        reported = volume_of(state)
        if reported is not None and not within(
            reported, [put_back.announcement_volume], _SLACK
        ):
            return True

        # Muted first, so what plays next is not heard at the volume it had
        # for a moment before it is muted again.
        try:
            if put_back.muted:
                await self._async_call(
                    SERVICE_VOLUME_MUTE, {ATTR_MEDIA_VOLUME_MUTED: True}
                )
        finally:
            await self._async_call(
                SERVICE_VOLUME_SET, {ATTR_MEDIA_VOLUME_LEVEL: put_back.volume}
            )

        return True

    async def _async_reachable(self) -> State | None:
        """Return the player once it is within reach, nothing if it stays out of it.

        Waited for as long as the announcement could take: a speaker that
        lost its connection for a moment still gets its volume back.
        """
        state = self._hass.states.get(self._entity_id)
        if state is not None and state.state not in AWAY:
            return state

        back = asyncio.Event()

        @callback
        def _async_changed(event: Event[EventStateChangedData]) -> None:
            new_state = event.data["new_state"]
            if new_state is not None and new_state.state not in AWAY:
                back.set()

        unsubscribe = async_track_state_change_event(
            self._hass, self._entity_id, _async_changed
        )
        try:
            async with asyncio.timeout(self._wait_at_most):
                await back.wait()
        except TimeoutError:
            return None
        finally:
            unsubscribe()

        return self._hass.states.get(self._entity_id)


@callback
def _async_join(
    hass: HomeAssistant, entity_id: str, state: State, volume: float | None
) -> _PutBack | None:
    """Return what to put back once done, the first announcement on a player writing it.

    Nothing without a volume asked, on a player that cannot set one, or on
    one that says none, like many do while they are off: it plays at the
    volume it has, so there is nothing to put back.
    """
    features = state.attributes.get(ATTR_SUPPORTED_FEATURES, 0)
    if volume is None or not features & MediaPlayerEntityFeature.VOLUME_SET:
        return None

    put_backs = hass.data.setdefault(DATA_PUT_BACK, {})
    if (put_back := put_backs.get(entity_id)) is None:
        if (volume_before := volume_of(state)) is None:
            return None

        put_back = put_backs[entity_id] = _PutBack(
            volume=volume_before,
            muted=(
                bool(features & MediaPlayerEntityFeature.VOLUME_MUTE)
                and state.attributes.get(ATTR_MEDIA_VOLUME_MUTED) is True
            ),
            announcement_volume=volume,
        )

    put_back.announcements += 1
    put_back.announcement_volume = volume
    return put_back
