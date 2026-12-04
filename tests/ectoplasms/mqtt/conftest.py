"""Spook's MQTT action and tool, on Home Assistant's own MQTT integration.

A real config entry and Home Assistant's real MQTT client, with the paho
client underneath made up by pytest-homeassistant's own fixtures. On top,
a broker that keeps retained messages and sends them the way a real one
does: right after it confirmed a subscription, flagged as retained.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from dataclasses import dataclass, field
from functools import partial
from itertools import count
from typing import TYPE_CHECKING, Any

from paho.mqtt.client import topic_matches_sub
from unittest.mock import MagicMock, Mock

from pytest_homeassistant.common import MockMqttReasonCode, async_fire_mqtt_message

from homeassistant.core import Context
from homeassistant.helpers.translation import async_get_translations

from custom_components.spook.const import DOMAIN
import pytest

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant, ServiceResponse

MQTT = "mqtt"

# A result code paho hands back when it is not connected.
NOT_CONNECTED = 4

# How long after the confirmation a late retained message comes, in seconds.
LATE = 0.02


# What a test sets up on the broker, and what it reads back, is all here.
@dataclass
class FakeBroker:  # pylint: disable=too-many-instance-attributes
    """What the broker keeps, and what it was sent."""

    #: Home Assistant's made-up paho client, the broker talks to.
    client: MagicMock

    #: The retained message of each topic.
    retained: dict[str, bytes] = field(default_factory=dict)

    #: Messages a device publishes while a subscription is being made: sent
    #: to subscribers as they come in, never flagged as retained.
    live: dict[str, bytes] = field(default_factory=dict)

    #: Retained topics the broker sends LATE seconds after the rest, still
    #: flagged as retained.
    late: set[str] = field(default_factory=set)

    #: How long the broker takes to confirm each subscription, in seconds.
    confirm_delay: float = 0

    #: None while the broker confirms subscriptions. A list once it does
    #: not: the mid of each subscription it left unconfirmed.
    unconfirmed: list[int] | None = None

    #: Topics a publish to fails on.
    refuses: set[str] = field(default_factory=set)

    #: Topics it acknowledges a clear for, and keeps anyway: what a broker
    #: does with a publish the user may not make, with only a reason code
    #: in its acknowledgement to say so.
    ignores: set[str] = field(default_factory=set)

    #: Every publish it got: topic, payload, quality of service, retain.
    published: list[tuple[str, bytes, int, bool]] = field(default_factory=list)

    #: Every topic filter it got a subscription for, each time.
    subscribed: list[str] = field(default_factory=list)

    def send(self, hass: HomeAssistant, topic_filter: str) -> None:
        """Send what matches a new subscription: retained first, then live.

        Each on the next turn of the loop, after the confirmation, as a
        broker sends them after it confirmed the subscription.
        """
        for messages, retain in ((self.retained, True), (self.live, False)):
            for topic, payload in messages.items():
                if topic_matches_sub(topic_filter, topic):
                    hass.loop.call_later(
                        LATE if topic in self.late else 0,
                        partial(
                            async_fire_mqtt_message,
                            hass,
                            topic,
                            payload,
                            qos=0,
                            retain=retain,
                        ),
                    )

    def keep(self, topic: str, payload: bytes) -> None:
        """Keep a retained message, or drop it for an empty one."""
        if payload:
            self.retained[topic] = payload
        else:
            self.retained.pop(topic, None)


@dataclass
class _Refused:
    """What paho hands back for a publish it could not send."""

    mid: int = 0
    rc: int = NOT_CONNECTED


@pytest.fixture
def mqtt_config_entry_data() -> dict[str, Any]:
    """Set MQTT up without discovery, so only what a test subscribes to is there."""
    return {"broker": "mock-broker", "protocol": "5", "discovery": False}


@pytest.fixture
def broker(hass: HomeAssistant, mqtt_client_mock: MagicMock) -> FakeBroker:
    """Return a broker under Home Assistant's MQTT client.

    Built on the fixture's own paho client, which already confirms a
    subscription and loops a publish back to the subscribers.
    """
    fake = FakeBroker(client=mqtt_client_mock)
    subscribe = mqtt_client_mock.subscribe.side_effect
    delayed_mids = count(20_000)
    publish = mqtt_client_mock.publish.side_effect

    def _subscribe(topic_or_list: Any, qos: int = 0, **kwargs: Any) -> Any:
        """Confirm, then send what is retained and what is live."""
        topic_filters = (
            [topic_or_list]
            if isinstance(topic_or_list, str)
            else [topic for topic, _ in topic_or_list]
        )
        fake.subscribed.extend(topic_filters)

        if fake.unconfirmed is not None:
            # The mid Home Assistant waits for does not come, until the test
            # confirms it after all.
            mid = 10_000 + len(fake.unconfirmed)
            fake.unconfirmed.append(mid)
            return (0, mid)

        if not fake.confirm_delay:
            result = subscribe(topic_or_list, qos, **kwargs)
            for topic_filter in topic_filters:
                fake.send(hass, topic_filter)
            return result

        mid = next(delayed_mids)

        def _confirm() -> None:
            """Confirm after the delay, and only then send."""
            mqtt_client_mock.on_subscribe(Mock(), 0, mid, [MockMqttReasonCode()], None)
            for topic_filter in topic_filters:
                fake.send(hass, topic_filter)

        hass.loop.call_later(fake.confirm_delay, _confirm)
        return (0, mid)

    def _publish(topic: str, payload: Any, qos: int, *args: Any) -> Any:
        """Keep or clear a retained message, as a broker does.

        Called the way paho is: retain and the properties by position.
        """
        retain = bool(args and args[0])
        fake.published.append((topic, payload, qos, retain))
        if topic in fake.refuses:
            return _Refused()

        if retain and topic not in fake.ignores:
            fake.keep(topic, payload)
        return publish(topic, payload, qos, *args)

    mqtt_client_mock.subscribe.side_effect = _subscribe
    mqtt_client_mock.publish.side_effect = _publish
    return fake


async def async_confirm_late(hass: HomeAssistant, broker: FakeBroker) -> None:
    """Confirm what the broker did not, so Home Assistant stops waiting."""
    for mid in broker.unconfirmed or ():
        broker.client.on_subscribe(Mock(), 0, mid, [MockMqttReasonCode()], None)
    await hass.async_block_till_done()


async def async_unload_mqtt(hass: HomeAssistant, broker: FakeBroker) -> None:
    """Unload MQTT again, and close the socket it never really opened.

    The client keeps a timer for its connection until the socket closes,
    which the made-up paho client never does on its own.
    """
    for entry in hass.config_entries.async_entries(MQTT):
        await hass.config_entries.async_unload(entry.entry_id)
    broker.client.on_socket_close(
        broker.client, None, Mock(fileno=Mock(return_value=-1))
    )
    await hass.async_block_till_done()


async def async_load_spook_translations(hass: HomeAssistant) -> None:
    """Load Spook's error messages, as they are once Spook is set up."""
    hass.config.components.add(DOMAIN)
    await async_get_translations(hass, "en", "exceptions", {DOMAIN})


async def async_call(
    hass: HomeAssistant,
    user: MockUser,
    *,
    return_response: bool = True,
    **data: Any,
) -> ServiceResponse:
    """Call mqtt.clear_retained as this user."""
    return await hass.services.async_call(
        MQTT,
        "clear_retained",
        data,
        blocking=True,
        return_response=return_response,
        context=Context(user_id=user.id),
    )
