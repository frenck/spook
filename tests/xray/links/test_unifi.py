"""Tests for which access point or switch port a device is on, by UniFi, in X-ray.

The site is plain objects in the shape `aiounifi` gives: see `xray_unifi.py`.
"""

# pylint: disable=redefined-outer-name
from __future__ import annotations

from datetime import timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import TYPE_CHECKING

from homeassistant import const as ha_const
from homeassistant.config_entries import ConfigEntryState
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers.dispatcher import async_dispatcher_send
from pytest_homeassistant.common import MockConfigEntry, async_fire_time_changed
import pytest

from custom_components.spook.xray.links import (
    SIGNAL_XRAY_LINKS_CHANGED,
    XrayLinks,
    async_setup_xray_links,
)
from custom_components.spook.xray.links.link import (
    KNOWN_CLIENT_TABLE,
    MEDIUM,
    PROBLEM_COULD_NOT_READ,
    PROBLEM_HUB_UNREACHABLE,
    PROBLEM_NOT_LOADED,
    CouldNotReadError,
    PROTOCOL_WIFI,
    PROTOCOL_WIRED,
    STRONG,
    Link,
    Links,
    Unnamed,
)
from custom_components.spook.xray.links.unifi import UnifiLinks
from tests.dispatcher_helpers import listen
from tests.xray.links.xray_unifi import (
    GARDEN_AP,
    GATEWAY,
    HALLWAY_AP,
    LAPTOP,
    OTHER_PHONE,
    PHONE,
    PHONE_NAMES,
    PRINTER,
    SWITCH,
    THIRD_PHONE,
    Unifi,
    client,
    office,
)

if TYPE_CHECKING:
    from collections.abc import AsyncIterator

    from freezegun.api import FrozenDateTimeFactory

    from homeassistant.core import HomeAssistant

_COMPONENTS = Path(ha_const.__file__).parent / "components"
# Longer than X-ray waits to compare after a change.
_PAST_COMPARE = timedelta(seconds=31)


@pytest.fixture
async def readers(hass: HomeAssistant) -> AsyncIterator[XrayLinks]:
    """Follow the links of every network, and stop after."""
    readers = XrayLinks(hass)
    readers.async_start()
    yield readers
    readers.async_stop()
    for entry in hass.config_entries.async_entries("unifi"):
        entry.mock_state(hass, ConfigEntryState.NOT_LOADED)


def _link(found: Links, from_node: str) -> Link:
    """Return the one link from a node."""
    (link,) = (link for link in found.links if link.from_node == from_node)
    return link


async def test_a_client_on_an_access_point(
    hass: HomeAssistant, readers: XrayLinks
) -> None:
    """Test a Wi-Fi client is on its access point, as well as it hears it.

    Never to Home Assistant: it is on this network itself.
    """
    unifi = Unifi(hass)

    found = await readers.async_read()

    link = _link(found, LAPTOP)
    assert (link.protocol, link.from_device, link.to_device, link.to_node) == (
        PROTOCOL_WIFI,
        unifi.devices[LAPTOP],
        unifi.devices[HALLWAY_AP],
        HALLWAY_AP,
    )
    assert (link.strength, link.value, link.unit, link.heard_by) == (
        STRONG,
        -55,
        "dBm",
        "to",
    )
    assert link.uses
    assert link.known_from == KNOWN_CLIENT_TABLE
    assert link.measured.exact
    assert not any(each.to_home for each in found.links)
    assert [source.protocol for source in found.sources] == [PROTOCOL_WIFI]
    assert [source.problem for source in found.sources] == [None]


async def test_a_client_on_a_cable(hass: HomeAssistant, readers: XrayLinks) -> None:
    """Test a wired client is on a port of its switch, with no strength."""
    unifi = Unifi(hass)

    found = await readers.async_read()

    link = _link(found, PRINTER)
    assert (link.protocol, link.to_device, link.port) == (
        PROTOCOL_WIRED,
        unifi.devices[SWITCH],
        7,
    )
    assert (link.strength, link.value, link.unit, link.heard_by) == (
        None,
        None,
        None,
        None,
    )


