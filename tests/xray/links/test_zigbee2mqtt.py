"""Tests for how well the messages of Zigbee2MQTT's devices arrive, in X-ray.

Home Assistant's MQTT integration is real, discovery and all, and what it
hears is what Zigbee2MQTT sends: see `xray_zigbee2mqtt.py`.
"""

# pylint: disable=redefined-outer-name
from __future__ import annotations

from datetime import UTC, datetime, timedelta
import json
from pathlib import Path
from typing import TYPE_CHECKING

from pytest_homeassistant.common import (
    MockConfigEntry,
    async_fire_mqtt_message,
    async_fire_time_changed,
)

from homeassistant import const as ha_const
from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import callback
from homeassistant.helpers import device_registry as dr, entity_registry as er
import pytest

from custom_components.spook.xray.links import SIGNAL_XRAY_LINKS_CHANGED, XrayLinks
from custom_components.spook.xray.links.link import (
    MEDIUM,
    PROBLEM_LINK_QUALITY_OFF,
    PROBLEM_NOT_LOADED,
    STRONG,
    UNKNOWN,
    WEAK,
    Links,
    Measured,
    Signal,
    route_of,
)
from custom_components.spook.xray.links.zigbee2mqtt import Zigbee2MqttLinks
from tests.dispatcher_helpers import listen
from tests.xray.links.xray_zigbee import COORDINATOR, Zigbee
from tests.xray.links.xray_zigbee2mqtt import Zigbee2Mqtt, async_unload_mqtt

if TYPE_CHECKING:
    from collections.abc import AsyncIterator

    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.typing import MqttMockHAClient, MqttMockPahoClient

    from homeassistant.core import Event, HomeAssistant

KITCHEN = "0x00158d0001a2b3c4"
BEDROOM = "0x00158d0001a2b3c5"
ATTIC = "0x00158d0001a2b3c6"

# The moment Zigbee2MQTT last heard the kitchen sensor. To the second: a
# timestamp sensor of Home Assistant keeps no more.
HEARD = datetime(2026, 12, 4, 10, 0, 0, tzinfo=UTC)

# Past the wait before a change of links is compared.
_PAST_COMPARE = timedelta(seconds=31)

_COMPONENTS = Path(ha_const.__file__).parent / "components"


@pytest.fixture(autouse=True)
async def mqtt_unloaded_at_the_end(
    hass: HomeAssistant,
    mqtt_mock: MqttMockHAClient,  # noqa: ARG001 # pylint: disable=unused-argument
    mqtt_client_mock: MqttMockPahoClient,
) -> AsyncIterator[None]:
    """Set MQTT up, and leave it and ZHA not loaded once the test is done."""
    yield
    for entry in hass.config_entries.async_entries("zha"):
        entry.mock_state(hass, ConfigEntryState.NOT_LOADED)
    await async_unload_mqtt(hass, mqtt_client_mock)


@pytest.fixture
async def readers(hass: HomeAssistant) -> AsyncIterator[XrayLinks]:
    """Follow the links of every network, and stop after."""
    readers = XrayLinks(hass)
    readers.async_start()
    yield readers
    readers.async_stop()


def _signal(found: Links, node: str) -> Signal:
    """Return the one signal of a node."""
    (signal,) = (signal for signal in found.signals if signal.node == node)
    return signal


