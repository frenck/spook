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
from dataclasses import dataclass, field
from datetime import timedelta
from typing import TYPE_CHECKING, Any

from homeassistant.components.media_player import (
    DOMAIN as MEDIA_PLAYER_DOMAIN,
    MediaPlayerEntityFeature,
    MediaPlayerEntityStateAttribute,
    MediaPlayerService,
    MediaPlayerServiceArgument,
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
from homeassistant.util import dt as dt_util
from homeassistant.util.hass_dict import HassKey

from ...const import LOGGER
from ...controls.fading import AWAY, within
from .fading import volume_of

if TYPE_CHECKING:
    from collections.abc import Callable
    from datetime import datetime

    from homeassistant.core import Context, Event, HomeAssistant, State
    from homeassistant.helpers.event import EventStateChangedData

# What a player says while it is playing something.
PLAYING = (MediaPlayerState.PLAYING, MediaPlayerState.BUFFERING)

ANSWER_ANNOUNCE = "announce"
ANSWER_VOLUME = "volume"
ANSWER_FINISHED = "finished"
ANSWER_VOLUME_RESTORED = "volume_restored"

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
class _Player:
    """The announcements on one player, and what to put back once they are done.

    One per player, shared by every announcement on it, with a volume or
    without. The first one in takes what to put back from the player; the
    last one out puts it back. Both under the lock, so one that comes in
    while the last one puts things back waits, and takes what was put back,
    not the announcement volume on its way out.
    """

    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    #: The announcements playing on it right now.
    announcements: int = 0
    #: What it had before the first one, when it says a volume to go back to.
    volume: float | None = None
    muted: bool = False
    #: The volume Spook set last, nothing when no announcement set one.
    #: Anything else by the end is somebody's hand.
    announcement_volume: float | None = None
    unmuted: bool = False


# Kept per player, once it made an announcement: a lock that went away
# while somebody waits on it would let the next one in on a lock of its own.
DATA_PLAYERS: HassKey[dict[str, _Player]] = HassKey("spook_announcing_players")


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
    is only putting away what it played before, and one that buffers what
    it was playing is not playing anything new yet. Told by what it plays,
    not by its title: some players fill that in a moment later, or change
    it while the same thing plays on, like a radio stream does.

    A second announcement replacing the first counts the same way: the
    player putting the first away is not the second one done.
    """

    def __init__(self, hass: HomeAssistant, entity_id: str, before: State) -> None:
        """Start watching, before the announcement is sent."""
        self._before = before.attributes.get(
            MediaPlayerEntityStateAttribute.MEDIA_CONTENT_ID
        )
        # A player that was not playing anything starts with anything.
        self._stopped = before.state not in PLAYING
        self._started = False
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
        content = state.attributes.get(MediaPlayerEntityStateAttribute.MEDIA_CONTENT_ID)

        if not self._started:
            if playing and (self._stopped or content != self._before):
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
        MediaPlayerServiceArgument.MEDIA_CONTENT_ID: media_content_id,
        MediaPlayerServiceArgument.MEDIA_CONTENT_TYPE: media_content_type,
    }

    features = state.attributes.get(ATTR_SUPPORTED_FEATURES, 0)
    if features & MediaPlayerEntityFeature.MEDIA_ANNOUNCE:
        return await announcer.async_duck(play, volume)

    return await announcer.async_play_and_put_back(play, volume)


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
        self._joined = False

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

        play = {**play, MediaPlayerServiceArgument.ANNOUNCE: True}
        if extra is not None:
            play[MediaPlayerServiceArgument.EXTRA] = extra

        await self._async_call(MediaPlayerService.PLAY_MEDIA, play)

        return {
            ANSWER_ANNOUNCE: True,
            ANSWER_VOLUME: volume if extra is not None else None,
            ANSWER_FINISHED: None,
            ANSWER_VOLUME_RESTORED: None,
        }

    async def async_play_and_put_back(
        self, play: dict[str, Any], volume: float | None
    ) -> dict[str, Any]:
        """Set the volume, play, wait until it is done, and put the volume back."""
        # One timeout for all of it: playing, and waiting for a player out of
        # reach to come back, so its volume can go back.
        deadline = dt_util.utcnow() + timedelta(seconds=self._wait_at_most)
        player = self._hass.data.setdefault(DATA_PLAYERS, {}).setdefault(
            self._entity_id, _Player()
        )

        try:
            volume_set = await self._async_join(player, volume)
            finished = await self._async_play_and_wait(play, deadline)
        except asyncio.CancelledError:
            if self._joined:
                self._async_leave_on_the_side(player, deadline)
            raise
        except BaseException:
            if self._joined:
                await asyncio.shield(self._async_leave_on_the_side(player, deadline))
            raise

        restored = await asyncio.shield(self._async_leave_on_the_side(player, deadline))

        return {
            ANSWER_ANNOUNCE: False,
            ANSWER_VOLUME: volume if volume_set else None,
            ANSWER_FINISHED: finished,
            ANSWER_VOLUME_RESTORED: restored,
        }

    def _async_leave_on_the_side(
        self, player: _Player, deadline: datetime
    ) -> asyncio.Task[bool | None]:
        """Leave the player in a task of its own, which a stopped script does not stop.

        Putting the volume back can wait for a player out of reach to come
        back. A script stopped meanwhile stops waiting for the answer, not
        the putting back.
        """
        return self._hass.async_create_background_task(
            self._async_leave(player, deadline),
            f"Spook putting back the volume of {self._entity_id}",
        )

    async def _async_join(self, player: _Player, volume: float | None) -> bool:
        """Join the announcements on the player, and set the volume asked.

        Returns whether the volume was set. Not without a volume asked, on a
        player that cannot set one, or on one that says none, like many do
        while they are off: it plays at the volume it has, and there is
        nothing to put back.
        """
        async with player.lock:
            state = self._hass.states.get(self._entity_id)
            if player.announcements == 0 and state is not None:
                features = state.attributes.get(ATTR_SUPPORTED_FEATURES, 0)
                player.volume = (
                    volume_of(state)
                    if features & MediaPlayerEntityFeature.VOLUME_SET
                    else None
                )
                player.muted = (
                    bool(features & MediaPlayerEntityFeature.VOLUME_MUTE)
                    and state.attributes.get(
                        MediaPlayerEntityStateAttribute.MEDIA_VOLUME_MUTED
                    )
                    is True
                )
                player.announcement_volume = None
                player.unmuted = False

            player.announcements += 1
            # From here on it has to leave again, also when setting the
            # volume fails, or the last one out would never be last.
            self._joined = True
            if volume is None or player.volume is None:
                return False

            # Written down before each call: a call that fails or is stopped
            # after the player took it still has to be put back.
            player.announcement_volume = volume
            await self._async_call(
                SERVICE_VOLUME_SET, {MediaPlayerServiceArgument.VOLUME_LEVEL: volume}
            )

            # Decided by what it was before the first one, not by what it says
            # right now: the one before may still be on its way to unmute it.
            if player.muted and not player.unmuted:
                player.unmuted = True
                await self._async_call(
                    SERVICE_VOLUME_MUTE,
                    {MediaPlayerServiceArgument.IS_VOLUME_MUTED: False},
                )

            return True

    async def _async_play_and_wait(
        self, play: dict[str, Any], deadline: datetime
    ) -> bool:
        """Play it, and return whether the player said it was done in time.

        Watched from before it is sent: plenty of players say they play it
        while the call is still on its way back. Sending it counts towards
        the timeout too: a spoken message is made on the way, and a player
        that never answers should not keep its announcement volume for good.
        """
        before = self._hass.states.get(self._entity_id)
        if before is None:
            return False

        playback = _Playback(self._hass, self._entity_id, before)
        try:
            async with asyncio.timeout(_left(deadline)) as waiting:
                await self._async_call(MediaPlayerService.PLAY_MEDIA, play)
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

        return True

    async def _async_leave(self, player: _Player, deadline: datetime) -> bool | None:
        """Leave the player, the last announcement on it putting things back.

        Returns whether this one put the volume back: False when the player
        was out of reach until the timeout, nothing when it had nothing to
        put back, left it to one still playing, or found it changed by hand.
        """
        async with player.lock:
            player.announcements -= 1
            if player.announcements or player.announcement_volume is None:
                return None

            put_back = await self._async_put_back(player, deadline)

            # Only now: one that came in meanwhile waited for this, and takes
            # what was put back as the volume to go back to.
            player.volume = player.announcement_volume = None
            return put_back

    async def _async_put_back(self, player: _Player, deadline: datetime) -> bool | None:
        """Put the mute and the volume back, unless somebody changed the volume."""
        if (state := await self._async_reachable(deadline)) is None:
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
            reported, [player.announcement_volume], _SLACK
        ):
            return None

        # Muted first, so what plays next is not heard at the volume it had
        # for a moment before it is muted again.
        try:
            if player.unmuted:
                await self._async_call(
                    SERVICE_VOLUME_MUTE,
                    {MediaPlayerServiceArgument.IS_VOLUME_MUTED: True},
                )
        finally:
            await self._async_call(
                SERVICE_VOLUME_SET,
                {MediaPlayerServiceArgument.VOLUME_LEVEL: player.volume},
            )

        return True

    async def _async_reachable(self, deadline: datetime) -> State | None:
        """Return the player once it is within reach, nothing if it stays out of it.

        Waited for until the timeout of the announcement: a speaker that lost
        its connection for a moment still gets its volume back.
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
            async with asyncio.timeout(_left(deadline)):
                # Back for a moment and gone again by now is not back.
                while True:
                    await back.wait()
                    back.clear()
                    state = self._hass.states.get(self._entity_id)
                    if state is not None and state.state not in AWAY:
                        return state
        except TimeoutError:
            return None
        finally:
            unsubscribe()


@callback
def _left(deadline: datetime) -> float:
    """Return the seconds left until a deadline, none when it passed."""
    return max((deadline - dt_util.utcnow()).total_seconds(), 0)
