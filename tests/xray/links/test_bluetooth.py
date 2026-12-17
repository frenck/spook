"""Tests for the Bluetooth links Home Assistant's Bluetooth knows of.

Through Home Assistant's own Bluetooth: its manager and its pick of the
best scanner, its config entry per scanner, and advertisements injected the
way its own tests inject them. See `xray_bluetooth.py`.
"""

# pylint: disable=redefined-outer-name
from __future__ import annotations

from datetime import timedelta
from pathlib import Path
import threading
import time
from typing import TYPE_CHECKING
from unittest.mock import PropertyMock, patch

from bleak import BleakClient
import habluetooth
from habluetooth import HaBleakClientWrapper
from pytest_homeassistant.common import MockConfigEntry, async_fire_time_changed
from pytest_homeassistant.components.bluetooth import (
    generate_advertisement_data,
    generate_ble_device,
    patch_bluetooth_time,
)

from homeassistant import const as ha_const
from homeassistant.components import bluetooth
from homeassistant.config_entries import ConfigEntryState
from homeassistant.util import dt as dt_util
import pytest

from custom_components.spook.xray.links import (
    SIGNAL_XRAY_LINKS_CHANGED,
    XrayLinks,
    async_get_links,
    async_setup_xray_links,
)
from custom_components.spook.xray.links.bluetooth import (
    BLUETOOTH_RSSI,
    LOOK_AGAIN,
    WORD_MARGIN,
    BluetoothLinks,
)
from custom_components.spook.xray.links.link import (
    KNOWN_HEARING,
    MEDIUM,
    NONE,
    PROBLEM_NOT_LISTENING,
    PROTOCOL_BLUETOOTH,
    STRONG,
    WEAK,
    Link,
    Links,
    route_known,
    route_of,
)
from tests.dispatcher_helpers import listen
from tests.xray.links.xray_bluetooth import LOCAL_ADAPTER, Bluetooth

if TYPE_CHECKING:
    from collections.abc import AsyncIterator, Callable

    from pytest_homeassistant.components.bluetooth import FakeRemoteScanner

    from homeassistant.core import HomeAssistant

KITCHEN_PROXY = "AA:BB:CC:DD:EE:20"
HALLWAY_PROXY = "AA:BB:CC:DD:EE:21"
GARAGE_PROXY = "AA:BB:CC:DD:EE:22"
THERMOMETER = "A4:C1:38:00:00:01"
STRANGER = "5C:F3:70:00:00:99"

# Past the wait before a change of links is compared.
_PAST_COMPARE = timedelta(seconds=31)

# Past the next look of every scanner, which started a moment after the
# test did.
_PAST_LOOK = LOOK_AGAIN + timedelta(seconds=1)

_COMPONENTS = Path(ha_const.__file__).parent / "components"
_HABLUETOOTH = Path(habluetooth.__file__).parent


class Home:  # pylint: disable=too-few-public-methods
    """Two proxies, a thermometer both hear, and a stranger's phone."""

    def __init__(self, bluetooth_home: Bluetooth) -> None:
        """Remember the parts. `build` puts them in."""
        self.bluetooth = bluetooth_home
        self.kitchen: FakeRemoteScanner
        self.hallway: FakeRemoteScanner
        self.thermometer = ""

    async def build(self) -> Home:
        """Add the proxies and the thermometer, and have them heard."""
        home = self.bluetooth
        self.kitchen = await home.proxy(KITCHEN_PROXY, "Kitchen proxy")
        self.hallway = await home.proxy(HALLWAY_PROXY, "Hallway proxy")
        self.thermometer = home.device(THERMOMETER, "Thermometer")
        # The kitchen hears it first and well: Home Assistant picks it.
        home.hears(self.kitchen, THERMOMETER, -62)
        home.hears(self.hallway, THERMOMETER, -84)
        home.hears(self.kitchen, STRANGER, -50)
        # A proxy hears the other proxy, which is a device too.
        home.hears(self.kitchen, HALLWAY_PROXY, -55)
        return self