async def test_how_well_each_message_arrived(
    hass: HomeAssistant, readers: XrayLinks
) -> None:
    """Test the link quality of each device, with when it was heard."""
    zigbee2mqtt = Zigbee2Mqtt(hass)
    await zigbee2mqtt.async_bridge()
    kitchen = await zigbee2mqtt.async_device(
        KITCHEN, "Kitchen sensor", last_seen="ISO_8601"
    )
    bedroom = await zigbee2mqtt.async_device(BEDROOM, "Bedroom sensor")
    await zigbee2mqtt.async_group(1, "Living room lights")
    await zigbee2mqtt.async_state(
        "Kitchen sensor",
        temperature=21.5,
        linkquality=215,
        last_seen="2026-12-04T10:00:00.123Z",
    )
    await zigbee2mqtt.async_state("Bedroom sensor", temperature=18.0, linkquality=42)

    found = await readers.async_read()

    assert found.links == ()
    (source,) = found.sources
    assert (source.integration, source.title, source.protocol, source.problem) == (
        "mqtt",
        "Zigbee2MQTT",
        "zigbee",
        None,
    )
    kitchen_signal = _signal(found, "00:15:8d:00:01:a2:b3:c4")
    assert kitchen_signal == Signal(
        protocol="zigbee",
        source="mqtt",
        entry_id=source.entry_id,
        node="00:15:8d:00:01:a2:b3:c4",
        device=kitchen,
        strength=STRONG,
        value=215,
        unit="lqi",
        rssi=None,
        measured=Measured(HEARD, exact=True),
    )
    bedroom_signal = _signal(found, "00:15:8d:00:01:a2:b3:c5")
    assert (bedroom_signal.device, bedroom_signal.strength) == (bedroom, WEAK)
    # Without last seen, nobody knows when: not when the state changed.
    assert bedroom_signal.measured == UNKNOWN
    # No route: the last hop only.
    assert route_of(found.links, [kitchen]) == []
    # The bridge and the group are no devices of the network.
    assert {signal.device for signal in found.signals} == {kitchen, bedroom}


@pytest.mark.parametrize(
    ("last_seen", "value", "measured"),
    [
        ("ISO_8601", "2026-12-04T10:00:00.123Z", Measured(HEARD, exact=True)),
        (
            "ISO_8601_local",
            "2026-12-04T11:00:00.123+01:00",
            Measured(HEARD, exact=True),
        ),
        ("epoch", int(HEARD.timestamp() * 1000), Measured(HEARD, exact=True)),
        ("relative", "5 minutes ago", UNKNOWN),
    ],
)
async def test_each_way_of_saying_last_seen(
    hass: HomeAssistant,
    readers: XrayLinks,
    last_seen: str,
    value: str | int,
    measured: Measured,
) -> None:
    """Test every way Zigbee2MQTT can say last seen, by `advanced.last_seen`."""
    zigbee2mqtt = Zigbee2Mqtt(hass)
    await zigbee2mqtt.async_bridge()
    await zigbee2mqtt.async_device(KITCHEN, "Kitchen sensor", last_seen=last_seen)
    await zigbee2mqtt.async_state(
        "Kitchen sensor", temperature=21.5, linkquality=150, last_seen=value
    )

    found = await readers.async_read()

    signal = _signal(found, "00:15:8d:00:01:a2:b3:c4")
    assert signal.measured == measured
    assert signal.strength == MEDIUM


async def test_link_quality_off_everywhere_is_said_once(
    hass: HomeAssistant, readers: XrayLinks
) -> None:
    """Test a home without any link quality turned on reads as one thing to do."""
    zigbee2mqtt = Zigbee2Mqtt(hass)
    await zigbee2mqtt.async_bridge()
    for number, ieee in enumerate((KITCHEN, BEDROOM, ATTIC)):
        await zigbee2mqtt.async_device(ieee, f"Sensor {number}", link_quality=False)
        await zigbee2mqtt.async_state(f"Sensor {number}", linkquality=120)

    found = await readers.async_read()

    assert found.signals == ()
    assert [source.problem for source in found.sources] == [PROBLEM_LINK_QUALITY_OFF]


async def test_link_quality_off_for_some(
    hass: HomeAssistant, readers: XrayLinks
) -> None:
    """Test the devices with link quality off are left out, the rest read."""
    zigbee2mqtt = Zigbee2Mqtt(hass)
    await zigbee2mqtt.async_bridge()
    await zigbee2mqtt.async_device(KITCHEN, "Kitchen sensor")
    await zigbee2mqtt.async_device(BEDROOM, "Bedroom sensor", link_quality=False)
    await zigbee2mqtt.async_state("Kitchen sensor", linkquality=120)
    await zigbee2mqtt.async_state("Bedroom sensor", linkquality=120)

    found = await readers.async_read()

    assert [signal.node for signal in found.signals] == ["00:15:8d:00:01:a2:b3:c4"]
    assert [source.problem for source in found.sources] == [None]


