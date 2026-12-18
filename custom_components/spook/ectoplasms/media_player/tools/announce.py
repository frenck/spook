"""Spook - Your homie."""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, Any, override

import probatio
import voluptuous as vol

from homeassistant.components.media_player import (
    DOMAIN,
    MediaPlayerServiceArgument,
    MediaType,
)
from homeassistant.const import ATTR_ENTITY_ID
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....const import LOGGER
from ....llm_tools.base import AbstractSpookTool, ToolGroup, error
from ..services.announce import CONF_TIMEOUT, CONF_VOLUME, DEFAULT_TIMEOUT, MAX_TIMEOUT

# How long the answer waits for the action: long enough for it to refuse,
# or to be done on players that duck, which it does not wait for.
ANSWER_WITHIN = 2

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Play an announcement on media players, and answer while it plays."""

    domain = DOMAIN
    name = "spook__announce"
    group = ToolGroup.VOICE_AND_AI
    icon = "mdi:bullhorn-outline"
    title = "Make an announcement on speakers"
    description = (
        "Play a chime or a spoken message on media players at a volume of "
        "its own, the same as the media_player.announce action. "
        "Use it when someone wants to say, announce, broadcast or play a "
        "message, chime, doorbell or notification sound on a speaker, smart "
        "speaker or media player, also with text-to-speech (TTS). "
        "Answers as "
        "soon as it is sent, without waiting for the end: putting each "
        "player's volume back once it is done goes on after the answer. A "
        "player that can make announcements ducks what it plays and resumes "
        "it; any other player stops what it was playing. For a spoken "
        "message, use a "
        "text-to-speech media source as the media_content_id, like "
        "'media-source://tts/tts.home_assistant_cloud?message=The+washing+"
        "machine+is+done', with media_content_type 'provider'. Good for "
        "'say dinner is ready in the kitchen at 40 percent' or 'play the "
        "doorbell sound on the living room speaker'."
    )
    # Plays a sound, and puts the volume back. Not idempotent: the same
    # call twice is said twice.
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=False, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "entity_ids",
                description=(
                    "The media players, by entity ID, like "
                    "['media_player.kitchen']. Each plays it on its own."
                ),
            ): [str],
            probatio.Required(
                MediaPlayerServiceArgument.MEDIA_CONTENT_ID,
                description=(
                    "What to play: a URL, a media source ID like "
                    "'media-source://media_source/local/doorbell.mp3', or a "
                    "text-to-speech media source."
                ),
            ): str,
            probatio.Optional(
                MediaPlayerServiceArgument.MEDIA_CONTENT_TYPE,
                description=(
                    "The type of what to play, like 'music', 'audio/mpeg' or "
                    "'provider' for text-to-speech. Music unless given."
                ),
                default=MediaType.MUSIC,
            ): str,
            probatio.Optional(
                CONF_VOLUME,
                description=(
                    "The volume to play it at, from 0 to 1, like 0.4 for 40 "
                    "percent. A player that makes announcements gets it as "
                    "the announcement volume of its integration, where it "
                    "has one, 0 being the quietest it plays. Leave it out "
                    "to play at the volume each player has."
                ),
            ): probatio.Coerce(float),
            probatio.Optional(
                CONF_TIMEOUT,
                description=(
                    "The most seconds to wait for a player to say it is "
                    f"done, from 1 to {MAX_TIMEOUT}. After that Spook tries "
                    "to put its volume back anyway, unless somebody changed "
                    f"it meanwhile. {DEFAULT_TIMEOUT} unless given."
                ),
                default=DEFAULT_TIMEOUT,
            ): probatio.Coerce(float),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Announce through `media_player.announce`.

        The action checks the players, the volume and the timeout, and
        refuses with an error that says why. Going through it keeps one set
        of rules.
        """
        entity_ids = [entity_id.strip().lower() for entity_id in args["entity_ids"]]
        if not entity_ids:
            return error("Name at least one media player to announce on.")

        data: dict[str, Any] = {
            ATTR_ENTITY_ID: entity_ids,
            MediaPlayerServiceArgument.MEDIA_CONTENT_ID: args[
                MediaPlayerServiceArgument.MEDIA_CONTENT_ID
            ],
            MediaPlayerServiceArgument.MEDIA_CONTENT_TYPE: args[
                MediaPlayerServiceArgument.MEDIA_CONTENT_TYPE
            ],
            CONF_TIMEOUT: args[CONF_TIMEOUT],
        }
        if CONF_VOLUME in args:
            data[CONF_VOLUME] = args[CONF_VOLUME]

        # Started on the side, so the answer does not wait for the end of
        # the announcement: a voice reply held up for half a minute is no
        # reply. A refusal of the action comes back long before that.
        call = hass.async_create_background_task(
            hass.services.async_call(
                DOMAIN,
                "announce",
                data,
                blocking=True,
                context=llm_context.context,
                return_response=True,
            ),
            "Spook announcing for an assistant",
        )
        call.add_done_callback(_log_failure)

        done, _pending = await asyncio.wait({call}, timeout=ANSWER_WITHIN)
        if not done:
            return ToolResult(
                data={
                    "sent": entity_ids,
                    "note": (
                        "Sent to the players, and still going: a player may "
                        "still be getting it ready. Each gets its volume "
                        "back once it is done, after this answer."
                    ),
                }
            )

        try:
            players = call.result()
        except (HomeAssistantError, vol.Invalid) as err:
            return error(f"The announcement could not be made: {err}")

        return ToolResult(data={"players": players})


def _log_failure(call: asyncio.Task[Any]) -> None:
    """Note a failure of an announcement the answer did not wait for."""
    if not call.cancelled() and (err := call.exception()) is not None:
        LOGGER.debug("An announcement for an assistant failed: %s", err)
