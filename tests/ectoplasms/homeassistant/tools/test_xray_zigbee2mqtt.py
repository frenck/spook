"""Tests for Spook's X-ray tools on a Zigbee2MQTT network: signals, no route."""

# pylint: disable=redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING

import pytest

from custom_components.spook.xray.model import DATA_XRAY
from custom_components.spook.xray.links import async_setup_xray_links
from tests.xray.links.xray_zigbee2mqtt import Zigbee2Mqtt, async_unload_mqtt

if TYPE_CHECKING:
    from collections.abc import AsyncIterator

    from pytest_homeassistant.common import MockUser
    from pytest_homeassistant.typing import MqttMockHAClient, MqttMockPahoClient

    from homeassistant.core import HomeAssistant

    from .conftest import CallTool

WEAK_LINKS = "spook__xray_weak_links"
PATH = "spook__xray_path"


@pytest.fixture(autouse=True)
async def links(
    hass: HomeAssistant,
    mqtt_mock: MqttMockHAClient,  # noqa: ARG001 # pylint: disable=unused-argument
    mqtt_client_mock: MqttMockPahoClient,
) -> AsyncIterator[None]:
    """Set MQTT up, follow the links the way Spook does, and stop it all after."""
    stop = await async_setup_xray_links(hass)
    yield
    stop()
    if (xray := hass.data.get(DATA_XRAY)) is not None:
        xray.async_stop()
    await async_unload_mqtt(hass, mqtt_client_mock)


async def test_a_weak_signal_and_no_route(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a weakly heard device is a weak signal, with no route said to be fine."""
    zigbee2mqtt = Zigbee2Mqtt(hass)
    await zigbee2mqtt.async_bridge()
    sensor = await zigbee2mqtt.async_device(
        "0x00158d0001a2b3c4", "Shed sensor", last_seen="ISO_8601"
    )
    await zigbee2mqtt.async_device("0x00158d0001a2b3c5", "Kitchen sensor")
    await zigbee2mqtt.async_state(
        "Shed sensor", linkquality=18, last_seen="2026-12-04T10:00:00Z"
    )
    await zigbee2mqtt.async_state("Kitchen sensor", linkquality=230)

    weak = await call(WEAK_LINKS, hass_admin_user)

    assert not weak.error, weak.data
    assert weak.data["total"] == 0
    assert weak.data["links"] == []
    (signal,) = weak.data["weak_signals"]
    assert signal["device"]["id"] == sensor
    assert (signal["strength"], signal["value"], signal["unit"]) == ("weak", 18, "lqi")
    assert signal["measured"] == {"at": "2026-12-04T10:00:00+00:00", "exact": True}
    assert weak.data["networks"] == []
    assert weak.data["networks_read"] == ["Zigbee2MQTT"]

    path = await call(PATH, hass_admin_user, thing=sensor)

    assert not path.error, path.data
    # Only the last hop is known: no route, and not one said to be fine.
    assert path.data["route"] == []
    assert path.data["route_known"] is False


async def test_link_quality_off_is_said(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a home without link quality says what to turn on, once."""
    zigbee2mqtt = Zigbee2Mqtt(hass)
    await zigbee2mqtt.async_bridge()
    for number in range(3):
        await zigbee2mqtt.async_device(
            f"0x00158d0001a2b3c{number}", f"Sensor {number}", link_quality=False
        )

    weak = await call(WEAK_LINKS, hass_admin_user)

    assert not weak.error, weak.data
    (network,) = weak.data["networks"]
    assert (network["integration"], network["title"]) == ("mqtt", "Zigbee2MQTT")
    assert "Link quality" in network["problem"]
    assert "advanced.last_seen" in network["problem"]
    assert weak.data["networks_read"] == []