async def test_no_value_is_no_signal(hass: HomeAssistant, readers: XrayLinks) -> None:
    """Test a device not heard since the start, or offline, has no signal."""
    zigbee2mqtt = Zigbee2Mqtt(hass)
    await zigbee2mqtt.async_bridge()
    await zigbee2mqtt.async_device(KITCHEN, "Kitchen sensor")
    await zigbee2mqtt.async_device(BEDROOM, "Bedroom sensor")
    await zigbee2mqtt.async_state("Bedroom sensor", linkquality=120)

    assert len((await readers.async_read()).signals) == 1

    # Zigbee2MQTT went offline: every entity of it is unavailable.
    async_fire_mqtt_message(hass, "zigbee2mqtt/bridge/state", '{"state":"offline"}')
    await hass.async_block_till_done()

    found = await readers.async_read()
    assert found.signals == ()
    assert [source.problem for source in found.sources] == [None]


async def test_a_broker_without_zigbee2mqtt_is_no_network(
    hass: HomeAssistant, readers: XrayLinks
) -> None:
    """Test MQTT devices of anything else make no Zigbee network to read."""
    async_fire_mqtt_message(
        hass,
        "homeassistant/sensor/tasmota_A1B2C3/rssi/config",
        json.dumps(
            {
                "device": {
                    "identifiers": ["A1B2C3"],
                    "name": "Garage plug",
                    "manufacturer": "Tasmota",
                },
                "name": "RSSI",
                "state_topic": "tele/garage/STATE",
                "unique_id": "A1B2C3_rssi",
                "value_template": "{{ value_json.Wifi.RSSI }}",
            }
        ),
    )
    await hass.async_block_till_done()

    found = await readers.async_read()

    assert found == Links((), (), ())


async def test_a_device_of_the_broker_is_no_device_of_zigbee2mqtt(
    hass: HomeAssistant,
) -> None:
    """Test only what hangs on a bridge is of Zigbee2MQTT, not all on the broker.

    A Tasmota plug shares the broker's entry with Zigbee2MQTT, never its
    network.
    """
    zigbee2mqtt = Zigbee2Mqtt(hass)
    bridge = await zigbee2mqtt.async_bridge()
    kitchen = await zigbee2mqtt.async_device(KITCHEN, "Kitchen sensor")
    async_fire_mqtt_message(
        hass,
        "homeassistant/sensor/tasmota_A1B2C3/rssi/config",
        json.dumps(
            {
                "device": {
                    "identifiers": ["A1B2C3"],
                    "name": "Garage plug",
                    "manufacturer": "Tasmota",
                },
                "name": "RSSI",
                "state_topic": "tele/garage/STATE",
                "unique_id": "A1B2C3_rssi",
            }
        ),
    )
    await hass.async_block_till_done()
    registry = dr.async_get(hass)
    (entry,) = hass.config_entries.async_entries("mqtt")
    plug = zigbee2mqtt.device_id("A1B2C3")

    def is_of(device_id: str) -> bool:
        device = registry.async_get(device_id)
        assert device is not None
        return Zigbee2MqttLinks.has_device(hass, entry, device)

    assert is_of(kitchen)
    assert is_of(bridge)
    assert not is_of(plug)


async def test_a_removed_device_is_known_by_its_config_entry(
    hass: HomeAssistant,
) -> None:
    """Test the removal of a Zigbee2MQTT device is noticed, of another not.

    A removed device is no longer in the registry: what the event says of
    it is all there is. Removing the kitchen sensor also removes its link
    quality entity, which ticks on its own, so the check is asked directly.
    """
    zigbee2mqtt = Zigbee2Mqtt(hass)
    await zigbee2mqtt.async_bridge()
    kitchen = await zigbee2mqtt.async_device(KITCHEN, "Kitchen sensor")
    (entry,) = hass.config_entries.async_entries("mqtt")
    other_entry = MockConfigEntry(domain="other")
    other_entry.add_to_hass(hass)
    registry = dr.async_get(hass)
    # Says it is of Zigbee2MQTT, but not of this broker.
    stranger = registry.async_get_or_create(
        config_entry_id=other_entry.entry_id,
        identifiers={("mqtt", f"zigbee2mqtt_{BEDROOM}")},
    )
    removed: list[dr.EventDeviceRegistryUpdatedData] = []

    @callback
    def _removed(event: Event[dr.EventDeviceRegistryUpdatedData]) -> None:
        if event.data["action"] == "remove":
            removed.append(event.data)

    hass.bus.async_listen(dr.EVENT_DEVICE_REGISTRY_UPDATED, _removed)
    registry.async_remove_device(kitchen)
    registry.async_remove_device(stranger.id)
    await hass.async_block_till_done()

    reader = Zigbee2MqttLinks(hass, entry, lambda: None)
    is_change = reader._is_zigbee2mqtt_device_change  # noqa: SLF001 # pylint: disable=protected-access
    assert [is_change(data) for data in removed] == [True, False]


