"""Spook - Your homie. Retained MQTT messages: find them, and clear them.

What the `mqtt.clear_retained` action and its tool for assistants share.

A retained message stays on the broker until somebody clears it, also
after whatever published it is long gone. Remove an integration, or a
Zigbee2MQTT device, and its state and discovery messages stay behind, and
MQTT discovery brings the devices back with every restart.

Everything here goes through Home Assistant's own connection to the broker,
by the public API of its MQTT integration.
"""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import timedelta
from functools import partial
from typing import TYPE_CHECKING, Any, Final

from homeassistant.core import callback
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError

from ...const import DOMAIN

if TYPE_CHECKING:
    from collections.abc import AsyncIterator, Callable

    from homeassistant.components.mqtt import ReceiveMessage
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import CALLBACK_TYPE, HomeAssistant

# By value: importing the MQTT integration needs its library, which is only
# there once it is set up. Every action and tool module is imported when
# Spook sets up, whether MQTT is there or not. Its own code is imported in
# the functions below, which only run once it is.
MQTT_DOMAIN: Final = "mqtt"

# A broker sends what it retains for a filter right after it confirmed the
# subscription, one message after the other, and nothing marks the last.
# So after the confirmation there is a while to listen. Thousands of
# messages from a broker on the same network take well under a second;
# two leaves room for a busy broker or a slow link. Longer than half a
# minute is a broker that is not answering, and an action that holds up
# its script for nothing.
DEFAULT_WAIT: Final = timedelta(seconds=2)
MAX_WAIT: Final = timedelta(seconds=30)

# As long as Home Assistant's MQTT client itself waits for a broker to
# confirm one subscription. It sends a filter with a wildcard on its own,
# and waits for each, after the ones queued before it: after a reconnect,
# every filter Home Assistant holds. So the time to wait for a
# confirmation counts this once per filter asked for, and once more for
# what is in the queue ahead of them.
_CONFIRM_TIMEOUT: Final = 10

# Home Assistant tells a subscription is confirmed by its filter and its
# quality of service. That is the highest any subscriber on the filter
# asked for, which can be another integration's, so all three are listened
# for.
_QOS_LEVELS: Final = (0, 1, 2)


@dataclass(frozen=True, kw_only=True, slots=True)
class RetainedMessages:
    """The topics found holding a retained message, and what became of them."""

    #: The topics with a retained message, sorted.
    topics: list[str]

    #: Home Assistant's own birth and will topics among them, left alone.
    skipped: list[str]

    #: Whether the topics were cleared, every one. Not on a dry run.
    cleared: bool

    #: The topics that still held a retained message after clearing.
    not_cleared: list[str]


def _wildcards(levels: list[str]) -> bool:
    """Return whether every one of these levels is a wildcard."""
    return all(level in {"+", "#"} for level in levels)


def only_wildcards(topic_filter: str) -> bool:
    """Return whether a topic filter matches every topic, or close to it.

    Like `#` or `+/#`: every level a wildcard, and not one level of its
    own. Clearing that clears what every device and program on the broker
    retains.
    """
    return _wildcards(topic_filter.split("/"))


def _matches(topic_filter: str, topic: str) -> bool:
    """Return whether a topic filter matches a topic, the way MQTT does."""
    topic_levels = topic.split("/")
    filter_levels = topic_filter.split("/")

    for index, level in enumerate(filter_levels):
        # A `#` also matches its parent level: `a/#` matches `a`.
        if level == "#":
            return True

        if index >= len(topic_levels):
            return False

        if level not in {"+", topic_levels[index]}:
            return False

    return len(filter_levels) == len(topic_levels)


def all_of_discovery(topic_filter: str, prefix: str) -> bool:
    """Return whether a topic filter covers everything MQTT discovery set up.

    Like `homeassistant/#`, `homeassistant/+/+/config`, or `+/#` and a
    parent level like `house/#` when the prefix is `house/homeassistant`.
    Clearing that removes every device MQTT discovery added to Home
    Assistant. A filter for one device, like
    `homeassistant/+/old_sensor/#`, is the cleanup this is for.

    Tried on a discovery topic of each shape, with and without a node ID,
    and levels no filter can name: a null character is never in a valid
    filter. A filter that matches those, matches every device.
    """
    return any(
        _matches(topic_filter, f"{prefix}/{shape}/config")
        for shape in ("\0/\0", "\0/\0/\0")
    )


def system_topic(topic_filter: str) -> bool:
    """Return whether a topic filter is for the broker's own topics.

    Topics starting with `$`, like `$SYS`, are the broker's. It does not
    take a publish there from a client, so nothing there can be cleared.
    """
    return topic_filter.startswith("$")


def valid_topic_filter(value: Any) -> str:
    """Validate an MQTT topic filter, the way Home Assistant's MQTT does."""
    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components.mqtt import valid_subscribe_topic  # noqa: PLC0415

    return valid_subscribe_topic(value)


