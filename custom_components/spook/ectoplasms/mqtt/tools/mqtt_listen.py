"""Spook - Your homie."""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.core import callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.llm import ToolResult
from homeassistant.util import dt as dt_util
from homeassistant.util.json import json_loads

from ....llm_tools.base import (
    DEFAULT_LIMIT,
    MAX_LIMIT,
    READ_ONLY,
    AbstractSpookTool,
    ToolGroup,
    error,
)
from ....llm_tools.listening import (
    DEFAULT_SECONDS,
    MAX_SECONDS,
    SECONDS_ARGUMENT,
    compact,
)
from ..retained import (
    MQTT_DOMAIN,
    NotConfirmedError,
    async_connected_entry,
    async_subscribed,
    valid_topic_filter,
)

if TYPE_CHECKING:
    from homeassistant.components.mqtt import ReceiveMessage
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext

# Enough for a bridge and a device or two, the way people look at MQTT.
MAX_TOPICS: Final = 10

# How long the broker may take to confirm the subscriptions, at most. The
# action that clears retained messages waits as long as Home Assistant
# could; a conversation cannot. What confirming takes comes off the window,
# so the whole call stays within the time a listening tool may take.
_CONFIRM_TIMEOUT: Final = 15


def _payload(payload: bytes | str) -> Any:
    """Return a payload the way a model can read it.

    JSON as what it holds, so its keys are judged one by one for secrets.
    Other text as text, and what is not text at all only by its size.
    """
    if isinstance(payload, bytes):
        try:
            payload = payload.decode()
        except UnicodeDecodeError:
            return f"<bytes of {len(payload)}>"

    try:
        parsed = json_loads(payload)
    except ValueError:
        return compact(payload)

    # A bare number or word is JSON too, and reads best as it was sent.
    if isinstance(parsed, dict | list):
        return compact(parsed)
    return compact(payload)


def _heard(message: ReceiveMessage) -> dict[str, Any]:
    """Return a message compact: when, where, how, and what it said."""
    return {
        "time": dt_util.now().isoformat(timespec="milliseconds"),
        "topic": message.topic,
        "payload": _payload(message.payload),
        "retained": message.retain,
        "qos": message.qos,
    }


def _not_subscribed(topic_filters: list[str], reason: str) -> ToolResult:
    """Return that nothing was listened to, and why.

    Said apart from the error text too: no messages from a subscription
    that never came is not a quiet topic.
    """
    return ToolResult(
        data={
            "subscribed": False,
            "topics": topic_filters,
            "error": reason,
        },
        error=True,
    )