@pytest.fixture
async def home(hass: HomeAssistant, enable_bluetooth: None) -> AsyncIterator[Home]:
    """Return the home, with Home Assistant's Bluetooth set up."""
    _ = enable_bluetooth
    bluetooth_home = Bluetooth(hass)
    yield await Home(bluetooth_home).build()
    bluetooth_home.stop()


async def _read(hass: HomeAssistant) -> Links:
    """Return every link, read the way X-ray reads them."""
    readers = XrayLinks(hass)
    readers.async_start()
    found = await readers.async_read(PROTOCOL_BLUETOOTH)
    readers.async_stop()
    return found


def _heard_by(found: Links, address: str) -> dict[str, Link]:
    """Return the links of an address, by the scanner that hears it."""
    return {link.to_node: link for link in found.links if link.from_node == address}


async def test_heard_by_every_scanner_used_through_the_best(
    hass: HomeAssistant, home: Home
) -> None:
    """Test each scanner that hears a device is a link, and Home Assistant's pick the route.

    The route is one hop: Home Assistant uses the kitchen's copy. The
    hallway hears it too, and that is all it does.
    """
    found = await _read(hass)
    heard = _heard_by(found, THERMOMETER)
    kitchen, hallway = heard[KITCHEN_PROXY], heard[HALLWAY_PROXY]
    bluetooth_home = home.bluetooth

    assert set(heard) == {KITCHEN_PROXY, HALLWAY_PROXY}
    assert (kitchen.uses, hallway.uses) == (True, False)
    assert {link.from_device for link in heard.values()} == {home.thermometer}
    assert kitchen.to_device == bluetooth_home.device_of(KITCHEN_PROXY)
    assert hallway.to_device == bluetooth_home.device_of(HALLWAY_PROXY)
    assert kitchen.entry_id == bluetooth_home.entry_of(KITCHEN_PROXY)
    assert hallway.entry_id == bluetooth_home.entry_of(HALLWAY_PROXY)
    assert [(link.strength, link.value, link.unit) for link in (kitchen, hallway)] == [
        (STRONG, -62, "dBm"),
        (WEAK, -84, "dBm"),
    ]
    assert {link.known_from for link in heard.values()} == {KNOWN_HEARING}
    assert {link.heard_by for link in heard.values()} == {"to"}
    # Home Assistant's own radio, both: like ZHA's coordinator.
    assert {link.to_home for link in heard.values()} == {True}
    assert {link.source for link in heard.values()} == {"bluetooth"}

    route = route_of(found.links, [home.thermometer])
    assert route == [kitchen]
    assert route_known(route)
    # One reader per scanner: nothing found twice.
    assert len(found.links) == len(
        {(link.entry_id, link.from_node) for link in found.links}
    )
    assert not found.signals


async def test_only_the_scanner_is_of_its_entry(
    hass: HomeAssistant, home: Home
) -> None:
    """Test a scanner's entry is the network of the scanner's own device only.

    Compared the way a device's address is: in any case.
    """
    bluetooth_home = home.bluetooth
    registry = bluetooth_home.registry
    entry = hass.config_entries.async_get_entry(bluetooth_home.entry_of(KITCHEN_PROXY))
    assert entry is not None
    scanner = registry.async_get(bluetooth_home.device_of(KITCHEN_PROXY))
    hallway = registry.async_get(bluetooth_home.device_of(HALLWAY_PROXY))
    thermometer = registry.async_get(home.thermometer)
    assert scanner is not None
    assert hallway is not None
    assert thermometer is not None
    lower = registry.async_update_device(
        scanner.id,
        new_connections={("bluetooth", KITCHEN_PROXY.lower())},
    )
    assert lower is not None

    assert BluetoothLinks.has_device(hass, entry, lower)
    assert not BluetoothLinks.has_device(hass, entry, hallway)
    assert not BluetoothLinks.has_device(hass, entry, thermometer)