@callback
def async_connected_entry(hass: HomeAssistant) -> ConfigEntry[Any]:
    """Return the MQTT config entry, refused when it cannot reach the broker.

    Subscribing while Home Assistant is not connected does not fail: the
    subscription waits for the connection, and nothing is found meanwhile.
    """
    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components import mqtt  # noqa: PLC0415

    if not (entries := hass.config_entries.async_loaded_entries(MQTT_DOMAIN)):
        raise HomeAssistantError(
            translation_domain=DOMAIN,
            translation_key="mqtt_not_set_up",
        )

    if not mqtt.is_connected(hass):
        raise HomeAssistantError(
            translation_domain=DOMAIN,
            translation_key="mqtt_not_connected",
        )

    return entries[0]


def _config(entry: ConfigEntry[Any]) -> dict[str, Any]:
    """Return what Home Assistant's MQTT client is set up with."""
    return {**entry.data, **entry.options}


def discovery_prefix(entry: ConfigEntry[Any]) -> str:
    """Return the topic prefix MQTT discovery listens on."""
    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components.mqtt import (  # noqa: PLC0415
        CONF_DISCOVERY_PREFIX,
        DEFAULT_PREFIX,
    )

    return _config(entry).get(CONF_DISCOVERY_PREFIX, DEFAULT_PREFIX)


def own_topics(entry: ConfigEntry[Any]) -> set[str]:
    """Return the topics of Home Assistant's own birth and will messages.

    Other integrations and devices read them to see whether Home Assistant
    is online. Each is on by default, and off once its options are empty.
    """
    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components.mqtt import (  # noqa: PLC0415
        ATTR_TOPIC,
        CONF_BIRTH_MESSAGE,
        CONF_WILL_MESSAGE,
    )

    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components.mqtt.const import (  # noqa: PLC0415
        DEFAULT_BIRTH,
        DEFAULT_WILL,
    )

    config = _config(entry)
    return {
        message[ATTR_TOPIC]
        for key, default in (
            (CONF_BIRTH_MESSAGE, DEFAULT_BIRTH),
            (CONF_WILL_MESSAGE, DEFAULT_WILL),
        )
        if (message := config.get(key, default))
    }


class NotConfirmedError(Exception):
    """The broker did not confirm a subscription in time.

    What that means depends on when: before clearing, nothing is known; in
    the check after it, the clears went out, unchecked. The caller says.
    """

    def __init__(self, topic_filters: str) -> None:
        """Remember the filters that were not confirmed."""
        super().__init__(topic_filters)
        self.topic_filters = topic_filters


@asynccontextmanager
async def async_subscribed(
    hass: HomeAssistant,
    topic_filters: list[str],
    received: Callable[[ReceiveMessage], None],
    *,
    confirm_timeout: float | None = None,
) -> AsyncIterator[None]:
    """Subscribe to each filter, and wait for the broker to confirm them.

    What the broker sends comes in raw, as bytes, at `received`, from the
    moment of subscribing until the block ends. Unsubscribed again
    afterwards, also when something fails or the caller is stopped.
    Raises `NotConfirmedError` when the broker did not confirm in time:
    within `confirm_timeout` seconds when given, otherwise as long as Home
    Assistant could take for these filters.

    Home Assistant also tells a subscription is done when the broker did
    not answer it in time, and there is no telling the two apart.
    """
    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components import mqtt  # noqa: PLC0415

    confirmations: dict[asyncio.Future[None], str] = {}
    undo: list[CALLBACK_TYPE] = []

    @callback
    def _async_confirm(confirmation: asyncio.Future[None]) -> None:
        """Mark one subscription as confirmed by the broker."""
        if not confirmation.done():
            confirmation.set_result(None)

    try:
        for topic_filter in topic_filters:
            # Raw bytes: a payload that is not text would otherwise fail to
            # decode, and its message would never arrive here.
            undo.append(
                await mqtt.async_subscribe(
                    hass, topic_filter, received, qos=0, encoding=None
                )
            )

            # Only after subscribing: until then, the same filter of another
            # subscriber counts as confirmed already.
            confirmation: asyncio.Future[None] = hass.loop.create_future()
            confirmations[confirmation] = topic_filter
            undo.extend(
                mqtt.async_on_subscribe_done(
                    hass,
                    topic_filter,
                    qos,
                    partial(_async_confirm, confirmation),
                )
                for qos in _QOS_LEVELS
            )

        if confirm_timeout is None:
            confirm_timeout = _CONFIRM_TIMEOUT * (len(topic_filters) + 1)
        _, unconfirmed = await asyncio.wait(confirmations, timeout=confirm_timeout)
        if unconfirmed:
            raise NotConfirmedError(
                ", ".join(confirmations[confirmation] for confirmation in unconfirmed)
            )

        yield
    finally:
        for undo_one in undo:
            undo_one()