async def test_what_each_device_hangs_on(
    hass: HomeAssistant, readers: XrayLinks
) -> None:
    """Test the uplinks: by cable on a port, or over the air without one.

    The gateway hangs on the internet: nothing of the site.
    """
    unifi = Unifi(hass)

    found = await readers.async_read()

    assert (
        _link(found, HALLWAY_AP).protocol,
        _link(found, HALLWAY_AP).to_device,
        _link(found, HALLWAY_AP).port,
    ) == (PROTOCOL_WIRED, unifi.devices[SWITCH], 1)
    assert (_link(found, SWITCH).to_device, _link(found, SWITCH).port) == (
        unifi.devices[GATEWAY],
        2,
    )
    garden = _link(found, GARDEN_AP)
    assert (garden.protocol, garden.to_device, garden.port, garden.strength) == (
        PROTOCOL_WIFI,
        unifi.devices[HALLWAY_AP],
        None,
        None,
    )
    assert not [link for link in found.links if link.from_node == GATEWAY]


async def test_clients_without_a_device_are_only_counted(
    hass: HomeAssistant, readers: XrayLinks
) -> None:
    """Test the phones are a count on their access point, and nothing more.

    Not their name, not their address: nothing of them leaves the reader.
    """
    unifi = Unifi(hass)

    found = await readers.async_read()

    assert found.unnamed == (
        Unnamed(
            protocol=PROTOCOL_WIFI,
            entry_id=unifi.entry.entry_id,
            node=HALLWAY_AP,
            device=unifi.devices[HALLWAY_AP],
            count=2,
        ),
    )
    said = str(found.as_dict())
    for secret in (PHONE, OTHER_PHONE, *PHONE_NAMES):
        assert secret not in said


async def test_a_client_with_its_tracker_off(
    hass: HomeAssistant, readers: XrayLinks
) -> None:
    """Test a client UniFi has no device for is the device another integration has.

    Like an ESPHome plug with UniFi's tracker for it off: the plug has the
    same MAC address as its connection.
    """
    Unifi(hass, registered=(PRINTER, HALLWAY_AP, SWITCH, GATEWAY, GARDEN_AP))
    esphome = MockConfigEntry(domain="esphome")
    esphome.add_to_hass(hass)
    plug = (
        dr.async_get(hass)
        .async_get_or_create(
            config_entry_id=esphome.entry_id,
            connections={(dr.CONNECTION_NETWORK_MAC, LAPTOP)},
            name="plug",
        )
        .id
    )

    found = await readers.async_read()

    assert _link(found, LAPTOP).from_device == plug
    # Still only the two phones: the plug is a device of Home Assistant.
    assert [each.count for each in found.unnamed] == [2]


async def test_an_access_point_without_a_device(
    hass: HomeAssistant, readers: XrayLinks
) -> None:
    """Test an access point Home Assistant has no device for goes by its name."""
    Unifi(hass, registered=(LAPTOP, SWITCH, GATEWAY))

    found = await readers.async_read()

    link = _link(found, LAPTOP)
    assert (link.to_device, link.to_name) == (None, "Hallway AP")
    uplink = _link(found, HALLWAY_AP)
    assert (uplink.from_device, uplink.from_name) == (None, "Hallway AP")


async def test_a_client_gone_for_longer_than_the_detection_time(
    hass: HomeAssistant, readers: XrayLinks
) -> None:
    """Test a client not seen within the detection time is gone, like its tracker."""
    clients, unifi_devices = office()
    clients[0] = client(
        LAPTOP, access_point=HALLWAY_AP, signal=-75, seen=timedelta(minutes=10)
    )
    Unifi(hass, clients=clients, unifi_devices=unifi_devices)

    found = await readers.async_read()

    assert not [link for link in found.links if link.from_node == LAPTOP]


@pytest.mark.parametrize(("ignore", "wired"), [(False, False), (True, True)])
async def test_the_wired_bug(
    hass: HomeAssistant, readers: XrayLinks, *, ignore: bool, wired: bool
) -> None:
    """Test a wireless client that says it is wired is left out, unless ignored.

    That is UniFi's wired bug: nobody can tell where it is.
    """
    Unifi(hass, wireless={PRINTER}, ignore_wired_bug=ignore)

    found = await readers.async_read()

    assert bool([link for link in found.links if link.from_node == PRINTER]) is wired


async def test_a_medium_signal(hass: HomeAssistant, readers: XrayLinks) -> None:
    """Test the words for dBm are Matter's: -70 and below is no longer strong."""
    clients, unifi_devices = office()
    clients[0] = client(LAPTOP, access_point=HALLWAY_AP, signal=-75)
    Unifi(hass, clients=clients, unifi_devices=unifi_devices)

    found = await readers.async_read()

    assert _link(found, LAPTOP).strength == MEDIUM


