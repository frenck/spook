"""Tests for X-ray's real links on the wire: the links command, and the focus."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from homeassistant.config_entries import ConfigEntryState
from homeassistant.helpers import area_registry as ar, device_registry as dr
import pytest
from pytest_homeassistant.common import MockConfigEntry

from custom_components.spook import xray_links
from custom_components.spook.xray_links.link import (
    PROBLEM_LINK_QUALITY_OFF,
    CouldNotReadError,
    Found,
    LinkReader,
)
from tests.bare_spook_helpers import bare_spook
from tests.test_xray_links import BEDROOM_SENSOR, HALLWAY_PLUG, STRANGER, House
from tests.xray_zigbee import Zigbee

if TYPE_CHECKING:
    from collections.abc import Iterator

    from pytest_homeassistant.typing import MockHAClientWebSocket, WebSocketGenerator

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

LINKS = "spook/xray/links"
FOCUS = "spook/xray/focus"


@pytest.fixture(name="set_up_spook")
def fixture_set_up_spook(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    skip_dependency_setup: None,
) -> Any:
    """Return what sets Spook up, without its repairs, actions and platforms."""
    _ = skip_dependency_setup
    return bare_spook(hass, monkeypatch)


@pytest.fixture(autouse=True)
def fixture_unloaded_at_the_end(hass: HomeAssistant) -> Iterator[None]:
    """Leave the stand-in network not loaded, once the test is done."""
    yield
    for entry in hass.config_entries.async_entries():
        if entry.domain in ("zha", "broken", "shared"):
            entry.mock_state(hass, ConfigEntryState.NOT_LOADED)


async def _call(client: MockHAClientWebSocket, **message: Any) -> dict[str, Any]:
    """Send a command, and return its response."""
    await client.send_json_auto_id(message)
    return await client.receive_json()


async def test_the_links_of_the_home(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test the links command answers every link, signal and network read."""
    await set_up_spook()
    house = House(hass)
    client = await hass_ws_client(hass)

    response = await _call(client, type=LINKS)

    assert response["success"], response
    result = response["result"]
    assert result["sources"] == [
        {
            "protocol": "zigbee",
            "integration": "zha",
            "entry_id": house.zigbee.entry.entry_id,
            "title": "Zigbee",
            "problem": None,
        }
    ]
    first = result["links"][0]
    assert set(first) == {
        "from",
        "to",
        "from_node",
        "to_node",
        "protocol",
        "source",
        "entry_id",
        "uses",
        "known_from",
        "strength",
        "value",
        "unit",
        "heard_by",
        "measured",
        "to_home",
        "sleeps",
        "from_name",
        "to_name",
        "route_for",
    }
    # Zigbee nodes share their next hops: no route is anyone's own.
    assert {link["route_for"] for link in result["links"]} == {None}
    assert {link["from_node"] for link in result["links"]} == {
        BEDROOM_SENSOR,
        HALLWAY_PLUG,
        "00:12:4b:00:00:00:00:0a",
        STRANGER,
    }
    assert [signal["device"] for signal in result["signals"]] == [house.sensor]

    response = await _call(client, type=LINKS, protocol="zwave")
    assert response["result"] == {"links": [], "signals": [], "sources": []}

    response = await _call(client, type=LINKS, protocol="smoke signals")
    assert not response["success"]