async def test_strangers_and_scanners_are_no_links(
    hass: HomeAssistant, home: Home
) -> None:
    """Test an address without a device, or of a scanner, is left out.

    The neighbour's phone has no device in Home Assistant. The hallway
    proxy has one, as a scanner: one radio of Home Assistant hearing
    another is no link of a device.
    """
    found = await _read(hass)

    assert {link.from_node for link in found.links} == {THERMOMETER}
    assert all(link.from_device is not None for link in found.links)
    _ = home


async def test_every_scanner_is_read_on_its_own(
    hass: HomeAssistant, home: Home
) -> None:
    """Test every scanner is a network of its own, read by its own entry."""
    found = await _read(hass)

    assert {source.entry_id: source.problem for source in found.sources} == {
        home.bluetooth.entry_of(LOCAL_ADAPTER): None,
        home.bluetooth.entry_of(KITCHEN_PROXY): None,
        home.bluetooth.entry_of(HALLWAY_PROXY): None,
    }


async def test_since_when_it_was_heard(hass: HomeAssistant, home: Home) -> None:
    """Test a link is as old as the advertisement it rests on, exactly.

    Bluetooth keeps its moments on a monotonic clock. Two minutes ago on
    that clock is two minutes ago on the wall.
    """
    home.bluetooth.hears(home.hallway, THERMOMETER, -84, at=time.monotonic() - 120)

    found = await _read(hass)
    measured = _heard_by(found, THERMOMETER)[HALLWAY_PROXY].measured

    assert measured.exact
    assert measured.at is not None
    assert abs((dt_util.utcnow() - measured.at) - timedelta(seconds=120)) < timedelta(
        seconds=1
    )


@pytest.mark.parametrize("connection", ["c4:7c:8d:00:00:02", "C4:7c:8D:00:00:02"])
async def test_a_connection_in_any_case_is_matched(
    hass: HomeAssistant, home: Home, connection: str
) -> None:
    """Test a device registered with its address in any case is still found.

    Bluetooth hears addresses in capitals. Some integrations register them
    in lower case, and the registry keeps a Bluetooth connection as given.
    """
    plant = "C4:7C:8D:00:00:02"
    plant_sensor = home.bluetooth.device(plant, "Plant sensor", connection=connection)
    home.bluetooth.hears(home.kitchen, plant, -75)

    found = await _read(hass)

    assert _heard_by(found, plant)[KITCHEN_PROXY].from_device == plant_sensor


@pytest.mark.parametrize(
    "identifier",
    [
        ("probe", "C4:7C:8D:00:00:03"),
        ("probe", "c4:7c:8d:00:00:03-probe"),
        # One part more than Home Assistant asks for.
        ("probe", "C4:7C:8D:00:00:03", "probe"),
    ],
)
async def test_a_device_known_by_its_address_as_identifier(
    hass: HomeAssistant, home: Home, identifier: tuple[str, str]
) -> None:
    """Test a device with its address only as its identifier is still found.

    Like a sensor of Home Assistant's passive Bluetooth that is more than
    one device: `<address>-<device>`, and no Bluetooth connection at all.
    """
    probe = "C4:7C:8D:00:00:03"
    entry = MockConfigEntry(domain="probe", title="Probe")
    entry.add_to_hass(hass)
    probe_device = home.bluetooth.registry.async_get_or_create(
        config_entry_id=entry.entry_id,
        identifiers={identifier},
        name="Probe",
    ).id
    home.bluetooth.hears(home.kitchen, probe, -70)

    found = await _read(hass)

    assert _heard_by(found, probe)[KITCHEN_PROXY].from_device == probe_device


async def test_a_connection_wins_over_an_identifier(
    hass: HomeAssistant, home: Home
) -> None:
    """Test a device with the address as its connection wins over an identifier."""
    entry = MockConfigEntry(domain="other", title="Other")
    entry.add_to_hass(hass)
    home.bluetooth.registry.async_get_or_create(
        config_entry_id=entry.entry_id,
        identifiers={("other", THERMOMETER)},
        name="Other",
    )

    found = await _read(hass)

    assert {link.from_device for link in _heard_by(found, THERMOMETER).values()} == {
        home.thermometer
    }