async def test_a_controller_that_cannot_be_reached(
    hass: HomeAssistant, readers: XrayLinks
) -> None:
    """Test a hub that lost its controller says so, never what it held before."""
    unifi = Unifi(hass)
    unifi.hub.available = False

    found = await readers.async_read()

    assert found.links == ()
    assert [source.problem for source in found.sources] == [PROBLEM_HUB_UNREACHABLE]


@pytest.mark.parametrize(
    "broken",
    [
        None,
        SimpleNamespace(),
        SimpleNamespace(available=True),
        SimpleNamespace(available=True, api=SimpleNamespace()),
        SimpleNamespace(
            available=True,
            api=SimpleNamespace(clients=object(), devices=object()),
        ),
    ],
)
async def test_what_it_cannot_read(
    hass: HomeAssistant, readers: XrayLinks, broken: object
) -> None:
    """Test a hub that is not where Spook reads it says so, never more."""
    unifi = Unifi(hass)
    unifi.entry.runtime_data = broken

    found = await readers.async_read()

    assert found.links == ()
    assert [source.problem for source in found.sources] == [PROBLEM_COULD_NOT_READ]


@pytest.mark.parametrize(
    "moved",
    ["mac", "last_seen", "is_wired", "raw", "access_point_mac"],
)
async def test_a_client_of_another_shape(
    hass: HomeAssistant, readers: XrayLinks, moved: str
) -> None:
    """Test a client without an attribute the reader reads makes it unread."""
    unifi = Unifi(hass)
    delattr(unifi.clients.items[LAPTOP], moved)

    found = await readers.async_read()

    assert found.links == ()
    assert [source.problem for source in found.sources] == [PROBLEM_COULD_NOT_READ]


@pytest.mark.parametrize("moved", ["mac", "state", "raw"])
async def test_a_unifi_device_of_another_shape(
    hass: HomeAssistant, readers: XrayLinks, moved: str
) -> None:
    """Test a UniFi device without an attribute the reader reads makes it unread."""
    unifi = Unifi(hass)
    delattr(unifi.unifi_devices.items[SWITCH], moved)

    found = await readers.async_read()

    assert found.links == ()
    assert [source.problem for source in found.sources] == [PROBLEM_COULD_NOT_READ]


async def test_not_loaded(hass: HomeAssistant, readers: XrayLinks) -> None:
    """Test a site set up, but not loaded, says so."""
    unifi = Unifi(hass)
    unifi.entry.mock_state(hass, ConfigEntryState.NOT_LOADED)

    found = await readers.async_read()

    assert found.links == ()
    assert [source.problem for source in found.sources] == [PROBLEM_NOT_LOADED]


async def test_clients_without_a_device_of_another_network(
    hass: HomeAssistant, readers: XrayLinks
) -> None:
    """Test asking for cable only still names the site, for a count of cable only.

    A phone plugged in the switch Home Assistant has no device for: that is
    something the site said of cable, so it is a source of cable.
    """
    clients = [client(PHONE, switch=SWITCH, port=4, name=PHONE_NAMES[0])]
    unifi = Unifi(hass, clients=clients, unifi_devices=[])

    found = await readers.async_read(PROTOCOL_WIRED)

    assert found.links == ()
    assert [each.count for each in found.unnamed] == [1]
    assert [source.entry_id for source in found.sources] == [unifi.entry.entry_id]


async def test_a_handler_that_moved_leaves_nothing_listening(
    hass: HomeAssistant,
) -> None:
    """Test a reader that heard clients, but found no devices to hear, stops it all."""
    unifi = Unifi(hass)
    unifi.hub.api.devices = object()
    reader = UnifiLinks(hass, unifi.entry, lambda: None)

    with pytest.raises(CouldNotReadError):
        reader.async_start()
    reader.async_stop()

    assert not unifi.clients.listeners
    unifi.entry.mock_state(hass, ConfigEntryState.NOT_LOADED)


