"""Tests for the mqtt.clear_retained action."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.components import mqtt
from homeassistant.exceptions import (
    HomeAssistantError,
    ServiceValidationError,
    Unauthorized,
)
import voluptuous as vol

from custom_components.spook.ectoplasms.mqtt import retained
from custom_components.spook.ectoplasms.mqtt.services import clear_retained
import pytest

from ..conftest import (
    MQTT,
    async_call,
    async_confirm_late,
    async_load_spook_translations,
    async_unload_mqtt,
)

if TYPE_CHECKING:
    from collections.abc import AsyncGenerator

    from pytest_homeassistant.common import MockUser
    from pytest_homeassistant.typing import MqttMockHAClient

    from homeassistant.core import HomeAssistant

    from ..conftest import FakeBroker

# Quick, for the tests: the made-up broker sends everything at once.
WAIT = {"seconds": 0.05}

OLD_SENSOR = {
    "zigbee2mqtt/old_sensor": b'{"temperature": 20.5}',
    "zigbee2mqtt/old_sensor/availability": b"offline",
}
KITCHEN = {"zigbee2mqtt/kitchen": b'{"state": "ON"}'}

# A broker that takes this long to confirm each subscription, in seconds,
# and more filters than fit in the time to confirm one of them.
SLOW_CONFIRM = 0.02
MANY_FILTERS = 25


@pytest.fixture
async def action(
    hass: HomeAssistant, broker: FakeBroker, mqtt_mock: MqttMockHAClient
) -> AsyncGenerator[MqttMockHAClient]:
    """Set MQTT up, and register Spook's action for it."""
    await async_load_spook_translations(hass)
    assert clear_retained.SpookService(hass).async_register()
    yield mqtt_mock
    await async_unload_mqtt(hass, broker)


@pytest.mark.usefixtures("action")
async def test_found_and_cleared(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    broker: FakeBroker,
) -> None:
    """Every topic under the filter is cleared, and nothing else is sent."""
    broker.retained.update(OLD_SENSOR | KITCHEN)

    response = await async_call(
        hass, hass_admin_user, topic="zigbee2mqtt/old_sensor/#", wait=WAIT
    )

    assert response == {
        "topics": ["zigbee2mqtt/old_sensor", "zigbee2mqtt/old_sensor/availability"],
        "cleared": True,
        "skipped": [],
    }
    assert broker.published == [
        ("zigbee2mqtt/old_sensor", b"", 1, True),
        ("zigbee2mqtt/old_sensor/availability", b"", 1, True),
    ], "one empty retained message per topic, nothing else"
    assert broker.retained == KITCHEN


@pytest.mark.usefixtures("action")
async def test_a_list_of_filters(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    broker: FakeBroker,
) -> None:
    """More filters at once, overlapping ones cleared once.

    A filter given twice is one subscription: Home Assistant's own client
    merges them.
    """
    broker.retained.update(OLD_SENSOR | KITCHEN)

    response = await async_call(
        hass,
        hass_admin_user,
        topic=["zigbee2mqtt/old_sensor/#", "zigbee2mqtt/+", "zigbee2mqtt/+"],
        wait=WAIT,
    )

    assert response["topics"] == [
        "zigbee2mqtt/kitchen",
        "zigbee2mqtt/old_sensor",
        "zigbee2mqtt/old_sensor/availability",
    ]
    assert sorted(topic for topic, *_ in broker.published) == response["topics"]
    # Twice: once to find, once to check they are gone.
    assert broker.subscribed == ["zigbee2mqtt/old_sensor/#", "zigbee2mqtt/+"] * 2
    assert broker.retained == {}


@pytest.mark.usefixtures("action")
async def test_dry_run_publishes_nothing(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    broker: FakeBroker,
) -> None:
    """A dry run says what it would clear, and leaves it on the broker."""
    broker.retained.update(OLD_SENSOR)

    response = await async_call(
        hass,
        hass_admin_user,
        topic="zigbee2mqtt/old_sensor/#",
        wait=WAIT,
        dry_run=True,
    )

    assert response == {
        "topics": ["zigbee2mqtt/old_sensor", "zigbee2mqtt/old_sensor/availability"],
        "cleared": False,
        "skipped": [],
    }
    assert broker.published == []
    assert broker.retained == OLD_SENSOR


@pytest.mark.usefixtures("action")
async def test_without_a_response(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    broker: FakeBroker,
) -> None:
    """The response is optional: an automation can just clear."""
    broker.retained.update(OLD_SENSOR)

    assert (
        await async_call(
            hass,
            hass_admin_user,
            return_response=False,
            topic="zigbee2mqtt/old_sensor/#",
            wait=WAIT,
        )
        is None
    )
    assert broker.retained == {}