async def test_only_what_hangs_on_a_bridge(
    hass: HomeAssistant, readers: XrayLinks
) -> None:
    """Test a device named like Zigbee2MQTT's, on no bridge of it, is not read."""
    zigbee2mqtt = Zigbee2Mqtt(hass)
    await zigbee2mqtt.async_bridge()
    kitchen = await zigbee2mqtt.async_device(KITCHEN, "Kitchen sensor")
    await zigbee2mqtt.async_device(BEDROOM, "Bedroom sensor", on_bridge=False)
    await zigbee2mqtt.async_state("Kitchen sensor", linkquality=230)
    await zigbee2mqtt.async_state("Bedroom sensor", linkquality=230)

    found = await readers.async_read()

    assert [signal.device for signal in found.signals] == [kitchen]


async def test_a_broker_not_loaded_without_zigbee2mqtt(
    hass: HomeAssistant, readers: XrayLinks
) -> None:
    """Test a broker not loaded, that never had Zigbee2MQTT, is no network."""
    async_fire_mqtt_message(
        hass,
        "homeassistant/sensor/tasmota_A1B2C3/rssi/config",
        json.dumps(
            {
                "device": {"identifiers": ["A1B2C3"], "name": "Garage plug"},
                "name": "RSSI",
                "state_topic": "tele/garage/STATE",
                "unique_id": "A1B2C3_rssi",
            }
        ),
    )
    await hass.async_block_till_done()
    (entry,) = hass.config_entries.async_entries("mqtt")
    await hass.config_entries.async_unload(entry.entry_id)

    assert (await readers.async_read()).sources == ()


async def test_a_broker_not_loaded_with_zigbee2mqtt(
    hass: HomeAssistant, readers: XrayLinks
) -> None:
    """Test a broker not loaded, with a Zigbee2MQTT bridge on it, says so."""
    zigbee2mqtt = Zigbee2Mqtt(hass)
    await zigbee2mqtt.async_bridge()
    (entry,) = hass.config_entries.async_entries("mqtt")
    await hass.config_entries.async_unload(entry.entry_id)

    found = await readers.async_read()

    assert [(source.title, source.problem) for source in found.sources] == [
        ("Zigbee2MQTT", PROBLEM_NOT_LOADED)
    ]


async def test_two_zigbee2mqtt_on_one_broker(
    hass: HomeAssistant, readers: XrayLinks
) -> None:
    """Test two Zigbee2MQTT, by their base topics, keep their own devices."""
    downstairs = Zigbee2Mqtt(hass)
    upstairs = Zigbee2Mqtt(
        hass, base_topic="z2m_attic", coordinator="0x00124b0000000002"
    )
    await downstairs.async_bridge()
    await upstairs.async_bridge()
    kitchen = await downstairs.async_device(KITCHEN, "Kitchen sensor")
    attic = await upstairs.async_device(ATTIC, "Attic sensor")
    # The attic one has its link quality off: the kitchen's is no answer for it.
    entity_registry = er.async_get(hass)
    attic_link_quality = entity_registry.async_get_entity_id(
        "sensor", "mqtt", f"{ATTIC}_linkquality_z2m_attic"
    )
    assert attic_link_quality is not None
    entity_registry.async_update_entity(
        attic_link_quality, disabled_by=er.RegistryEntryDisabler.USER
    )
    await downstairs.async_state("Kitchen sensor", linkquality=230)
    await upstairs.async_state("Attic sensor", linkquality=10)

    found = await readers.async_read()

    assert [(signal.device, signal.value) for signal in found.signals] == [
        (kitchen, 230)
    ]
    assert attic != kitchen