async def test_devices_are_read_the_way_home_assistant_keeps_them(
    hass: HomeAssistant, home: Home, caplog: pytest.LogCaptureFixture
) -> None:
    """Test the devices are read without a way Home Assistant deprecated.

    Since Home Assistant 2026.9 the registry's devices are no mapping any
    more: asking it for one says so in the log.
    """
    _ = home
    found = await _read(hass)

    assert set(_heard_by(found, THERMOMETER)) == {KITCHEN_PROXY, HALLWAY_PROXY}
    assert "deprecated" not in caplog.text


async def test_a_scanner_in_lower_case_is_no_device(
    hass: HomeAssistant, home: Home
) -> None:
    """Test a scanner whose address came in lower case is still a scanner.

    Another scanner hears it in capitals, the way Bluetooth says it.
    """
    attic = "aa:bb:cc:dd:ee:30"
    await home.bluetooth.proxy(attic, "Attic proxy")
    home.bluetooth.hears(home.kitchen, attic.upper(), -60)

    found = await _read(hass)

    assert attic.upper() not in {link.from_node for link in found.links}


async def test_one_address_on_two_devices(hass: HomeAssistant, home: Home) -> None:
    """Test an address on two devices goes to the lowest ID, every time.

    Like a Shelly, which is a device of its own integration and a device
    of the Bluetooth address it advertises with: one physical thing.
    """
    twin = home.bluetooth.device(THERMOMETER, "Shelly", integration="shelly")
    assert twin != home.thermometer

    found = await _read(hass)

    assert {link.from_device for link in found.links} == {min(home.thermometer, twin)}
    assert route_of(found.links, [home.thermometer, twin])


async def test_a_stronger_scanner_takes_over(hass: HomeAssistant, home: Home) -> None:
    """Test the route follows Home Assistant's pick, not every wobble.

    A little stronger is not enough: Home Assistant keeps its pick until
    another hears it clearly better.
    """
    home.bluetooth.hears(home.hallway, THERMOMETER, -60)
    found = await _read(hass)
    assert _heard_by(found, THERMOMETER)[KITCHEN_PROXY].uses

    # Home Assistant smooths what it hears: clearly better for a while.
    for _ in range(10):
        home.bluetooth.hears(home.hallway, THERMOMETER, -40)
    found = await _read(hass)
    heard = _heard_by(found, THERMOMETER)
    assert (heard[KITCHEN_PROXY].uses, heard[HALLWAY_PROXY].uses) == (False, True)


async def test_the_moment_the_best_goes_quiet(hass: HomeAssistant, home: Home) -> None:
    """Test a device never has two routes, or one through a scanner that lost it.

    The kitchen stops hearing the thermometer and lets it go, while Home
    Assistant still has the kitchen's copy as its pick. Then no scanner
    claims the route: the hallway only hears it.
    """
    home.bluetooth.hears(home.hallway, THERMOMETER, -84, at=time.monotonic() + 200)
    later = time.monotonic() + 200
    with patch_bluetooth_time(later):
        async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=200))
        await hass.async_block_till_done()

    best = bluetooth.async_last_service_info(hass, THERMOMETER, connectable=False)
    assert best is not None
    assert best.source == KITCHEN_PROXY
    found = await _read(hass)

    assert set(_heard_by(found, THERMOMETER)) == {HALLWAY_PROXY}
    assert not any(link.uses for link in found.links)
    assert not route_known(route_of(found.links, [home.thermometer]))


async def test_an_offline_proxy_says_so(hass: HomeAssistant, home: Home) -> None:
    """Test a proxy that is set up but gone says it is not listening.

    Its entry stays loaded while its device is offline: the scanner is
    what goes. That is something to say, not an empty network.
    """
    home.bluetooth.offline(KITCHEN_PROXY)

    found = await _read(hass)

    problems = {source.entry_id: source.problem for source in found.sources}
    assert problems[home.bluetooth.entry_of(KITCHEN_PROXY)] == PROBLEM_NOT_LISTENING
    assert set(_heard_by(found, THERMOMETER)) == {HALLWAY_PROXY}