@pytest.mark.usefixtures("action")
async def test_a_live_message_is_not_counted(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    broker: FakeBroker,
) -> None:
    """A message published right now is not flagged retained: the topic is in use."""
    broker.retained.update(OLD_SENSOR)
    broker.live["zigbee2mqtt/old_sensor/battery"] = b"80"

    response = await async_call(
        hass, hass_admin_user, topic="zigbee2mqtt/old_sensor/#", wait=WAIT
    )

    assert "zigbee2mqtt/old_sensor/battery" not in response["topics"]
    assert "zigbee2mqtt/old_sensor/battery" not in {
        topic for topic, *_ in broker.published
    }


@pytest.mark.usefixtures("action")
async def test_a_payload_that_is_not_text(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    broker: FakeBroker,
) -> None:
    """A retained message that is not text is found too."""
    broker.retained["rtl_433/raw"] = b"\xff\xfe\x00"

    response = await async_call(hass, hass_admin_user, topic="rtl_433/#", wait=WAIT)

    assert response["topics"] == ["rtl_433/raw"]
    assert broker.retained == {}


@pytest.mark.usefixtures("action")
@pytest.mark.parametrize(
    "topic",
    ["#", "+", "+/#", "+/+/#", "+/+", ["zigbee2mqtt/old_sensor/#", "+/#"]],
)
async def test_only_wildcards_refused(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    broker: FakeBroker,
    topic: str | list[str],
) -> None:
    """A filter of only wildcards would clear the whole broker."""
    broker.retained.update(OLD_SENSOR)

    with pytest.raises(ServiceValidationError) as raised:
        await async_call(hass, hass_admin_user, topic=topic, wait=WAIT)

    assert raised.value.translation_key == "mqtt_clear_retained_too_broad"
    assert "only wildcards" in str(raised.value)
    assert broker.subscribed == []
    assert broker.published == []


@pytest.mark.usefixtures("action")
@pytest.mark.parametrize(
    ("mqtt_config_entry_options", "own", "not_own"),
    [
        # Birth off, the will where Home Assistant puts it by default.
        (
            {mqtt.CONF_BIRTH_MESSAGE: {}},
            "homeassistant/status",
            "hass/online",
        ),
        # Both moved, so the default topic is anybody's.
        (
            {
                mqtt.CONF_BIRTH_MESSAGE: {
                    mqtt.ATTR_TOPIC: "hass/online",
                    "payload": "online",
                    "qos": 0,
                    "retain": True,
                },
                mqtt.CONF_WILL_MESSAGE: {
                    mqtt.ATTR_TOPIC: "hass/offline",
                    "payload": "offline",
                    "qos": 0,
                    "retain": True,
                },
            },
            "hass/online",
            "homeassistant/status",
        ),
    ],
)
async def test_birth_and_will_left_alone(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    broker: FakeBroker,
    own: str,
    not_own: str,
) -> None:
    """Home Assistant's own birth and will topics are found, never cleared."""
    discovery = "homeassistant/sensor/rtl_433/config"
    broker.retained.update(
        {own: b"online", not_own: b"online", discovery: b'{"name": "Old sensor"}'}
    )

    response = await async_call(
        hass,
        hass_admin_user,
        topic=["homeassistant/status", "homeassistant/sensor/#", "hass/#"],
        wait=WAIT,
    )

    assert response == {
        "topics": sorted([discovery, not_own]),
        "cleared": True,
        "skipped": [own],
    }
    assert own in broker.retained
    assert own not in {topic for topic, *_ in broker.published}


async def test_unsubscribed_afterwards(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    broker: FakeBroker,
    action: MqttMockHAClient,
) -> None:
    """The subscription goes again once the action is done."""
    broker.retained.update(OLD_SENSOR)

    await async_call(hass, hass_admin_user, topic="zigbee2mqtt/old_sensor/#", wait=WAIT)

    assert broker.subscribed == ["zigbee2mqtt/old_sensor/#"] * 2
    assert not action.is_active_subscription("zigbee2mqtt/old_sensor/#")