def _answer(
    heard: list[dict[str, Any]], more: int, skipped: int, seconds: float
) -> dict[str, Any]:
    """Return what was heard, and a note saying what that means."""
    if not heard:
        note = (
            f"No message came in {seconds:g} seconds. That only says nothing "
            "was published there in this window: the person may not have "
            "done it yet, or it goes to another topic."
        )
    elif more:
        note = (
            f"Only the first {len(heard)} messages are here; {more} more "
            "came after them. Ask for a narrower topic filter to see the "
            "ones that matter."
        )
    else:
        note = f"{len(heard)} messages came in {seconds:g} seconds, oldest first."

    if skipped:
        note += (
            f" {skipped} retained messages the broker sent for the new "
            "subscription are left out: they are what it kept, not what "
            "happened. Ask with retained true to see them."
        )

    return {
        "subscribed": True,
        "seconds": seconds,
        "count": len(heard) + more,
        "messages": heard,
        "more": more,
        "skipped_retained": skipped,
        "note": note,
    }


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Listen on MQTT topic filters a little while, and tell what came."""

    # Phones report where their person is over MQTT, and payloads carry
    # whatever a device or program puts in them. A signed-in administrator
    # only.
    about_people = True

    domain = MQTT_DOMAIN
    name = "spook__mqtt_listen"
    group = ToolGroup.TROUBLESHOOTING
    icon = "mdi:access-point"
    title = "Listen to MQTT"
    description = (
        "Subscribe to one or more MQTT topic filters, like "
        "zigbee2mqtt/bridge/# or zigbee2mqtt/living_room_remote, through "
        "Home Assistant's own connection to the broker, for a few seconds, "
        "and return the messages that came meanwhile: time, topic, payload, "
        "retained flag and qos. "
        "Use it when someone asks what a device sends over MQTT, whether a "
        "Zigbee2MQTT or Tasmota message arrives, or to debug or sniff MQTT "
        "traffic. For Home Assistant's own events, use spook__event_listen "
        "instead. "
        "JSON payloads come as what they hold. Use "
        "it to see what a device really publishes, what Zigbee2MQTT's "
        "bridge says, or whether a message arrives at all. The call blocks "
        f"for the whole window, at most {MAX_SECONDS} seconds: tell the "
        "person before calling, so they press the button or open the door "
        "while it listens. A broker slow to confirm the subscription takes "
        "that time off the window, and seconds in the answer says how long "
        "it listened. Retained messages the broker sends right after "
        "subscribing are left out unless retained is true; "
        "spook__mqtt_clear_retained lists and clears those. A filter like # "
        "works, but a busy broker fills the limit at once: aim at a topic. "
        "Long values are cut, and what looks like a secret is redacted. "
        "subscribed says whether the broker confirmed the subscription: "
        "false comes with error and means nothing was listened to, never a "
        "quiet topic. "
        "Publishes nothing and changes nothing. No messages only says "
        "nothing was published there in that window."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Required(
                "topics",
                description=(
                    "MQTT topic filters, with + and # as wildcards, at most "
                    f"{MAX_TOPICS}."
                ),
            ): probatio.All([str], probatio.Length(min=1, max=MAX_TOPICS)),
            probatio.Optional(
                "seconds",
                description=(
                    f"How long to listen once subscribed (default: "
                    f"{DEFAULT_SECONDS}, max: {MAX_SECONDS})."
                ),
                default=DEFAULT_SECONDS,
            ): SECONDS_ARGUMENT,
            probatio.Optional(
                "limit",
                description=(
                    "The most messages to return; more are only counted "
                    f"(default: {DEFAULT_LIMIT}, max: {MAX_LIMIT})."
                ),
                default=DEFAULT_LIMIT,
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=1, max=MAX_LIMIT)),
            probatio.Optional(
                "retained",
                description=(
                    "True to also return the retained messages the broker "
                    "sends right after subscribing: the last state it kept "
                    "of each topic."
                ),
                default=False,
            ): bool,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Subscribe, listen for the window, and always unsubscribe again."""
        try:
            topic_filters = list(
                dict.fromkeys(valid_topic_filter(topic) for topic in args["topics"])
            )
        except probatio.Invalid as err:
            return error(f"Not a valid MQTT topic filter: {err}")

        try:
            async_connected_entry(hass)
        except HomeAssistantError as err:
            return _not_subscribed(topic_filters, str(err))

        limit: int = args["limit"]
        with_retained: bool = args["retained"]
        heard: list[dict[str, Any]] = []
        more = 0
        skipped = 0
        last: ReceiveMessage | None = None

        @callback
        def _async_received(message: ReceiveMessage) -> None:
            """Keep a message, up to the limit; after that, count it."""
            nonlocal last, more, skipped

            # Two filters that overlap, like a/# and a/b, each get the same
            # message, one right after the other. It came once.
            if (
                last is not None
                and message.topic == last.topic
                and message.timestamp == last.timestamp
            ):
                return
            last = message

            if message.retain and not with_retained:
                skipped += 1
            elif len(heard) < limit:
                # Made readable right away, and only up to the limit: on a
                # busy broker, what is only counted costs next to nothing.
                heard.append(_heard(message))
            else:
                more += 1

        # Waiting for the broker counts in the most a call may take.
        deadline = hass.loop.time() + MAX_SECONDS
        try:
            async with async_subscribed(
                hass,
                topic_filters,
                _async_received,
                confirm_timeout=_CONFIRM_TIMEOUT,
            ):
                seconds = max(0, min(args["seconds"], deadline - hass.loop.time()))
                await asyncio.sleep(seconds)
        except NotConfirmedError as err:
            return _not_subscribed(
                topic_filters,
                f"The MQTT broker did not confirm the subscription to "
                f"{err.topic_filters} in time, so nothing was listened to.",
            )
        except HomeAssistantError as err:
            return _not_subscribed(
                topic_filters,
                f"Home Assistant could not subscribe, so nothing was "
                f"listened to: {err}",
            )

        return ToolResult(
            data={"topics": topic_filters, **_answer(heard, more, skipped, seconds)}
        )