async def test_an_offline_proxy_is_still_no_device(
    hass: HomeAssistant, home: Home
) -> None:
    """Test a proxy that went offline is not taken for a device heard.

    The kitchen still has the hallway proxy's last advertisement, and Home
    Assistant still has its device. It is a scanner all the same.
    """
    home.bluetooth.offline(HALLWAY_PROXY)

    found = await _read(hass)

    assert HALLWAY_PROXY not in {link.from_node for link in found.links}


async def test_the_local_adapter(hass: HomeAssistant, home: Home) -> None:
    """Test the local adapter hears like a proxy, through its own record.

    A local adapter answers what it hears from bleak's own record, which
    the tests stand in for the way Home Assistant's own do.
    """
    local = bluetooth.async_scanner_by_source(hass, LOCAL_ADAPTER)
    assert local is not None
    home.bluetooth.hears(local, THERMOMETER, -95)
    heard = {
        THERMOMETER: (
            generate_ble_device(THERMOMETER, None),
            generate_advertisement_data(rssi=-95),
        )
    }
    with patch.object(
        type(local.scanner),
        "discovered_devices_and_advertisement_data",
        new=PropertyMock(return_value=heard),
    ):
        found = await _read(hass)

    link = _heard_by(found, THERMOMETER)[LOCAL_ADAPTER]
    assert (link.strength, link.value, link.uses) == (WEAK, -95, False)
    assert link.to_device == home.bluetooth.device_of(LOCAL_ADAPTER)
    assert link.measured.exact


async def test_reading_never_scans_or_connects(hass: HomeAssistant, home: Home) -> None:
    """Test reading and looking again ask Bluetooth for nothing but memory.

    No callback, no active scan, no connection, and every scanner keeps
    the mode it had.
    """
    modes = {
        scanner.source: (scanner.requested_mode, scanner.current_mode)
        for scanner in bluetooth.async_current_scanners(hass)
    }
    refused = AssertionError("X-ray asked Bluetooth for more than it knows")
    with (
        patch.object(bluetooth, "async_register_callback", side_effect=refused),
        patch.object(bluetooth, "async_process_advertisements", side_effect=refused),
        patch.object(BleakClient, "connect", side_effect=refused),
        patch.object(HaBleakClientWrapper, "connect", side_effect=refused),
    ):
        stop = await async_setup_xray_links(hass)
        found = await _read(hass)
        async_fire_time_changed(hass, dt_util.utcnow() + LOOK_AGAIN + _PAST_COMPARE)
        await hass.async_block_till_done()
        stop()

    assert {link.from_device for link in found.links} == {home.thermometer}
    assert {
        scanner.source: (scanner.requested_mode, scanner.current_mode)
        for scanner in bluetooth.async_current_scanners(hass)
    } == modes
    assert all(
        scanner.connections_in_progress() == 0
        for scanner in bluetooth.async_current_scanners(hass)
    )