async def test_another_subscriber_on_the_same_filter(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    broker: FakeBroker,
    action: MqttMockHAClient,
) -> None:
    """Confirmed also when another subscriber asked for a higher quality.

    Home Assistant tells the subscription is done with the highest quality
    of service on the filter, not with the one Spook asked for.
    """
    broker.retained.update(OLD_SENSOR)
    received: list[Any] = []
    unsubscribe = await mqtt.async_subscribe(
        hass, "zigbee2mqtt/old_sensor/#", received.append, qos=2
    )
    await hass.async_block_till_done()
    received.clear()

    response = await async_call(
        hass, hass_admin_user, topic="zigbee2mqtt/old_sensor/#", wait=WAIT
    )

    assert response["topics"] == list(OLD_SENSOR)
    assert action.is_active_subscription("zigbee2mqtt/old_sensor/#"), (
        "the other subscriber keeps its subscription"
    )
    unsubscribe()


async def test_not_confirmed(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    broker: FakeBroker,
    action: MqttMockHAClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A broker that does not confirm leaves nothing known, so nothing is cleared."""
    monkeypatch.setattr(retained, "_CONFIRM_TIMEOUT", 0.05)
    broker.retained.update(OLD_SENSOR)
    broker.unconfirmed = []

    with pytest.raises(HomeAssistantError) as raised:
        await async_call(
            hass, hass_admin_user, topic="zigbee2mqtt/old_sensor/#", wait=WAIT
        )

    assert raised.value.translation_key == "mqtt_subscription_not_confirmed"
    assert raised.value.translation_placeholders == {
        "topic": "zigbee2mqtt/old_sensor/#"
    }
    assert broker.published == []
    assert not action.is_active_subscription("zigbee2mqtt/old_sensor/#")

    await async_confirm_late(hass, broker)


@pytest.mark.usefixtures("action")
async def test_a_clear_that_fails(
    hass: HomeAssistant, hass_admin_user: MockUser, broker: FakeBroker
) -> None:
    """The error says how far it got."""
    broker.retained.update(OLD_SENSOR)
    broker.refuses.add("zigbee2mqtt/old_sensor/availability")

    with pytest.raises(HomeAssistantError) as raised:
        await async_call(
            hass, hass_admin_user, topic="zigbee2mqtt/old_sensor/#", wait=WAIT
        )

    assert raised.value.translation_key == "mqtt_clear_retained_failed"
    assert raised.value.translation_placeholders is not None
    assert {
        key: raised.value.translation_placeholders[key]
        for key in ("cleared", "total", "topic")
    } == {
        "cleared": "1",
        "total": "2",
        "topic": "zigbee2mqtt/old_sensor/availability",
    }


async def test_not_connected(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    broker: FakeBroker,
    action: MqttMockHAClient,
) -> None:
    """Without a connection to the broker, nothing would be found."""
    broker.retained.update(OLD_SENSOR)
    action.connected = False

    with pytest.raises(HomeAssistantError) as raised:
        await async_call(
            hass, hass_admin_user, topic="zigbee2mqtt/old_sensor/#", wait=WAIT
        )

    assert raised.value.translation_key == "mqtt_not_connected"
    assert broker.subscribed == []
    action.connected = True


async def test_mqtt_not_set_up(hass: HomeAssistant, hass_admin_user: MockUser) -> None:
    """With the integration there, but no broker set up, it is refused."""
    await async_load_spook_translations(hass)
    hass.config.components.add(MQTT)
    assert clear_retained.SpookService(hass).async_register()

    with pytest.raises(HomeAssistantError) as raised:
        await async_call(
            hass, hass_admin_user, topic="zigbee2mqtt/old_sensor/#", wait=WAIT
        )

    assert raised.value.translation_key == "mqtt_not_set_up"


async def test_not_registered_without_mqtt(hass: HomeAssistant) -> None:
    """Without MQTT loaded, the action waits for it."""
    assert not clear_retained.SpookService(hass).async_register()
    assert not hass.services.has_service(MQTT, "clear_retained")


@pytest.mark.usefixtures("action")
async def test_refused_for_a_non_admin(
    hass: HomeAssistant, hass_read_only_user: MockUser, broker: FakeBroker
) -> None:
    """Clearing what the broker keeps is for admins."""
    broker.retained.update(OLD_SENSOR)

    with pytest.raises(Unauthorized):
        await async_call(
            hass, hass_read_only_user, topic="zigbee2mqtt/old_sensor/#", wait=WAIT
        )

    assert broker.subscribed == []
    assert broker.retained == OLD_SENSOR


@pytest.mark.usefixtures("action")
@pytest.mark.parametrize(
    "data",
    [
        {"topic": "zigbee2mqtt/#", "wait": {"seconds": 0}},
        {"topic": "zigbee2mqtt/#", "wait": {"seconds": 31}},
        {"topic": "zigbee2mqtt/#/state"},
        {"topic": "zigbee2mqtt/old+sensor"},
        {"topic": []},
    ],
)
async def test_invalid_data(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    broker: FakeBroker,
    data: dict[str, Any],
) -> None:
    """A wait out of range, and a filter MQTT would not take, are refused."""
    with pytest.raises(vol.Invalid):
        await async_call(hass, hass_admin_user, **data)

    assert broker.subscribed == []


@pytest.mark.usefixtures("action")
@pytest.mark.parametrize(
    "topic",
    [
        "homeassistant/#",
        "homeassistant/+/#",
        "homeassistant/+/+/+",
        "homeassistant/+/+/config",
        "homeassistant/+/+/+/config",
        "+/+/+/config",
        # A `#` matches the level above it too: the config topic itself.
        "homeassistant/+/+/config/#",
    ],
)
async def test_all_of_discovery_refused(
    hass: HomeAssistant, hass_admin_user: MockUser, broker: FakeBroker, topic: str
) -> None:
    """A filter that covers every discovery topic would remove every device."""
    broker.retained["homeassistant/sensor/old_sensor/config"] = b"{}"

    with pytest.raises(ServiceValidationError) as raised:
        await async_call(hass, hass_admin_user, topic=topic, wait=WAIT)

    assert raised.value.translation_key == "mqtt_clear_retained_all_discovery"
    assert raised.value.translation_placeholders == {
        "topic": topic,
        "prefix": "homeassistant",
    }
    assert broker.subscribed == []


@pytest.mark.usefixtures("action")
@pytest.mark.parametrize(
    "mqtt_config_entry_options",
    [{mqtt.CONF_BIRTH_MESSAGE: {}, mqtt.CONF_DISCOVERY_PREFIX: "discovery"}],
)
async def test_the_configured_discovery_prefix(
    hass: HomeAssistant, hass_admin_user: MockUser, broker: FakeBroker
) -> None:
    """The prefix comes from the MQTT options; deeper filters are the cleanup."""
    old_sensor = "discovery/sensor/old_sensor/temperature/config"
    broker.retained.update({old_sensor: b"{}", "homeassistant/sensor/x/config": b"{}"})

    with pytest.raises(ServiceValidationError) as raised:
        await async_call(hass, hass_admin_user, topic="discovery/#", wait=WAIT)
    assert raised.value.translation_key == "mqtt_clear_retained_all_discovery"

    response = await async_call(
        hass,
        hass_admin_user,
        topic=["discovery/+/old_sensor/#", "homeassistant/#"],
        wait=WAIT,
    )

    assert response["topics"] == [old_sensor, "homeassistant/sensor/x/config"]


@pytest.mark.usefixtures("action")
@pytest.mark.parametrize("topic", ["$SYS/#", "$SYS/broker/uptime"])
async def test_broker_topics_refused(
    hass: HomeAssistant, hass_admin_user: MockUser, broker: FakeBroker, topic: str
) -> None:
    """A broker does not take a publish to its own topics from a client."""
    with pytest.raises(ServiceValidationError) as raised:
        await async_call(hass, hass_admin_user, topic=topic, wait=WAIT)

    assert raised.value.translation_key == "mqtt_clear_retained_system_topic"
    assert broker.subscribed == []
    assert broker.published == []


@pytest.mark.usefixtures("action")
async def test_listens_after_the_confirmation(
    hass: HomeAssistant, hass_admin_user: MockUser, broker: FakeBroker
) -> None:
    """A retained message that comes a moment after the confirmation counts."""
    broker.retained.update(OLD_SENSOR)
    broker.retained["zigbee2mqtt/old_sensor/battery"] = b"80"
    broker.late.add("zigbee2mqtt/old_sensor/battery")

    response = await async_call(
        hass, hass_admin_user, topic="zigbee2mqtt/old_sensor/#", wait=WAIT
    )

    assert "zigbee2mqtt/old_sensor/battery" in response["topics"]


@pytest.mark.usefixtures("action")
async def test_many_filters_on_a_slow_broker(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    broker: FakeBroker,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Each filter gets its own time to be confirmed.

    Home Assistant sends filters with a wildcard one at a time, and waits
    for each. Together, they take longer than one may.
    """
    monkeypatch.setattr(retained, "_CONFIRM_TIMEOUT", SLOW_CONFIRM * 10)
    broker.confirm_delay = SLOW_CONFIRM
    devices = [f"zigbee2mqtt/old_sensor_{number}" for number in range(MANY_FILTERS)]
    broker.retained.update(dict.fromkeys(devices, b"{}"))

    response = await async_call(
        hass, hass_admin_user, topic=[f"{device}/#" for device in devices], wait=WAIT
    )

    assert response["topics"] == sorted(devices)


@pytest.mark.usefixtures("action")
@pytest.mark.parametrize(
    "mqtt_config_entry_options",
    [{mqtt.CONF_BIRTH_MESSAGE: {}, mqtt.CONF_DISCOVERY_PREFIX: "house/homeassistant"}],
)
@pytest.mark.parametrize(
    "topic",
    [
        "house/#",
        "+/homeassistant/#",
        "+/+/+/+/config",
        "house/homeassistant/+/+/+/config",
    ],
)
async def test_a_parent_of_the_discovery_prefix_refused(
    hass: HomeAssistant, hass_admin_user: MockUser, broker: FakeBroker, topic: str
) -> None:
    """Above a prefix of more levels, or with wildcards for it, is all of it."""
    broker.retained["house/homeassistant/sensor/old_sensor/config"] = b"{}"

    with pytest.raises(ServiceValidationError) as raised:
        await async_call(hass, hass_admin_user, topic=topic, wait=WAIT)

    assert raised.value.translation_key == "mqtt_clear_retained_all_discovery"
    assert broker.subscribed == []


@pytest.mark.usefixtures("action")
@pytest.mark.parametrize(
    "mqtt_config_entry_options",
    [{mqtt.CONF_BIRTH_MESSAGE: {}, mqtt.CONF_DISCOVERY_PREFIX: "house/homeassistant"}],
)
async def test_one_device_under_a_deep_prefix(
    hass: HomeAssistant, hass_admin_user: MockUser, broker: FakeBroker
) -> None:
    """One device under the prefix, and a sibling of it, are fine."""
    old_sensor = "house/homeassistant/sensor/old_sensor/config"
    broker.retained.update({old_sensor: b"{}", "house/lights/hall": b"on"})

    response = await async_call(
        hass,
        hass_admin_user,
        topic=["house/homeassistant/+/old_sensor/#", "house/lights/#"],
        wait=WAIT,
    )

    assert response["topics"] == [
        "house/homeassistant/sensor/old_sensor/config",
        "house/lights/hall",
    ]


@pytest.mark.usefixtures("action")
async def test_a_clear_the_broker_ignores(
    hass: HomeAssistant, hass_admin_user: MockUser, broker: FakeBroker
) -> None:
    """Acknowledged is not cleared: the check after clearing finds it."""
    broker.retained.update(OLD_SENSOR)
    broker.ignores.add("zigbee2mqtt/old_sensor/availability")

    with pytest.raises(HomeAssistantError) as raised:
        await async_call(
            hass, hass_admin_user, topic="zigbee2mqtt/old_sensor/#", wait=WAIT
        )

    assert raised.value.translation_key == "mqtt_clear_retained_not_cleared"
    assert raised.value.translation_placeholders == {
        "count": "1",
        "total": "2",
        "topics": "zigbee2mqtt/old_sensor/availability",
    }
    assert broker.retained == {"zigbee2mqtt/old_sensor/availability": b"offline"}


@pytest.mark.usefixtures("action")
async def test_the_check_after_clearing_not_confirmed(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    broker: FakeBroker,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The clears went out; whether they took is unknown, and said so."""
    # Long enough for Home Assistant's own wait before it subscribes.
    monkeypatch.setattr(retained, "_CONFIRM_TIMEOUT", 1)
    broker.retained.update(OLD_SENSOR)
    publish = broker.client.publish.side_effect

    def _publish_then_go_quiet(*args: Any) -> Any:
        """Clear, and confirm no subscription after it."""
        if broker.unconfirmed is None:
            broker.unconfirmed = []
        return publish(*args)

    broker.client.publish.side_effect = _publish_then_go_quiet

    with pytest.raises(HomeAssistantError) as raised:
        await async_call(
            hass, hass_admin_user, topic="zigbee2mqtt/old_sensor/#", wait=WAIT
        )

    assert raised.value.translation_key == "mqtt_clear_retained_not_checked"
    assert raised.value.translation_placeholders == {
        "topic": "zigbee2mqtt/old_sensor/#",
        "count": "2",
    }
    assert "were sent" in str(raised.value)
    assert [topic for topic, *_ in broker.published] == list(OLD_SENSOR)

    await async_confirm_late(hass, broker)
