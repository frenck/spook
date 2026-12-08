"""Tests for how Home Assistant reaches a device, and whether it is on this network."""

from __future__ import annotations

from types import SimpleNamespace
from typing import TYPE_CHECKING, Any

from homeassistant.const import CONF_HOST, CONF_URL
from homeassistant.helpers import device_registry as dr
import pytest
from pytest_homeassistant.common import MockConfigEntry

from custom_components.spook.xray_connections.reached import async_reached

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

MAC = (dr.CONNECTION_NETWORK_MAC, "aa:00:00:00:00:01")


def _model(hass: HomeAssistant, **overrides: dict[str, Any]) -> SimpleNamespace:
    """Return what the reading reads of X-ray's model: its devices."""
    devices = {}
    for device in dr.async_get(hass).devices:
        entry = hass.config_entries.async_get_entry(device.config_entry_id or "")
        devices[device.id] = SimpleNamespace(
            id=device.id,
            integration=entry.domain if entry else None,
            hub_id=device.via_device_id,
            part_of=None,
            service=device.entry_type is dr.DeviceEntryType.SERVICE,
        )
        for key, value in overrides.get(device.name or "", {}).items():
            setattr(devices[device.id], key, value)
    return SimpleNamespace(devices=devices)


def _device(
    hass: HomeAssistant, entry: MockConfigEntry, name: str, **kwargs: Any
) -> str:
    return (
        dr.async_get(hass)
        .async_get_or_create(
            config_entry_id=entry.entry_id,
            identifiers={(entry.domain, name)},
            name=name,
            **kwargs,
        )
        .id
    )


def _entry(hass: HomeAssistant, domain: str, **data: Any) -> MockConfigEntry:
    entry = MockConfigEntry(domain=domain, data=data)
    entry.add_to_hass(hass)
    return entry


async def test_a_cloud_vacuum_on_the_wifi(hass: HomeAssistant) -> None:
    """A vacuum of a cloud integration, with its MAC address: both facts.

    UniFi's tracker for it is on this network too, and says nothing of how
    Home Assistant reaches the vacuum: no `reached_over` of its own.
    """
    vacuum = _device(hass, _entry(hass, "ring"), "vacuum", connections={MAC})
    tracker = _device(hass, _entry(hass, "unifi"), "tracker", connections={MAC})

    reached = await async_reached(hass, _model(hass))

    assert reached.reached_over == {vacuum: "cloud"}
    assert reached.on_network == {vacuum, tracker}


async def test_a_cloud_service_at_a_public_address(hass: HomeAssistant) -> None:
    """An entry that talks to its maker's cloud by URL: no address of this network."""
    camera = _device(
        hass, _entry(hass, "ring", **{CONF_URL: "https://api.maker.example"}), "camera"
    )

    reached = await async_reached(hass, _model(hass))

    assert reached.reached_over == {camera: "cloud"}
    assert reached.on_network == set()


async def test_a_stick_on_usb_is_local_not_on_the_network(
    hass: HomeAssistant,
) -> None:
    """Local means without a cloud service: a stick on USB has no address."""
    stick = _device(hass, _entry(hass, "rfxtrx", device="/dev/ttyUSB0"), "stick")

    reached = await async_reached(hass, _model(hass))

    assert reached.reached_over == {stick: "local"}
    assert reached.on_network == set()


@pytest.mark.parametrize(
    ("data", "on_network"),
    [
        ({CONF_HOST: "192.168.1.5"}, True),
        ({CONF_HOST: "10.0.0.5:8080"}, True),
        ({CONF_HOST: "fe80::1"}, True),
        ({CONF_HOST: "[fe80::1]:8080"}, True),
        ({CONF_URL: "http://[fd00::5]:8123/"}, True),
        ({CONF_HOST: "plug.local"}, True),
        ({CONF_URL: "http://192.168.1.5/api"}, True),
        ({CONF_HOST: "93.184.215.14"}, False),
        ({CONF_HOST: "plug.example.com"}, False),
        ({CONF_URL: "ws://localhost:3000"}, False),
        ({CONF_HOST: "127.0.0.1"}, False),
    ],
)
async def test_the_address_of_an_entry_about_one_device(
    hass: HomeAssistant, data: dict[str, str], *, on_network: bool
) -> None:
    """A plug its entry talks to at an address of this network is on it.

    Not a public address, a name nobody says is local, or this machine.
    """
    plug = _device(hass, _entry(hass, "shelly", **data), "plug")

    reached = await async_reached(hass, _model(hass))

    assert (plug in reached.on_network) is on_network
    assert reached.reached_over == {plug: "local"}


async def test_a_broker_address_is_none_of_its_devices(hass: HomeAssistant) -> None:
    """A broker's entry has an address and many devices: that address is the broker's."""
    broker = _entry(hass, "mqtt", **{CONF_HOST: "192.168.1.2"})
    _device(hass, broker, "sensor")
    _device(hass, broker, "switch")

    reached = await async_reached(hass, _model(hass))

    assert reached.on_network == set()


@pytest.mark.parametrize(
    ("domain", "data"),
    [
        # A broker with one device on it: the broker's address all the same.
        ("mqtt", {CONF_HOST: "192.168.1.2"}),
        # The server a stick on USB hangs on, the only device of its entry.
        ("zwave_js", {CONF_URL: "ws://192.168.1.2:3000"}),
        ("matter", {CONF_URL: "ws://192.168.1.2:5580/ws"}),
    ],
)
async def test_a_server_address_is_not_its_only_device(
    hass: HomeAssistant, domain: str, data: dict[str, str]
) -> None:
    """Only an integration about one device keeps that device's address.

    A hub or a service keeps the address of what it talks to: a broker, or
    a server with a stick on USB. Its one device is not on that address.
    """
    _device(hass, _entry(hass, domain, **data), "controller")

    reached = await async_reached(hass, _model(hass))

    assert reached.on_network == set()


async def test_a_device_behind_a_hub_or_a_service_says_nothing(
    hass: HomeAssistant,
) -> None:
    """A lamp is reached through its hub, a service is no device on a network."""
    ring = _entry(hass, "ring")
    hub = _device(hass, ring, "hub")
    _device(hass, ring, "chime", via_device_id=hub, connections={MAC})
    _device(hass, ring, "account", entry_type=dr.DeviceEntryType.SERVICE)
    _device(hass, ring, "battery")

    reached = await async_reached(hass, _model(hass, battery={"part_of": hub}))

    assert reached.reached_over == {hub: "cloud"}
    assert reached.on_network == set()


async def test_an_integration_that_says_neither(hass: HomeAssistant) -> None:
    """No manifest Home Assistant can find, or a class that is no way: nothing."""
    _device(hass, _entry(hass, "not_an_integration"), "thing")
    _device(hass, _entry(hass, "bayesian"), "guess")

    assert (await async_reached(hass, _model(hass))).reached_over == {}
