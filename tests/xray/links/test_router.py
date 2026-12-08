"""Tests for who is on which access point by Omada, Mikrotik and FRITZ!Box, in X-ray.

What each keeps is plain objects in its shape: see `xray_routers.py`.
"""

# pylint: disable=redefined-outer-name
from __future__ import annotations

from datetime import timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import TYPE_CHECKING

from homeassistant import const as ha_const
from homeassistant.config_entries import ConfigEntryState
from homeassistant.helpers.dispatcher import (
    async_dispatcher_connect,
    async_dispatcher_send,
)
from pytest_homeassistant.common import async_fire_time_changed
import pytest

from custom_components.spook.xray.links import (
    SIGNAL_XRAY_LINKS_CHANGED,
    XrayLinks,
    async_setup_xray_links,
)
from custom_components.spook.xray.links.fritz import FritzLinks
from custom_components.spook.xray.links.link import (
    KNOWN_CLIENT_TABLE,
    PROBLEM_COULD_NOT_READ,
    PROBLEM_HUB_UNREACHABLE,
    PROTOCOL_WIFI,
    PROTOCOL_WIRED,
    STRONG,
    MEDIUM,
    Link,
    Links,
    UNKNOWN,
    Unnamed,
)
from custom_components.spook.xray.links.mikrotik import ROUTER_NODE, MikrotikLinks
from custom_components.spook.xray.links.omada import OmadaLinks
from custom_components.spook.xray.links.router import LOOK_AGAIN
from tests.xray.links.xray_routers import (
    ACCESS_POINT,
    BOX,
    LAPTOP,
    PHONE,
    PHONE_NAME,
    PRINTER,
    REPEATER,
    Fritz,
    Mikrotik,
    Omada,
    fritz_client,
    mikrotik_client,
    omada_client,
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
    for domain in ("tplink_omada", "mikrotik", "fritz"):
        for entry in hass.config_entries.async_entries(domain):
            entry.mock_state(hass, ConfigEntryState.NOT_LOADED)


def _link(found: Links, from_node: str) -> Link:
    """Return the one link from a node."""
    (link,) = (link for link in found.links if link.from_node == from_node)
    return link


def _problems(found: Links) -> list[str | None]:
    """Return the problem of every network read."""
    return [source.problem for source in found.sources]


# Omada.


async def test_omada_a_client_on_an_access_point(
    hass: HomeAssistant, readers: XrayLinks
) -> None:
    """Test a Wi-Fi client is on its access point, as well as it hears it."""
    omada = Omada(hass)

    found = await readers.async_read()

    link = _link(found, LAPTOP)
    assert (link.protocol, link.from_device, link.to_device, link.to_node) == (
        PROTOCOL_WIFI,
        omada.devices[LAPTOP],
        omada.devices[ACCESS_POINT],
        ACCESS_POINT,
    )
    assert (link.strength, link.value, link.unit, link.heard_by) == (
        STRONG,
        -55,
        "dBm",
        "to",
    )
    assert link.uses
    assert not link.to_home
    assert link.known_from == KNOWN_CLIENT_TABLE
    assert link.measured.exact
    assert _problems(found) == [None]


async def test_omada_clients_without_a_device_are_only_counted(
    hass: HomeAssistant, readers: XrayLinks
) -> None:
    """Test the phone is a count on its access point, and nothing more."""
    omada = Omada(hass)

    found = await readers.async_read()

    assert found.unnamed == (
        Unnamed(
            protocol=PROTOCOL_WIFI,
            entry_id=omada.entry.entry_id,
            node=ACCESS_POINT,
            device=omada.devices[ACCESS_POINT],
            count=1,
        ),
    )
    said = str(found.as_dict()).lower()
    assert PHONE not in said
    assert PHONE.replace(":", "-") not in said


async def test_omada_an_access_point_without_a_device(
    hass: HomeAssistant, readers: XrayLinks
) -> None:
    """Test an access point Home Assistant has no device for has the controller's name."""
    Omada(hass, registered=(LAPTOP,))

    found = await readers.async_read()

    link = _link(found, LAPTOP)
    assert (link.to_device, link.to_name) == (None, "Hall")


async def test_omada_what_the_controller_left_out(
    hass: HomeAssistant, readers: XrayLinks
) -> None:
    """Test a client without a strength is on its access point all the same.

    And one that left, as an older controller lists them, is on nothing.
    """
    Omada(
        hass,
        [omada_client(LAPTOP, rssi=None), omada_client(PRINTER, active=False)],
        registered=(LAPTOP, PRINTER, ACCESS_POINT),
    )

    found = await readers.async_read()

    link = _link(found, LAPTOP)
    assert (link.strength, link.value, link.heard_by) == (None, None, None)
    assert [each.from_node for each in found.links] == [LAPTOP]


async def test_omada_a_poll_that_failed(
    hass: HomeAssistant, readers: XrayLinks
) -> None:
    """Test a site whose last poll failed says so, never what it held before."""
    omada = Omada(hass)
    omada.clients.last_update_success = False

    found = await readers.async_read()

    assert found.links == ()
    assert _problems(found) == [PROBLEM_HUB_UNREACHABLE]


@pytest.mark.parametrize(
    "broken",
    [
        None,
        SimpleNamespace(),
        SimpleNamespace(
            clients_coordinator=SimpleNamespace(last_update_success=True, data=[])
        ),
    ],
)
async def test_omada_what_it_cannot_read(
    hass: HomeAssistant, readers: XrayLinks, broken: object
) -> None:
    """Test a controller that is not where Spook reads it says so, never more."""
    omada = Omada(hass)
    omada.entry.runtime_data = broken

    found = await readers.async_read()

    assert found.links == ()
    assert _problems(found) == [PROBLEM_COULD_NOT_READ]


async def test_omada_looks_again_and_never_starts_a_poll(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a reader looks again on its own timer, and stops when told.

    It never listens to a coordinator: the first listener starts its
    polling, and that would ask the controller.
    """
    omada = Omada(hass)
    heard: list[None] = []
    reader = OmadaLinks(hass, omada.entry, lambda: heard.append(None))
    reader.async_start()

    assert not omada.clients.listeners
    assert not omada.omada_devices.listeners
    freezer.tick(LOOK_AGAIN)
    async_fire_time_changed(hass)
    assert heard == [None]

    reader.async_stop()
    freezer.tick(LOOK_AGAIN)
    async_fire_time_changed(hass)
    assert heard == [None]
    omada.entry.mock_state(hass, ConfigEntryState.NOT_LOADED)


# Mikrotik.


async def test_mikrotik_a_client_on_the_wifi(
    hass: HomeAssistant, readers: XrayLinks
) -> None:
    """Test a Wi-Fi client is on the router, as strong as the table says.

    Nobody says which end heard it: with CAPsMAN, an access point did.
    """
    mikrotik = Mikrotik(hass)

    found = await readers.async_read()

    link = _link(found, LAPTOP)
    assert (link.protocol, link.from_device, link.to_device, link.to_node) == (
        PROTOCOL_WIFI,
        mikrotik.devices[LAPTOP],
        mikrotik.router,
        ROUTER_NODE,
    )
    assert (link.strength, link.value, link.unit, link.heard_by) == (
        STRONG,
        -55,
        "dBm",
        None,
    )
    assert link.uses
    assert not link.to_home
    assert link.known_from == KNOWN_CLIENT_TABLE
    assert _problems(found) == [None]


async def test_mikrotik_a_dhcp_lease_says_nothing_of_where(
    hass: HomeAssistant, readers: XrayLinks
) -> None:
    """Test a client with only a lease, like the printer, is on nothing."""
    Mikrotik(hass)

    found = await readers.async_read()

    assert PRINTER not in [each.from_node for each in found.links]


async def test_mikrotik_clients_without_a_device_are_only_counted(
    hass: HomeAssistant, readers: XrayLinks
) -> None:
    """Test the phone is a count on the router, and nothing more."""
    mikrotik = Mikrotik(hass)

    found = await readers.async_read()

    assert found.unnamed == (
        Unnamed(
            protocol=PROTOCOL_WIFI,
            entry_id=mikrotik.entry.entry_id,
            node=ROUTER_NODE,
            device=mikrotik.router,
            count=1,
        ),
    )
    assert PHONE not in str(found.as_dict()).lower()


async def test_mikrotik_a_router_without_a_device(
    hass: HomeAssistant, readers: XrayLinks
) -> None:
    """Test a router Home Assistant has no device for has its own name."""
    Mikrotik(hass, router_registered=False)

    found = await readers.async_read()

    link = _link(found, LAPTOP)
    assert (link.to_device, link.to_name) == (None, "Core router")


@pytest.mark.parametrize(
    ("wireless", "value"),
    [
        # The legacy `wireless` package, with the rate.
        ({"signal-strength": "-71@HT20-7"}, -71),
        ({"signal-strength": -71}, -71),
        # `wifi` and `wifiwave2`.
        ({"signal": -71}, -71),
        ({"signal": "-71"}, -71),
        # CAPsMAN's own table.
        ({"rx-signal": -71}, -71),
        # On the Wi-Fi, without a strength.
        ({"interface": "wlan1"}, None),
        ({"signal": "weak"}, None),
    ],
)
async def test_mikrotik_how_each_package_says_how_strong(
    hass: HomeAssistant,
    readers: XrayLinks,
    wireless: dict[str, object],
    value: float | None,
) -> None:
    """Test the strength is read the way each Wi-Fi package says it."""
    Mikrotik(hass, [mikrotik_client(LAPTOP, wireless)])

    found = await readers.async_read()

    link = _link(found, LAPTOP)
    assert link.value == value
    assert link.strength == (MEDIUM if value is not None else None)


@pytest.mark.parametrize("force_dhcp", [True, False])
async def test_mikrotik_says_not_when_the_wifi_heard_it(
    hass: HomeAssistant, readers: XrayLinks, *, force_dhcp: bool
) -> None:
    """Test the strength is of no moment: `last_seen` is not when it was heard.

    Scanning by DHCP, on its own or forced, a lease moves `last_seen` on,
    and the strength stays what the table said last. It scans by DHCP by
    itself when the table comes back empty, and nothing says it did. So no
    old strength ever wins from a newer reading of another network.
    """
    mikrotik = Mikrotik(hass)
    # The reader never asks: nothing tells it the table came back empty.
    mikrotik.coordinator.api.force_dhcp = force_dhcp

    found = await readers.async_read()

    assert _link(found, LAPTOP).measured == UNKNOWN


async def test_mikrotik_a_client_gone_for_longer_than_the_detection_time(
    hass: HomeAssistant, readers: XrayLinks
) -> None:
    """Test a client the router has not seen in a while is on nothing."""
    Mikrotik(
        hass, [mikrotik_client(LAPTOP, {"signal": -55}, seen=timedelta(minutes=6))]
    )

    found = await readers.async_read()

    assert found.links == ()


async def test_mikrotik_a_poll_that_failed(
    hass: HomeAssistant, readers: XrayLinks
) -> None:
    """Test a router whose last poll failed says so."""
    mikrotik = Mikrotik(hass)
    mikrotik.coordinator.last_update_success = False

    found = await readers.async_read()

    assert found.links == ()
    assert _problems(found) == [PROBLEM_HUB_UNREACHABLE]


async def test_mikrotik_a_client_of_another_shape(
    hass: HomeAssistant, readers: XrayLinks
) -> None:
    """Test a client without what the reader reads makes it unread."""
    mikrotik = Mikrotik(hass)
    mikrotik.coordinator.api.devices[LAPTOP.upper()] = SimpleNamespace(
        mac=LAPTOP, last_seen=None
    )
    mikrotik.coordinator.is_client_connected = lambda _device: True

    found = await readers.async_read()

    assert found.links == ()
    assert _problems(found) == [PROBLEM_COULD_NOT_READ]


async def test_mikrotik_looks_again_and_never_starts_a_poll(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a reader looks again on its own timer, and stops when told.

    It never listens to the coordinator: the first listener starts its
    polling, and that would ask the router.
    """
    mikrotik = Mikrotik(hass)
    heard: list[None] = []
    reader = MikrotikLinks(hass, mikrotik.entry, lambda: heard.append(None))
    reader.async_start()

    assert not mikrotik.coordinator.listeners
    freezer.tick(LOOK_AGAIN)
    async_fire_time_changed(hass)
    assert heard == [None]

    reader.async_stop()
    freezer.tick(LOOK_AGAIN)
    async_fire_time_changed(hass)
    assert heard == [None]
    mikrotik.entry.mock_state(hass, ConfigEntryState.NOT_LOADED)


# FRITZ!Box.


async def test_fritz_a_client_on_the_box(
    hass: HomeAssistant, readers: XrayLinks
) -> None:
    """Test a Wi-Fi client is on the FRITZ! the mesh names, as well as it hears it.

    The FRITZ! is the mesh's name of it: never matched to a device by name.
    """
    fritz = Fritz(hass)

    found = await readers.async_read()

    link = _link(found, LAPTOP)
    assert (link.protocol, link.from_device, link.to_device, link.to_node) == (
        PROTOCOL_WIFI,
        fritz.devices[LAPTOP],
        None,
        BOX,
    )
    assert link.to_name == BOX
    assert (link.strength, link.value, link.unit, link.heard_by) == (
        STRONG,
        -55,
        "dBm",
        "to",
    )
    assert link.uses
    assert not link.to_home
    assert link.known_from == KNOWN_CLIENT_TABLE
    assert _problems(found) == [None]


async def test_fritz_a_client_on_a_cable(
    hass: HomeAssistant, readers: XrayLinks
) -> None:
    """Test a client on a cable is on its FRITZ!, with no strength and no port."""
    fritz = Fritz(hass)

    found = await readers.async_read()

    link = _link(found, PRINTER)
    assert (link.protocol, link.from_device, link.to_node, link.port) == (
        PROTOCOL_WIRED,
        fritz.devices[PRINTER],
        BOX,
        None,
    )
    assert (link.strength, link.value, link.heard_by) == (None, None, None)


async def test_fritz_clients_without_a_device_are_only_counted(
    hass: HomeAssistant, readers: XrayLinks
) -> None:
    """Test the phone is a count on the repeater, and nothing more."""
    fritz = Fritz(hass)

    found = await readers.async_read()

    assert found.unnamed == (
        Unnamed(
            protocol=PROTOCOL_WIFI,
            entry_id=fritz.entry.entry_id,
            node=REPEATER,
            device=None,
            count=1,
        ),
    )
    assert PHONE not in str(found.as_dict()).lower()
    assert PHONE_NAME not in str(found.as_dict())


@pytest.mark.parametrize(
    "client",
    [
        # Without the mesh, nobody says where it is.
        fritz_client(LAPTOP, ""),
        fritz_client(LAPTOP, connection_type=""),
        fritz_client(LAPTOP, connected=False),
    ],
)
async def test_fritz_what_says_nothing_of_where(
    hass: HomeAssistant, readers: XrayLinks, client: SimpleNamespace
) -> None:
    """Test a client without the mesh, or gone, is on nothing."""
    Fritz(hass, [client])

    found = await readers.async_read()

    assert found.links == ()
    assert found.unnamed == ()


async def test_fritz_a_box_that_is_a_repeater_now(
    hass: HomeAssistant, readers: XrayLinks
) -> None:
    """Test a box that no longer leads the mesh says nobody is on anything.

    As a repeater it cannot read the mesh, and the integration stops before
    it updates a client: what it holds is from when it led. The box that
    leads the mesh now says where each client is.
    """
    fritz = Fritz(hass)
    fritz.wrapper.mesh_role = "slave"

    found = await readers.async_read()

    assert found.links == ()
    assert found.unnamed == ()
    assert _problems(found) == [None]


async def test_fritz_two_meshes_with_one_name_stay_apart(
    hass: HomeAssistant, readers: XrayLinks
) -> None:
    """Test two boxes the meshes both call the same are two nodes, one per entry.

    A node is its entry and its name: a phone on one box is no phone on
    the other.
    """
    home = Fritz(hass, [fritz_client(LAPTOP), fritz_client(PHONE)])
    holiday = Fritz(hass, [fritz_client(PRINTER), fritz_client(PHONE)])

    found = await readers.async_read()

    assert sorted((link.entry_id, link.to_node) for link in found.links) == sorted(
        [(home.entry.entry_id, BOX), (holiday.entry.entry_id, BOX)]
    )
    assert sorted((each.entry_id, each.node, each.count) for each in found.unnamed) == (
        sorted([(home.entry.entry_id, BOX, 1), (holiday.entry.entry_id, BOX, 1)])
    )


async def test_fritz_a_renamed_fritz_ticks(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a FRITZ! the mesh calls something else now is a change.

    Scanned again with the same name, nothing changed.
    """
    ticks: list[set[str]] = []
    async_dispatcher_connect(hass, SIGNAL_XRAY_LINKS_CHANGED, ticks.append)
    fritz = Fritz(hass, [fritz_client(LAPTOP)])
    stop = await async_setup_xray_links(hass)

    async def scanned() -> None:
        async_dispatcher_send(hass, fritz.wrapper.signal_device_update)
        freezer.tick(_PAST_COMPARE)
        async_fire_time_changed(hass)
        await hass.async_block_till_done()

    await scanned()
    assert not ticks

    fritz.wrapper.devices[LAPTOP.upper()].connected_to = "Living room"
    await scanned()
    assert ticks == [{fritz.devices[LAPTOP]}]

    stop()
    fritz.entry.mock_state(hass, ConfigEntryState.NOT_LOADED)


@pytest.mark.parametrize("signal", [None, 0, 120])
async def test_fritz_a_strength_that_is_no_dbm(
    hass: HomeAssistant, readers: XrayLinks, signal: int | None
) -> None:
    """Test a strength the box did not say in dBm is no reading."""
    Fritz(hass, [fritz_client(LAPTOP, signal=signal)])

    found = await readers.async_read()

    link = _link(found, LAPTOP)
    assert (link.strength, link.value, link.heard_by) == (None, None, None)


async def test_fritz_a_poll_that_failed(
    hass: HomeAssistant, readers: XrayLinks
) -> None:
    """Test a box whose last poll failed says so."""
    fritz = Fritz(hass)
    fritz.wrapper.last_update_success = False

    found = await readers.async_read()

    assert found.links == ()
    assert _problems(found) == [PROBLEM_HUB_UNREACHABLE]


@pytest.mark.parametrize(
    "moved", ["mac_address", "connected_to", "connection_type", "link_info"]
)
async def test_fritz_a_client_of_another_shape(
    hass: HomeAssistant, readers: XrayLinks, moved: str
) -> None:
    """Test a client without an attribute the reader reads makes it unread."""
    fritz = Fritz(hass)
    delattr(fritz.wrapper.devices[LAPTOP.upper()], moved)

    found = await readers.async_read()

    assert found.links == ()
    assert _problems(found) == [PROBLEM_COULD_NOT_READ]


async def test_fritz_hears_scans_and_never_starts_a_poll(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a reader hears the clients scanned, looks again, and stops.

    It never listens to the coordinator: the first listener starts its
    polling, and that would ask the box. A scan says so after
    (`signal_device_update`). A box that became a repeater, or a poll that
    failed, says nothing: so it looks again on a timer of its own too.
    """
    fritz = Fritz(hass)
    heard: list[None] = []
    reader = FritzLinks(hass, fritz.entry, lambda: heard.append(None))
    reader.async_start()

    assert not fritz.wrapper.listeners
    async_dispatcher_send(hass, fritz.wrapper.signal_device_update)
    assert heard == [None]
    freezer.tick(LOOK_AGAIN)
    async_fire_time_changed(hass)
    assert heard == [None, None]

    reader.async_stop()
    async_dispatcher_send(hass, fritz.wrapper.signal_device_update)
    freezer.tick(LOOK_AGAIN)
    async_fire_time_changed(hass)
    assert heard == [None, None]
    fritz.entry.mock_state(hass, ConfigEntryState.NOT_LOADED)


@pytest.mark.parametrize(
    ("path", "premise"),
    [
        # Omada: where the controller is kept, and what its coordinators hold.
        (
            ("tplink_omada", "__init__.py"),
            "type OmadaConfigEntry = ConfigEntry[OmadaSiteController]\n",
        ),
        (
            ("tplink_omada", "controller.py"),
            "    def clients_coordinator(self) -> OmadaClientsCoordinator:\n",
        ),
        (
            ("tplink_omada", "controller.py"),
            "    def devices_coordinator(self) -> OmadaDevicesCoordinator:\n",
        ),
        (
            ("tplink_omada", "coordinator.py"),
            "            if isinstance(c, OmadaWirelessClient)\n",
        ),
        (("tplink_omada", "coordinator.py"), "        return {d.mac: d for d in"),
        (
            ("tplink_omada", "entity.py"),
            "            connections={(dr.CONNECTION_NETWORK_MAC, device.mac)},\n",
        ),
        # Mikrotik: the coordinator, its clients, and how it registers.
        (
            ("mikrotik", "coordinator.py"),
            "type MikrotikConfigEntry = ConfigEntry[MikrotikDataUpdateCoordinator]\n",
        ),
        (
            ("mikrotik", "coordinator.py"),
            "        self.devices: dict[str, Device] = {}\n",
        ),
        (
            ("mikrotik", "coordinator.py"),
            "    def is_client_connected(self, device: Device) -> bool:\n",
        ),
        # Scanning by DHCP, forced or when the table is empty, moves
        # `last_seen` on by a lease alone.
        (
            ("mikrotik", "coordinator.py"),
            "            if not device_list or self.force_dhcp:\n",
        ),
        (
            ("mikrotik", "coordinator.py"),
            "                device.update(active=active)\n",
        ),
        (("mikrotik", "coordinator.py"), "    def serial_num(self) -> str:\n"),
        (("mikrotik", "coordinator.py"), "    def hostname(self) -> str:\n"),
        (
            ("mikrotik", "device.py"),
            "            self._wireless_params = wireless_params\n",
        ),
        (
            ("mikrotik", "__init__.py"),
            "        identifiers={(DOMAIN, coordinator.serial_num)},\n",
        ),
        (
            ("mikrotik", "device_tracker.py"),
            "    connection = (CONNECTION_NETWORK_MAC, device.mac)\n",
        ),
        # FRITZ!Box: what it keeps of each client, and how it says it scanned.
        (
            ("fritz", "coordinator.py"),
            "type FritzConfigEntry = ConfigEntry[AvmWrapper]\n",
        ),
        (
            ("fritz", "coordinator.py"),
            "    def devices(self) -> dict[str, FritzDevice]:\n",
        ),
        (("fritz", "coordinator.py"), "    def signal_device_update(self) -> str:\n"),
        (
            ("fritz", "coordinator.py"),
            '                        dev_info.connected_to = intf["device"]\n',
        ),
        # A repeater cannot read the mesh: the scan stops before the clients.
        (("fritz", "coordinator.py"), "            self.mesh_role = MeshRoles.SLAVE\n"),
        (("fritz", "const.py"), '    SLAVE = "slave"\n'),
        (("fritz", "models.py"), "    def connection_type(self) -> str:\n"),
        (("fritz", "models.py"), "    def last_activity(self) -> datetime | None:\n"),
        (("fritz", "models.py"), "    def link_info(self) -> LinkInfo | None:\n"),
        (
            ("fritz", "models.py"),
            "            signal_strength=None if rcpi == INVALID_RCPI else rcpi,\n",
        ),
        (
            ("fritz", "sensor.py"),
            "        native_unit_of_measurement=SIGNAL_STRENGTH_DECIBELS_MILLIWATT,\n",
        ),
        (("fritz", "const.py"), 'CONNECTION_TYPE_WLAN = "WLAN"\n'),
        (("fritz", "const.py"), 'CONNECTION_TYPE_LAN = "LAN"\n'),
        (
            ("fritz", "entity.py"),
            "            connections={(dr.CONNECTION_NETWORK_MAC, device.mac_address)},\n",
        ),
    ],
)
def test_home_assistant_keeps_it_where_spook_reads(
    path: tuple[str, ...], premise: str
) -> None:
    """Test the installed Home Assistant still has what the readers rest on."""
    assert premise in _COMPONENTS.joinpath(*path).read_text()