async def test_the_real_route_in_focus(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test the focus has the real route next to the registry's way home.

    The registry hangs the sensor on the coordinator. Over the air it goes
    over two plugs, in other rooms: the page needs to name both.
    """
    await set_up_spook()
    house = House(hass)
    areas = ar.async_get(hass)
    devices = dr.async_get(hass)
    for device_id, room in (
        (house.sensor, "Bedroom"),
        (house.hallway, "Hallway"),
        (house.kitchen, "Kitchen"),
    ):
        devices.async_update_device(
            device_id or "", area_id=areas.async_create(room).id
        )
    devices.async_update_device(house.sensor or "", via_device_id=house.coordinator)
    client = await hass_ws_client(hass)

    response = await _call(client, type=FOCUS, device_id=house.sensor)

    assert response["success"], response
    focus = response["result"]
    assert [step["to"] for step in focus["way_home"]] == [house.coordinator]
    assert [(hop["from"], hop["to"]) for hop in focus["route"]] == [
        (house.sensor, house.hallway),
        (house.hallway, house.kitchen),
        (house.kitchen, house.coordinator),
    ]
    assert [hop["strength"] for hop in focus["route"]] == ["weak", "medium", "strong"]
    assert focus["route_known"] is True
    assert [(link["from"], link["to"]) for link in focus["links"]] == [
        (house.sensor, house.hallway)
    ]
    assert {
        device_id: other["area"] is not None
        for device_id, other in focus["others"].items()
    } == {house.coordinator: False, house.hallway: True, house.kitchen: True}


async def test_the_networks_read_for_the_focus(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test the focus says which of the device's networks X-ray read.

    The sensor is in one Zigbee network, read fine. A device of an
    integration X-ray reads no network of has none: no route to look for.
    """
    await set_up_spook()
    house = House(hass)
    hue = MockConfigEntry(domain="hue", title="Hue")
    hue.add_to_hass(hass)
    lamp = dr.async_get(hass).async_get_or_create(
        config_entry_id=hue.entry_id, identifiers={("hue", "lamp")}, name="Lamp"
    )
    client = await hass_ws_client(hass)

    response = await _call(client, type=FOCUS, device_id=house.sensor)
    assert response["result"]["route_sources"] == [
        {
            "protocol": "zigbee",
            "integration": "zha",
            "entry_id": house.zigbee.entry.entry_id,
            "title": "Zigbee",
            "problem": None,
        }
    ]

    response = await _call(client, type=FOCUS, device_id=lamp.id)
    assert response["result"]["route_sources"] == []
    assert response["result"]["route"] == []
    assert response["result"]["route_known"] is False


async def test_the_networks_of_the_focus_not_loaded(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test a network set up but not loaded says so in the focus."""
    await set_up_spook()
    zigbee = Zigbee(hass, loaded=False)
    client = await hass_ws_client(hass)

    response = await _call(client, type=FOCUS, device_id=zigbee.coordinator)

    assert response["success"], response
    assert [source["problem"] for source in response["result"]["route_sources"]] == [
        "not_loaded"
    ]
    assert response["result"]["route"] == []


async def test_the_networks_of_the_focus_unreadable(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test a reader that fails says it could not read, for that device only."""

    class Broken(LinkReader):
        """A network whose integration changed under Spook."""

        domain = "broken"
        protocol = "zwave"

        @override
        async def async_read(self) -> Found:
            """Fail to read."""
            msg = "read"
            raise AttributeError(msg)

    monkeypatch.setitem(xray_links.READERS, "broken", Broken)
    house = House(hass)
    broken = MockConfigEntry(domain="broken", title="Broken")
    broken.add_to_hass(hass)
    broken.mock_state(hass, ConfigEntryState.LOADED)
    lock = dr.async_get(hass).async_get_or_create(
        config_entry_id=broken.entry_id, identifiers={("broken", "lock")}, name="Lock"
    )
    await set_up_spook()
    client = await hass_ws_client(hass)

    response = await _call(client, type=FOCUS, device_id=lock.id)
    assert response["result"]["route_sources"] == [
        {
            "protocol": "zwave",
            "integration": "broken",
            "entry_id": broken.entry_id,
            "title": "Broken",
            "problem": "could_not_read",
        }
    ]

    response = await _call(client, type=FOCUS, device_id=house.sensor)
    assert [
        source["integration"] for source in response["result"]["route_sources"]
    ] == ["zha"]


async def test_the_networks_of_the_focus_share_an_entry(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test a device on a network's entry, but not in its network, gets none.

    Like a Tasmota plug on the MQTT broker Zigbee2MQTT talks over: one
    entry, two networks. Not even the problem of the other one.
    """

    class Shared(LinkReader):
        """A network on an entry that holds other devices too."""

        domain = "shared"
        protocol = "zigbee"

        @override
        @classmethod
        def has_device(
            cls, hass: HomeAssistant, entry: ConfigEntry, device: dr.DeviceEntry
        ) -> bool:
            """Return whether the device is a sensor of this network."""
            return device.name == "Sensor"

        @override
        async def async_read(self) -> Found:
            """Fail to read, the way a network with a problem does."""
            raise CouldNotReadError(PROBLEM_LINK_QUALITY_OFF)

    monkeypatch.setitem(xray_links.READERS, "shared", Shared)
    shared = MockConfigEntry(domain="shared", title="Broker")
    shared.add_to_hass(hass)
    shared.mock_state(hass, ConfigEntryState.LOADED)
    registry = dr.async_get(hass)
    sensor = registry.async_get_or_create(
        config_entry_id=shared.entry_id, identifiers={("shared", "s")}, name="Sensor"
    )
    plug = registry.async_get_or_create(
        config_entry_id=shared.entry_id, identifiers={("shared", "p")}, name="Plug"
    )
    await set_up_spook()
    client = await hass_ws_client(hass)

    response = await _call(client, type=FOCUS, device_id=sensor.id)
    assert [source["problem"] for source in response["result"]["route_sources"]] == [
        PROBLEM_LINK_QUALITY_OFF
    ]

    response = await _call(client, type=FOCUS, device_id=plug.id)
    assert response["result"]["route_sources"] == []