async def test_looking_again(hass: HomeAssistant, home: Home) -> None:
    """Test a look with nothing new costs a read and tells nobody.

    A new word does tell, with the device. A number that wobbles within
    its word does not.
    """
    ticks: list[set[str]] = []
    listen(hass, SIGNAL_XRAY_LINKS_CHANGED, ticks.append)
    reads: list[str] = []
    original = BluetoothLinks.async_read

    async def counted(reader: BluetoothLinks):  # noqa: ANN202
        reads.append(reader.entry.entry_id)
        return await original(reader)

    moment = dt_util.utcnow()

    async def look_again() -> None:
        nonlocal moment
        moment += LOOK_AGAIN + _PAST_COMPARE
        async_fire_time_changed(hass, moment)
        await hass.async_block_till_done()

    # Where each look tells X-ray to compare: on the event loop, always.
    threads: list[int] = []
    # The one place every reader's word arrives.
    # pylint: disable-next=protected-access
    note = XrayLinks._async_note  # noqa: SLF001

    def noted(readers: XrayLinks, entry_id: str) -> None:
        threads.append(threading.get_ident())
        note(readers, entry_id)

    with (
        patch.object(BluetoothLinks, "async_read", counted),
        patch.object(XrayLinks, "_async_note", noted),
    ):
        stop = await async_setup_xray_links(hass)
        await look_again()
        reads.clear()

        # The same, and a wobble within strong.
        home.bluetooth.hears(home.kitchen, THERMOMETER, -64)
        await look_again()
        assert sorted(reads) == sorted(
            home.bluetooth.entry_of(source)
            for source in (LOCAL_ADAPTER, KITCHEN_PROXY, HALLWAY_PROXY)
        )
        assert not ticks

        # Medium now: past the line by the margin. Looked at twice: in one
        # jump, the timers that are due run in the order the event loop keeps
        # them, and the comparison can come before the look of the kitchen.
        home.bluetooth.hears(home.kitchen, THERMOMETER, -70 - WORD_MARGIN)
        await look_again()
        await look_again()
        stop()

    kitchen = home.bluetooth.device_of(KITCHEN_PROXY)
    assert ticks == [{home.thermometer, kitchen}]
    assert threads
    assert set(threads) == {hass.loop_thread_id}


async def test_a_proxy_that_goes_stops_looking(hass: HomeAssistant, home: Home) -> None:
    """Test the reader of an entry that unloads looks no more."""
    reads: list[str] = []
    original = BluetoothLinks.async_read

    async def counted(reader: BluetoothLinks):  # noqa: ANN202
        reads.append(reader.entry.entry_id)
        return await original(reader)

    kitchen_entry = home.bluetooth.entry_of(KITCHEN_PROXY)
    with patch.object(BluetoothLinks, "async_read", counted):
        stop = await async_setup_xray_links(hass)
        await hass.config_entries.async_unload(kitchen_entry)
        reads.clear()
        # The look, and the comparison after it: the unload's own may still
        # hold the wait when the look comes.
        moment = dt_util.utcnow() + LOOK_AGAIN
        for _ in range(2):
            moment += _PAST_COMPARE
            async_fire_time_changed(hass, moment)
            await hass.async_block_till_done()
        stop()

    assert kitchen_entry not in reads
    assert reads


def test_strength_in_words() -> None:
    """Test Bluetooth's signal strength turns into the words of its table."""
    assert [
        BLUETOOTH_RSSI.word(rssi) for rssi in (-40, -69, -70, -79, -80, -99, -100)
    ] == [
        STRONG,
        STRONG,
        MEDIUM,
        MEDIUM,
        WEAK,
        WEAK,
        NONE,
    ]


@pytest.mark.parametrize(
    ("path", "premise"),
    [
        # A scanner's entry has the scanner's address as its unique ID, for
        # a proxy as for a local adapter, and its device that address.
        (
            _COMPONENTS / "bluetooth" / "config_flow.py",
            "        await self.async_set_unique_id(source)\n",
        ),
        (
            _COMPONENTS / "bluetooth" / "__init__.py",
            "    connections = {(dr.CONNECTION_BLUETOOTH, address)}\n",
        ),
        (
            _COMPONENTS / "bluetooth" / "manager.py",
            "                        CONF_SOURCE: scanner.source,\n",
        ),
        # The public calls the reader asks.
        (
            _COMPONENTS / "bluetooth" / "api.py",
            "def async_scanner_by_source(hass: HomeAssistant, source: str)",
        ),
        (
            _COMPONENTS / "bluetooth" / "api.py",
            "def async_current_scanners(hass: HomeAssistant) -> list[BaseHaScanner]:\n",
        ),
        (
            _COMPONENTS / "bluetooth" / "api.py",
            "    return _get_manager(hass).async_last_service_info(address, connectable)\n",
        ),
        # What a scanner keeps, and how its moments meet the wall clock.
        (
            _HABLUETOOTH / "base_scanner.py",
            "    def discovered_device_timestamps(self)",
        ),
        (
            _HABLUETOOTH / "base_scanner.py",
            "    def discovered_devices_and_advertisement_data(\n",
        ),
        (_HABLUETOOTH / "storage.py", "    return time.time() - time.monotonic()\n"),
    ],
)
def test_home_assistant_keeps_them_where_spook_reads(path: Path, premise: str) -> None:
    """Test the installed Home Assistant still has what the reader rests on."""
    assert premise in path.read_text()