async def test_zha_next_to_zigbee2mqtt(hass: HomeAssistant, readers: XrayLinks) -> None:
    """Test one address in ZHA and in Zigbee2MQTT stays two, never stitched."""
    zha = Zigbee(hass)
    shared = "00:15:8d:00:01:a2:b3:c4"
    zha_kitchen = zha.add(shared, 0x1A1A, "router", "Kitchen plug", lqi=90)
    zha.hears(COORDINATOR, shared, 90)
    zha.hears(shared, COORDINATOR, 90, kind="coordinator")
    zha.routes_home(shared, 0x0000)
    zigbee2mqtt = Zigbee2Mqtt(hass)
    await zigbee2mqtt.async_bridge()
    z2m_kitchen = await zigbee2mqtt.async_device(KITCHEN, "Kitchen sensor")
    await zigbee2mqtt.async_state("Kitchen sensor", linkquality=230)

    found = await readers.async_read()

    assert {
        (signal.source, signal.node, signal.device, signal.value)
        for signal in found.signals
    } == {("zha", shared, zha_kitchen, 90), ("mqtt", shared, z2m_kitchen, 230)}
    (mqtt_entry,) = hass.config_entries.async_entries("mqtt")
    assert {signal.source: signal.entry_id for signal in found.signals} == {
        "zha": zha.entry.entry_id,
        "mqtt": mqtt_entry.entry_id,
    }
    # The route is ZHA's own: Zigbee2MQTT's device has none, and adds none.
    assert [link.source for link in route_of(found.links, [zha_kitchen])] == ["zha"]
    assert route_of(found.links, [z2m_kitchen]) == []


async def test_reading_never_touches_the_broker(
    hass: HomeAssistant,
    mqtt_mock: MqttMockHAClient,
    mqtt_client_mock: MqttMockPahoClient,
) -> None:
    """Test following and reading publish nothing, and subscribe to nothing."""
    zigbee2mqtt = Zigbee2Mqtt(hass)
    await zigbee2mqtt.async_bridge()
    await zigbee2mqtt.async_device(KITCHEN, "Kitchen sensor", last_seen="ISO_8601")
    published = mqtt_mock.async_publish.call_count
    subscribed = mqtt_client_mock.subscribe.call_count
    unsubscribed = mqtt_client_mock.unsubscribe.call_count

    readers = XrayLinks(hass)
    readers.async_start()
    await zigbee2mqtt.async_state("Kitchen sensor", linkquality=230)
    await readers.async_read()
    readers.async_stop()
    await hass.async_block_till_done()

    assert mqtt_mock.async_publish.call_count == published
    assert mqtt_client_mock.subscribe.call_count == subscribed
    assert mqtt_client_mock.unsubscribe.call_count == unsubscribed