async def test_ticks_on_a_count_a_port_or_a_cable_not_a_number(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a phone that joins, a cable moved to another port, or a cable now, ticks.

    A signal that wobbles does not: the same word, another number.
    """
    ticks: list[set[str]] = []
    listen(hass, SIGNAL_XRAY_LINKS_CHANGED, ticks.append)
    unifi = Unifi(hass)
    stop = await async_setup_xray_links(hass)

    async def settle() -> None:
        freezer.tick(_PAST_COMPARE)
        async_fire_time_changed(hass)
        await hass.async_block_till_done()

    await settle()
    assert not ticks

    # Strong at -55, strong at -56.
    unifi.clients.items[LAPTOP].raw["signal"] = -56
    unifi.clients.changed(LAPTOP)
    await settle()
    assert not ticks

    # A third phone on the hallway access point: only its count changes.
    unifi.clients.items[THIRD_PHONE] = client(THIRD_PHONE, access_point=HALLWAY_AP)
    unifi.clients.changed(THIRD_PHONE)
    await settle()
    assert ticks == [{unifi.devices[HALLWAY_AP]}]

    # The printer plugged in port 8 of the same switch.
    unifi.clients.items[PRINTER] = client(PRINTER, switch=SWITCH, port=8)
    unifi.clients.changed(PRINTER)
    await settle()
    assert ticks[1:] == [{unifi.devices[PRINTER], unifi.devices[SWITCH]}]

    # The garden access point on a cable now, to the same access point, and
    # without a port it says: only how it hangs on changed.
    unifi.unifi_devices.items[GARDEN_AP].raw["uplink"] = {
        "type": "wire",
        "uplink_mac": HALLWAY_AP,
        "up": True,
    }
    unifi.unifi_devices.changed(GARDEN_AP)
    await settle()
    assert ticks[2:] == [{unifi.devices[GARDEN_AP], unifi.devices[HALLWAY_AP]}]
    stop()
    for entry in hass.config_entries.async_entries("unifi"):
        entry.mock_state(hass, ConfigEntryState.NOT_LOADED)


async def test_hears_changes_and_stops_listening(hass: HomeAssistant) -> None:
    """Test a reader hears clients and devices change, and stops when told."""
    unifi = Unifi(hass)
    heard: list[None] = []
    reader = UnifiLinks(hass, unifi.entry, lambda: heard.append(None))
    reader.async_start()

    unifi.clients.changed(LAPTOP)
    unifi.unifi_devices.changed(SWITCH)
    assert heard == [None, None]

    # The controller went away: its tables stop changing, the hub says so.
    unifi.hub.available = False
    async_dispatcher_send(hass, unifi.hub.signal_reachable)
    assert heard == [None, None, None]

    reader.async_stop()
    assert not unifi.clients.listeners
    assert not unifi.unifi_devices.listeners
    unifi.clients.changed(LAPTOP)
    async_dispatcher_send(hass, unifi.hub.signal_reachable)
    assert heard == [None, None, None]
    unifi.entry.mock_state(hass, ConfigEntryState.NOT_LOADED)


@pytest.mark.parametrize(
    ("path", "premise"),
    [
        # Where Home Assistant keeps the hub, and the hub its API.
        (("unifi", "__init__.py"), "type UnifiConfigEntry = ConfigEntry[UnifiHub]\n"),
        (("unifi", "hub", "hub.py"), "        self.api = api\n"),
        (("unifi", "hub", "hub.py"), "    def available(self) -> bool:\n"),
        # When the controller comes or goes, the hub says so on this signal.
        (("unifi", "hub", "hub.py"), "    def signal_reachable(self) -> str:\n"),
        # When its trackers call a client connected, mirrored by the reader.
        (
            ("unifi", "device_tracker.py"),
            (
                "    if hub.entity_loader.wireless_clients.is_wireless(client)"
                " and client.is_wired:\n"
            ),
        ),
        (("unifi", "hub", "config.py"), "    option_ignore_wired_bug: bool\n"),
        # The client table and the uplink, read the way its sensors read them.
        (
            ("unifi", "sensor.py"),
            "                    and client.access_point_mac == device.mac\n",
        ),
        (
            ("unifi", "sensor.py"),
            '    uplink = cast(TypedDeviceUplink | None, device.raw.get("uplink"))\n',
        ),
        # How it registers a client and a device: by the MAC as a connection.
        (
            ("unifi", "entity.py"),
            "        connections={(CONNECTION_NETWORK_MAC, device.mac)},\n",
        ),
    ],
)
def test_home_assistant_keeps_it_where_spook_reads(
    path: tuple[str, ...], premise: str
) -> None:
    """Test the installed Home Assistant still has what the reader rests on."""
    assert premise in _COMPONENTS.joinpath(*path).read_text()


def test_home_assistant_calls_a_client_connected_by_when_it_was_seen() -> None:
    """Test it still holds a client against the detection time of the hub.

    Its trackers did so up to 2026.12, its sensors do since 2027.1.
    """
    assert any(
        "        > hub.config.option_detection_time\n"
        in _COMPONENTS.joinpath("unifi", module).read_text()
        for module in ("device_tracker.py", "sensor.py")
    )