async def _async_find(
    hass: HomeAssistant, topic_filters: list[str], wait: timedelta
) -> list[str]:
    """Return the topics that hold a retained message, sorted.

    Subscribes to each filter, waits for the broker to confirm them, and
    listens a while for what it sends.

    A broker that does not answer sends nothing, so nothing is found: what
    is cleared is only ever a topic the broker sent as retained.
    """
    found: set[str] = set()

    @callback
    def _async_received(message: ReceiveMessage) -> None:
        """Remember the topic of a retained message.

        A broker flags a message retained only when it sends it for a new
        subscription. One that arrives because something publishes it right
        now is not flagged, retained or not: that topic is in use.
        """
        if message.retain:
            found.add(message.topic)

    async with async_subscribed(hass, topic_filters, _async_received):
        await asyncio.sleep(wait.total_seconds())

    return sorted(found)


async def _async_clear(hass: HomeAssistant, topics: list[str]) -> None:
    """Clear the retained message of each topic, one after the other.

    An empty retained message is how MQTT clears one: the broker drops what
    it kept, and keeps nothing in its place. With a quality of service of
    1, so each waits for the broker to acknowledge it.
    """
    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components import mqtt  # noqa: PLC0415

    for done, topic in enumerate(topics):
        try:
            await mqtt.async_publish(hass, topic, b"", qos=1, retain=True)
        except HomeAssistantError as err:
            raise HomeAssistantError(
                translation_domain=DOMAIN,
                translation_key="mqtt_clear_retained_failed",
                translation_placeholders={
                    "cleared": str(done),
                    "total": str(len(topics)),
                    "topic": topic,
                    "error": str(err),
                },
            ) from err


async def _async_still_retained(
    hass: HomeAssistant, topic_filters: list[str], topics: list[str], wait: timedelta
) -> list[str]:
    """Return the cleared topics that still hold a retained message.

    The broker acknowledging a clear does not mean it did it: Home
    Assistant does not read the reason in an acknowledgement, so one the
    broker refused, like a topic Home Assistant's user may not publish to,
    looks the same. Asking again what it retains does.
    """
    try:
        still_retained = await _async_find(hass, topic_filters, wait)
    except NotConfirmedError as err:
        raise HomeAssistantError(
            translation_domain=DOMAIN,
            translation_key="mqtt_clear_retained_not_checked",
            translation_placeholders={
                "topic": err.topic_filters,
                "count": str(len(topics)),
            },
        ) from err

    cleared = set(topics)
    return [topic for topic in still_retained if topic in cleared]


def _matching(topic_filters: list[str], refused: Callable[[str], bool]) -> str:
    """Return the filters of a kind that is refused, for its error message."""
    return ", ".join(
        topic_filter for topic_filter in topic_filters if refused(topic_filter)
    )


async def async_clear_retained(
    hass: HomeAssistant,
    topic_filters: list[str],
    *,
    wait: timedelta,
    dry_run: bool,
) -> RetainedMessages:
    """Find the retained messages under the topic filters, and clear them.

    A filter of only wildcards, one for all of MQTT discovery, and one for
    the broker's own topics are refused. Home Assistant's own birth and
    will topics are found, but never cleared.
    """
    if too_broad := _matching(topic_filters, only_wildcards):
        raise ServiceValidationError(
            translation_domain=DOMAIN,
            translation_key="mqtt_clear_retained_too_broad",
            translation_placeholders={"topic": too_broad},
        )

    if system := _matching(topic_filters, system_topic):
        raise ServiceValidationError(
            translation_domain=DOMAIN,
            translation_key="mqtt_clear_retained_system_topic",
            translation_placeholders={"topic": system},
        )

    entry = async_connected_entry(hass)

    prefix = discovery_prefix(entry)
    if all_discovery := _matching(
        topic_filters, partial(all_of_discovery, prefix=prefix)
    ):
        raise ServiceValidationError(
            translation_domain=DOMAIN,
            translation_key="mqtt_clear_retained_all_discovery",
            translation_placeholders={"topic": all_discovery, "prefix": prefix},
        )

    try:
        found = await _async_find(hass, topic_filters, wait)
    except NotConfirmedError as err:
        raise HomeAssistantError(
            translation_domain=DOMAIN,
            translation_key="mqtt_subscription_not_confirmed",
            translation_placeholders={"topic": err.topic_filters},
        ) from err

    own = own_topics(entry)
    topics = [topic for topic in found if topic not in own]

    not_cleared: list[str] = []
    if not dry_run and topics:
        await _async_clear(hass, topics)
        not_cleared = await _async_still_retained(hass, topic_filters, topics, wait)

    return RetainedMessages(
        topics=topics,
        skipped=[topic for topic in found if topic in own],
        cleared=not dry_run and not not_cleared,
        not_cleared=not_cleared,
    )