async def test_ticks_on_a_new_word_not_a_new_number(
    hass: HomeAssistant,
    readers: XrayLinks,  # noqa: ARG001 # pylint: disable=unused-argument
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a signal getting another word ticks, a number that wobbles does not.

    Also for link quality turned on after X-ray started following.
    """
    ticks: list[set[str]] = []
    listen(hass, SIGNAL_XRAY_LINKS_CHANGED, ticks.append)
    zigbee2mqtt = Zigbee2Mqtt(hass)
    await zigbee2mqtt.async_bridge()
    kitchen = await zigbee2mqtt.async_device(KITCHEN, "Kitchen sensor")

    async def settle() -> None:
        freezer.tick(_PAST_COMPARE)
        async_fire_time_changed(hass)
        await hass.async_block_till_done()

    await zigbee2mqtt.async_state("Kitchen sensor", linkquality=230)
    await settle()
    ticks.clear()

    # Strong at 230, strong at 228.
    await zigbee2mqtt.async_state("Kitchen sensor", linkquality=228)
    await settle()
    assert not ticks

    # Weak at 40.
    await zigbee2mqtt.async_state("Kitchen sensor", linkquality=40)
    await settle()
    assert ticks == [{kitchen}]


async def test_follows_link_quality_turned_on_later(
    hass: HomeAssistant,
    readers: XrayLinks,  # noqa: ARG001 # pylint: disable=unused-argument
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a device that got link quality later ticks with its first word."""
    ticks: list[set[str]] = []
    listen(hass, SIGNAL_XRAY_LINKS_CHANGED, ticks.append)
    zigbee2mqtt = Zigbee2Mqtt(hass)
    await zigbee2mqtt.async_bridge()
    # Announced after X-ray started following.
    kitchen = await zigbee2mqtt.async_device(KITCHEN, "Kitchen sensor")
    freezer.tick(_PAST_COMPARE)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()
    ticks.clear()

    await zigbee2mqtt.async_state("Kitchen sensor", linkquality=230)
    freezer.tick(_PAST_COMPARE)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()

    assert ticks == [{kitchen}]


async def test_ticks_when_link_quality_is_turned_off(
    hass: HomeAssistant,
    readers: XrayLinks,  # noqa: ARG001 # pylint: disable=unused-argument
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a signal that goes, as its link quality is turned off, ticks."""
    ticks: list[set[str]] = []
    listen(hass, SIGNAL_XRAY_LINKS_CHANGED, ticks.append)
    zigbee2mqtt = Zigbee2Mqtt(hass)
    await zigbee2mqtt.async_bridge()
    kitchen = await zigbee2mqtt.async_device(KITCHEN, "Kitchen sensor")
    await zigbee2mqtt.async_state("Kitchen sensor", linkquality=230)

    async def settle() -> None:
        freezer.tick(_PAST_COMPARE)
        async_fire_time_changed(hass)
        await hass.async_block_till_done()

    await settle()
    ticks.clear()

    entity_registry = er.async_get(hass)
    link_quality = entity_registry.async_get_entity_id(
        "sensor", "mqtt", f"{KITCHEN}_linkquality_zigbee2mqtt"
    )
    assert link_quality is not None
    entity_registry.async_update_entity(
        link_quality, disabled_by=er.RegistryEntryDisabler.USER
    )
    await hass.async_block_till_done()
    await settle()

    assert ticks == [{kitchen}]


async def test_follows_zigbee2mqtt_installed_later(
    hass: HomeAssistant,
    readers: XrayLinks,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a broker with no Zigbee2MQTT at the start ticks once one comes."""
    ticks: list[set[str]] = []
    listen(hass, SIGNAL_XRAY_LINKS_CHANGED, ticks.append)

    async def settle() -> None:
        freezer.tick(_PAST_COMPARE)
        async_fire_time_changed(hass)
        await hass.async_block_till_done()

    await settle()
    assert (await readers.async_read()).sources == ()

    zigbee2mqtt = Zigbee2Mqtt(hass)
    await zigbee2mqtt.async_bridge()
    kitchen = await zigbee2mqtt.async_device(KITCHEN, "Kitchen sensor")
    await settle()
    await zigbee2mqtt.async_state("Kitchen sensor", linkquality=230)
    await settle()

    # Zigbee2MQTT came, a network now: that alone. Then the device with its
    # first word, once.
    assert ticks == [set(), {kitchen}]
    assert [signal.device for signal in (await readers.async_read()).signals] == [
        kitchen
    ]


async def test_zigbee2mqtt_installed_later_with_link_quality_off(
    hass: HomeAssistant,
    readers: XrayLinks,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test Zigbee2MQTT coming with its link quality off ticks, for its problem."""
    ticks: list[set[str]] = []
    listen(hass, SIGNAL_XRAY_LINKS_CHANGED, ticks.append)

    async def settle() -> None:
        freezer.tick(_PAST_COMPARE)
        async_fire_time_changed(hass)
        await hass.async_block_till_done()

    await settle()

    zigbee2mqtt = Zigbee2Mqtt(hass)
    await zigbee2mqtt.async_bridge()
    await zigbee2mqtt.async_device(KITCHEN, "Kitchen sensor", link_quality=False)
    await settle()

    assert ticks == [set()]
    assert [source.problem for source in (await readers.async_read()).sources] == [
        PROBLEM_LINK_QUALITY_OFF
    ]


@pytest.mark.parametrize(
    ("path", "premise"),
    [
        # A device of discovery gets its identifiers as they came, and its
        # bridge by `via_device`.
        (
            ("mqtt", "entity.py"),
            "identifiers={(DOMAIN, id_) for id_ in specifications[CONF_IDENTIFIERS]},\n",
        ),
        (("mqtt", "entity.py"), "info.via_device_id = via_device_id\n"),
        # A state is written only when it changed: why its time is no age.
        (
            ("mqtt", "entity.py"),
            "if attributes is not None and self._attrs_have_changed(attrs_snapshot):\n",
        ),
    ],
)
def test_home_assistant_keeps_them_where_spook_reads(
    path: tuple[str, str], premise: str
) -> None:
    """Test the installed Home Assistant still has what the reader rests on."""
    assert premise in _COMPONENTS.joinpath(*path).read_text()