class Followed:
    """X-ray following the home the way Spook does, look by look."""

    def __init__(self, hass: HomeAssistant, home: Home) -> None:
        """Remember the home. `start` starts following."""
        self.hass = hass
        self.home = home
        self.ticks: list[set[str]] = []
        self._moment = dt_util.utcnow()
        self._stop: Callable[[], None] | None = None

    async def start(self) -> Followed:
        """Follow, and let what it knows at the start settle: no change."""
        listen(self.hass, SIGNAL_XRAY_LINKS_CHANGED, self.ticks.append)
        self._stop = await async_setup_xray_links(self.hass)
        await self.look()
        self.ticks.clear()
        return self

    def stop(self) -> None:
        """Stop following."""
        if self._stop is not None:
            self._stop()

    async def look(self) -> None:
        """Let five minutes pass, and the comparison after them.

        One step each: in one jump, the timers that are due run in the
        order the event loop keeps them, not always the order of their time.
        """
        for step in (_PAST_LOOK, _PAST_COMPARE):
            self._moment += step
            async_fire_time_changed(self.hass, self._moment)
            await self.hass.async_block_till_done()

    async def kitchen_hears(self, rssi: int) -> Link:
        """Have the kitchen hear the thermometer, look, and return its link."""
        self.home.bluetooth.hears(self.home.kitchen, THERMOMETER, rssi)
        await self.look()
        readers = async_get_links(self.hass)
        assert readers is not None
        found = await readers.async_read(PROTOCOL_BLUETOOTH)
        return _heard_by(found, THERMOMETER)[KITCHEN_PROXY]


@pytest.fixture
async def followed(hass: HomeAssistant, home: Home) -> AsyncIterator[Followed]:
    """Return X-ray following the home, stopped after."""
    following = await Followed(hass, home).start()
    yield following
    following.stop()


async def test_a_wobble_around_a_line_keeps_its_word(followed: Followed) -> None:
    """Test a signal that wobbles around a line says the same word, and ticks not.

    The number is the real one every time. Only the word is held.
    """
    words = [
        ((link := await followed.kitchen_hears(rssi)).strength, link.value)
        for rssi in (-69, -71, -67, -74, -66, -75, -70, -68)
    ]

    assert words == [
        (STRONG, -69),
        (STRONG, -71),
        (STRONG, -67),
        (STRONG, -74),
        (STRONG, -66),
        (STRONG, -75),
        (STRONG, -70),
        (STRONG, -68),
    ]
    assert not followed.ticks


async def test_a_device_that_moved_says_so(followed: Followed) -> None:
    """Test a device that moved a room changes its word at the next look.

    Past two lines at once, it goes as far as the margin allows: a word
    it is clearly in.
    """
    assert (await followed.kitchen_hears(-62)).strength == STRONG

    moved = await followed.kitchen_hears(-62 - 20)

    assert (moved.strength, moved.value) == (MEDIUM, -82)
    # And back: up again as clearly as it went down.
    assert (await followed.kitchen_hears(-55)).strength == STRONG
    things = {
        followed.home.thermometer,
        followed.home.bluetooth.device_of(KITCHEN_PROXY),
    }
    assert followed.ticks == [things, things]


async def test_first_heard_gone_and_back(
    hass: HomeAssistant, followed: Followed
) -> None:
    """Test a link heard for the first time, or again, says the plain word.

    The kitchen lets go of the thermometer when it has not heard it for a
    while, and forgets the word it said.
    """
    home = followed.home
    plant = "C4:7C:8D:00:00:02"
    home.bluetooth.device(plant, "Plant sensor")
    assert (await followed.kitchen_hears(-62)).strength == STRONG
    home.bluetooth.hears(home.kitchen, plant, -71)
    await followed.look()
    readers = async_get_links(hass)
    assert readers is not None
    found = await readers.async_read(PROTOCOL_BLUETOOTH)
    assert _heard_by(found, plant)[KITCHEN_PROXY].strength == MEDIUM

    # Gone: the kitchen has not heard it for longer than it keeps one.
    later = time.monotonic() + 200
    with patch_bluetooth_time(later):
        async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=200))
        await hass.async_block_till_done()
    found = await readers.async_read(PROTOCOL_BLUETOOTH)
    assert KITCHEN_PROXY not in _heard_by(found, THERMOMETER)

    # Back, just under the line it was held above.
    back = await followed.kitchen_hears(-71)
    assert back.strength == MEDIUM


async def test_a_reader_that_starts_again_says_the_plain_word(
    hass: HomeAssistant, home: Home
) -> None:
    """Test a reader that starts again holds no word from before."""
    home.bluetooth.hears(home.kitchen, THERMOMETER, -62)
    held = await Followed(hass, home).start()
    assert (await held.kitchen_hears(-73)).strength == STRONG
    held.stop()

    again = await Followed(hass, home).start()
    found = await _read(hass)
    again.stop()

    assert _heard_by(found, THERMOMETER)[KITCHEN_PROXY].strength == MEDIUM


async def test_an_offline_proxy_forgets_its_words(
    hass: HomeAssistant, followed: Followed
) -> None:
    """Test the words of a proxy that is not listening are forgotten."""
    assert (await followed.kitchen_hears(-62)).strength == STRONG
    assert (await followed.kitchen_hears(-73)).strength == STRONG
    readers = async_get_links(hass)
    assert readers is not None

    with patch.object(bluetooth, "async_scanner_by_source", return_value=None):
        await readers.async_read(PROTOCOL_BLUETOOTH)
    found = await readers.async_read(PROTOCOL_BLUETOOTH)

    assert _heard_by(found, THERMOMETER)[KITCHEN_PROXY].strength == MEDIUM


async def test_a_proxy_going_offline_and_back_ticks(followed: Followed) -> None:
    """Test a proxy that stops listening ticks, and ticks again when it is back.

    A proxy in the garage hears no device at all: no link of it changes,
    only how its read went. Its entry stays loaded all along.
    """
    bluetooth_home = followed.home.bluetooth
    await bluetooth_home.proxy(GARAGE_PROXY, "Garage proxy")
    await followed.look()
    followed.ticks.clear()

    bluetooth_home.offline(GARAGE_PROXY)
    await followed.look()
    assert followed.ticks == [set()]

    await bluetooth_home.proxy(GARAGE_PROXY, "Garage proxy")
    await followed.look()
    assert followed.ticks == [set(), set()]


async def test_an_entry_without_a_scanner_is_left_out(
    hass: HomeAssistant, home: Home
) -> None:
    """Test an entry without a unique ID is no scanner's, loaded or not.

    Every scanner's entry has the scanner's address as its unique ID.
    One without holds no network: nothing to say, not even not loaded.
    """
    _ = home
    loaded = MockConfigEntry(domain="bluetooth", title="Not a scanner")
    loaded.add_to_hass(hass)
    loaded.mock_state(hass, ConfigEntryState.LOADED)
    not_loaded = MockConfigEntry(domain="bluetooth", title="Not one either")
    not_loaded.add_to_hass(hass)

    found = await _read(hass)
    loaded.mock_state(hass, ConfigEntryState.NOT_LOADED)

    titles = {source.title for source in found.sources}
    assert "Not a scanner" not in titles
    assert "Not one either" not in titles
    assert len(found.sources) == 3  # noqa: PLR2004
