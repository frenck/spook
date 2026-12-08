"""Tests for how well an Overkiz box hears its devices, in X-ray.

The box is plain objects in the shape `pyoverkiz` gives, with the values of
Home Assistant's own Overkiz fixtures: see `xray_overkiz.py`.
"""

# pylint: disable=redefined-outer-name
from __future__ import annotations

from datetime import timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import TYPE_CHECKING

from pytest_homeassistant.common import async_fire_time_changed

from homeassistant import const as ha_const
from homeassistant.config_entries import ConfigEntryState
from homeassistant.helpers.dispatcher import async_dispatcher_connect
import pytest

from custom_components.spook.xray.links import SIGNAL_XRAY_LINKS_CHANGED, XrayLinks
from custom_components.spook.xray.links.link import (
    MEDIUM,
    NONE,
    PROBLEM_COULD_NOT_READ,
    PROBLEM_HUB_UNREACHABLE,
    PROBLEM_NOT_LOADED,
    STATUS_UNREACHABLE,
    STRONG,
    UNKNOWN,
    WEAK,
    Links,
    Signal,
    route_of,
)
from custom_components.spook.xray.links.overkiz import OverkizLinks
from custom_components.spook.xray.links.router import LOOK_AGAIN
from tests.xray.links.xray_overkiz import SECOND_BOX, TAHOMA, Overkiz, device

if TYPE_CHECKING:
    from collections.abc import AsyncIterator

    from freezegun.api import FrozenDateTimeFactory

    from homeassistant.core import HomeAssistant

# Past the wait before a change of links is compared.
_PAST_COMPARE = timedelta(seconds=31)

_COMPONENTS = Path(ha_const.__file__).parent / "components"

# From Home Assistant's own fixtures, on one TaHoma.
VENTILATION = f"io://{TAHOMA}/2840629"  # good, 100
KITCHEN_BLINDS = f"io://{TAHOMA}/3248049"  # normal, 58
LIVING_ROOM_BLINDS = f"io://{TAHOMA}/6380765"  # low, 20
BALCONY_WINDOW = f"io://{TAHOMA}/8059108"  # good, -48 dBm
LIGHT_TERRAS = f"io://{TAHOMA}/14608095"  # no word, 28.0
SIREN = f"zigbee://{TAHOMA}/23531/1"  # verylow, -57 dBm
PATIO_SHUTTER = f"rts://{TAHOMA}/16730022"
POD = f"internal://{TAHOMA}/pod/0"


def _home() -> list[SimpleNamespace]:
    """Return a TaHoma with a device of every kind."""
    return [
        device(f"{VENTILATION}#1", word="good", number=100),
        # A part of it, without a word: the part above speaks for both.
        device(f"{VENTILATION}#2", number=88),
        device(KITCHEN_BLINDS, word="normal", number=58),
        device(LIVING_ROOM_BLINDS, word="low", number=20),
        device(f"{BALCONY_WINDOW}#1", word="good", number=-48),
        device(LIGHT_TERRAS, number=28.0),
        device(f"{SIREN}#1", word="verylow", number=-57),
        device(PATIO_SHUTTER, status=None),
        device(POD, status=None),
    ]


@pytest.fixture
async def readers(hass: HomeAssistant) -> AsyncIterator[XrayLinks]:
    """Follow the links of every network, and stop after."""
    readers = XrayLinks(hass)
    readers.async_start()
    yield readers
    readers.async_stop()
    for entry in hass.config_entries.async_entries("overkiz"):
        entry.mock_state(hass, ConfigEntryState.NOT_LOADED)


def _signal(found: Links, node: str) -> Signal:
    """Return the one signal of a device, by the URL its parts share."""
    (signal,) = (signal for signal in found.signals if signal.node == node)
    return signal


async def test_each_word_of_the_box(hass: HomeAssistant, readers: XrayLinks) -> None:
    """Test each word of the box as a strength, with the number as it is.

    A negative number is dBm. Any other is the box's own level: no unit.
    A Zigbee device of the box is a Zigbee signal.
    """
    overkiz = Overkiz(hass, _home())

    found = await readers.async_read()

    assert found.links == ()
    (source,) = found.sources
    assert (source.integration, source.title, source.protocol, source.problem) == (
        "overkiz",
        "TaHoma",
        "io_homecontrol",
        None,
    )
    assert _signal(found, VENTILATION) == Signal(
        protocol="io_homecontrol",
        source="overkiz",
        entry_id=overkiz.entry.entry_id,
        node=VENTILATION,
        device=overkiz.devices[VENTILATION],
        strength=STRONG,
        value=100,
        unit=None,
        rssi=None,
        # The box says nothing of when it measured.
        measured=UNKNOWN,
        status=None,
    )
    assert {
        node: (
            signal.protocol,
            signal.strength,
            signal.value,
            signal.unit,
            signal.rssi,
            signal.status,
        )
        for node in (
            KITCHEN_BLINDS,
            LIVING_ROOM_BLINDS,
            BALCONY_WINDOW,
            LIGHT_TERRAS,
            SIREN,
        )
        for signal in [_signal(found, node)]
    } == {
        KITCHEN_BLINDS: ("io_homecontrol", MEDIUM, 58, None, None, None),
        LIVING_ROOM_BLINDS: ("io_homecontrol", WEAK, 20, None, None, None),
        BALCONY_WINDOW: ("io_homecontrol", STRONG, -48, "dBm", -48, None),
        # Only the number: no strength of Spook's own from it.
        LIGHT_TERRAS: ("io_homecontrol", None, 28.0, None, None, None),
        SIREN: ("zigbee", NONE, -57, "dBm", -57, None),
    }
    # No route: a star, every device straight to its box.
    assert route_of(found.links, [overkiz.devices[KITCHEN_BLINDS]]) == []


async def test_io_verylow_in_dbm(hass: HomeAssistant, readers: XrayLinks) -> None:
    """Test an io device the box barely hears is too weak, with its dBm."""
    # No fixture of Home Assistant has an io device this weak: made up.
    Overkiz(hass, [device(KITCHEN_BLINDS, word="verylow", number=-89)])

    found = await readers.async_read()

    signal = _signal(found, KITCHEN_BLINDS)
    assert (signal.strength, signal.value, signal.unit, signal.rssi) == (
        NONE,
        -89,
        "dBm",
        -89,
    )


async def test_rts_only_listens(hass: HomeAssistant, readers: XrayLinks) -> None:
    """Test an RTS device is listening only, with no signal, and no problem.

    The box of the box, its internal device, is no signal either.
    """
    overkiz = Overkiz(hass, _home())

    found = await readers.async_read()

    (source,) = found.sources
    assert source.listen_only == (overkiz.devices[PATIO_SHUTTER],)
    assert source.problem is None
    assert source.as_dict()["listen_only"] == [overkiz.devices[PATIO_SHUTTER]]
    nodes = {signal.node for signal in found.signals}
    assert PATIO_SHUTTER not in nodes
    assert POD not in nodes
    # One signal per registered device: parts share theirs.
    assert len(found.signals) == len(nodes) == 6  # noqa: PLR2004


async def test_what_is_left_out(hass: HomeAssistant, readers: XrayLinks) -> None:
    """Test a device that says nothing, or Home Assistant has no device for.

    An io device with neither word nor number has nothing to say of how it
    is heard. A number that is no number is none.
    """
    unregistered = f"io://{TAHOMA}/9474368"
    overkiz = Overkiz(
        hass,
        [
            device(KITCHEN_BLINDS),
            device(LIVING_ROOM_BLINDS, word="low", number=True),
        ],
    )
    overkiz.coordinator.data[unregistered] = device(unregistered, word="good")

    found = await readers.async_read()

    assert [(signal.node, signal.value) for signal in found.signals] == [
        (LIVING_ROOM_BLINDS, None)
    ]


async def test_a_box_with_a_cloud_and_a_local_entry(
    hass: HomeAssistant, readers: XrayLinks
) -> None:
    """Test each entry of the same box names its own devices.

    The same URL is registered once per entry: each entry's signals and
    listening devices are its own, never the other entry's.
    """
    cloud = Overkiz(hass, _home())
    local = Overkiz(hass, _home(), api_type="local")

    found = await readers.async_read()

    for overkiz in (cloud, local):
        own = set(overkiz.devices.values())
        signals = [
            signal
            for signal in found.signals
            if signal.entry_id == overkiz.entry.entry_id
        ]
        assert signals
        assert {signal.device for signal in signals} <= own
        (source,) = (
            source
            for source in found.sources
            if source.entry_id == overkiz.entry.entry_id
        )
        assert set(source.listen_only) <= own
        assert source.listen_only


async def test_listening_only_is_of_its_own_network(
    hass: HomeAssistant, readers: XrayLinks
) -> None:
    """Test RTS goes with io-homecontrol or all, never with Zigbee.

    An RTS blind of a TaHoma is no Zigbee device.
    """
    overkiz = Overkiz(hass, _home())
    rts = (overkiz.devices[PATIO_SHUTTER],)

    assert [source.listen_only for source in (await readers.async_read()).sources] == [
        rts
    ]
    io = await readers.async_read("io_homecontrol")
    assert [source.listen_only for source in io.sources] == [rts]
    assert {signal.protocol for signal in io.signals} == {"io_homecontrol"}
    zigbee = await readers.async_read("zigbee")
    assert [source.listen_only for source in zigbee.sources] == [()]
    assert [signal.node for signal in zigbee.signals] == [SIREN]


@pytest.mark.parametrize(
    ("api_type", "status", "unreachable"),
    [
        # The cloud says it: the box cannot reach it.
        ("cloud", "available", True),
        # The local API may say so wrongly: its status says it is there.
        ("local", "available", False),
        # The local API, and its status agrees.
        ("local", "unavailable", True),
    ],
)
async def test_a_device_the_box_cannot_reach(
    hass: HomeAssistant,
    readers: XrayLinks,
    api_type: str,
    status: str,
    unreachable: bool,  # noqa: FBT001
) -> None:
    """Test a device not available is unreachable, with no strength or number.

    The way Home Assistant's own entities say it: the local API may say a
    device is not available while it is (Somfy-TaHoma-Developer-Mode#217).
    """
    Overkiz(
        hass,
        [
            device(
                KITCHEN_BLINDS, word="normal", number=58, available=False, status=status
            )
        ],
        api_type=api_type,
    )

    found = await readers.async_read()

    signal = _signal(found, KITCHEN_BLINDS)
    if unreachable:
        assert (signal.status, signal.strength, signal.value) == (
            STATUS_UNREACHABLE,
            None,
            None,
        )
    else:
        assert (signal.status, signal.strength, signal.value) == (None, MEDIUM, 58)


@pytest.mark.parametrize("reachable_first", [True, False])
async def test_a_part_the_box_cannot_reach(
    hass: HomeAssistant,
    readers: XrayLinks,
    reachable_first: bool,  # noqa: FBT001
) -> None:
    """Test a part that cannot be reached never hides a part that can.

    The box says per part whether it is available. A device is reachable
    while any part of it is, whichever part comes first.
    """
    gone = device(KITCHEN_BLINDS, word="good", number=90, available=False)
    there = device(f"{KITCHEN_BLINDS}#2", word="low")
    Overkiz(hass, [there, gone] if reachable_first else [gone, there])

    found = await readers.async_read()

    signal = _signal(found, KITCHEN_BLINDS)
    assert (signal.status, signal.strength) == (None, WEAK)


async def test_a_silent_part_the_box_reaches(
    hass: HomeAssistant, readers: XrayLinks
) -> None:
    """Test a part the box reaches keeps its device reachable, even silent.

    It says nothing of how it is heard, so there is no signal to give: but
    the device is not out of reach either.
    """
    Overkiz(
        hass,
        [
            device(KITCHEN_BLINDS, word="good", number=90, available=False),
            device(f"{KITCHEN_BLINDS}#2"),
        ],
    )

    found = await readers.async_read()

    assert [
        signal.node for signal in found.signals if signal.node == KITCHEN_BLINDS
    ] == []


async def test_a_box_that_cannot_be_reached(
    hass: HomeAssistant, readers: XrayLinks
) -> None:
    """Test the devices of a box that is down are left out, the rest stays.

    It keeps serving what it heard before: a stale word is no signal.
    """
    other_rts = f"rts://{SECOND_BOX}/16749917"
    overkiz = Overkiz(
        hass,
        [
            *_home(),
            device(f"io://{SECOND_BOX}/9749383", word="normal", number=54),
            device(other_rts, status=None),
        ],
        unreachable={SECOND_BOX},
    )

    found = await readers.async_read()

    assert {signal.node for signal in found.signals} == {
        VENTILATION,
        KITCHEN_BLINDS,
        LIVING_ROOM_BLINDS,
        BALCONY_WINDOW,
        LIGHT_TERRAS,
        SIREN,
    }
    (source,) = found.sources
    assert source.problem is None
    # Listening only is how RTS works, not a word from before: it stays.
    assert set(source.listen_only) == {
        overkiz.devices[PATIO_SHUTTER],
        overkiz.devices[other_rts],
    }


async def test_every_box_that_cannot_be_reached(
    hass: HomeAssistant, readers: XrayLinks
) -> None:
    """Test an entry whose every box is down says so, with nothing read."""
    Overkiz(hass, _home(), unreachable={TAHOMA})

    found = await readers.async_read()

    assert found.signals == ()
    assert [source.problem for source in found.sources] == [PROBLEM_HUB_UNREACHABLE]
    assert [source.listen_only for source in found.sources] == [()]


async def test_an_update_that_failed(hass: HomeAssistant, readers: XrayLinks) -> None:
    """Test a failed update says the box cannot be reached, until one works.

    The coordinator keeps the last word of every device, and no gateway
    has to be down for it: a local box that stops answering looks like this.
    """
    overkiz = Overkiz(hass, _home())
    overkiz.coordinator.last_update_success = False

    found = await readers.async_read()

    assert found.signals == ()
    assert [source.problem for source in found.sources] == [PROBLEM_HUB_UNREACHABLE]

    overkiz.coordinator.last_update_success = True

    found = await readers.async_read()

    assert found.signals
    assert [source.problem for source in found.sources] == [None]


@pytest.mark.parametrize(
    "broken",
    [
        # Nothing on the entry at all.
        None,
        # Data without its coordinator.
        SimpleNamespace(),
        # A coordinator without its devices.
        SimpleNamespace(coordinator=SimpleNamespace(unreachable_gateways=set())),
        # A coordinator without the boxes it cannot reach.
        SimpleNamespace(coordinator=SimpleNamespace(data={})),
    ],
)
async def test_what_it_cannot_read(
    hass: HomeAssistant, readers: XrayLinks, broken: object
) -> None:
    """Test a box that is not where Spook reads it says so, never more."""
    overkiz = Overkiz(hass, _home())
    overkiz.entry.runtime_data = broken

    found = await readers.async_read()

    assert found.signals == ()
    assert [source.problem for source in found.sources] == [PROBLEM_COULD_NOT_READ]


async def test_a_device_of_another_shape(
    hass: HomeAssistant, readers: XrayLinks
) -> None:
    """Test a device without its identifier, or its states, is unread."""
    overkiz = Overkiz(hass, _home())
    overkiz.coordinator.data[KITCHEN_BLINDS].states = None

    found = await readers.async_read()

    assert [source.problem for source in found.sources] == [PROBLEM_COULD_NOT_READ]

    overkiz.coordinator.data[KITCHEN_BLINDS].identifier = None

    found = await readers.async_read()

    assert [source.problem for source in found.sources] == [PROBLEM_COULD_NOT_READ]


async def test_not_loaded(hass: HomeAssistant, readers: XrayLinks) -> None:
    """Test a box set up, but not loaded, says so."""
    overkiz = Overkiz(hass, _home())
    overkiz.entry.mock_state(hass, ConfigEntryState.NOT_LOADED)

    found = await readers.async_read()

    assert found.signals == ()
    assert [source.problem for source in found.sources] == [PROBLEM_NOT_LOADED]


async def test_ticks_when_the_box_has_news(
    hass: HomeAssistant,
    readers: XrayLinks,  # noqa: ARG001 # pylint: disable=unused-argument
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test another word ticks for its device, and a box going down too.

    Heard when the reader looks again: it never listens to the coordinator.
    """
    ticks: list[set[str]] = []
    async_dispatcher_connect(hass, SIGNAL_XRAY_LINKS_CHANGED, ticks.append)
    overkiz = Overkiz(hass, _home())

    async def settle() -> None:
        freezer.tick(_PAST_COMPARE)
        async_fire_time_changed(hass)
        await hass.async_block_till_done()

    async def look_again() -> None:
        freezer.tick(LOOK_AGAIN)
        async_fire_time_changed(hass)
        await settle()

    await settle()
    ticks.clear()

    overkiz.coordinator.data[KITCHEN_BLINDS].states["core:DiscreteRSSILevelState"] = (
        "low"
    )
    await look_again()
    assert ticks == [{overkiz.devices[KITCHEN_BLINDS]}]

    ticks.clear()
    overkiz.coordinator.unreachable_gateways.add(TAHOMA)
    await look_again()
    devices = set().union(*ticks)
    assert overkiz.devices[PATIO_SHUTTER] in devices
    assert overkiz.devices[KITCHEN_BLINDS] in devices


async def test_looks_again_and_never_starts_a_poll(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a reader looks again on its own timer, and stops when told.

    It never listens to the coordinator: the first listener starts its
    polling, and that would ask the box.
    """
    overkiz = Overkiz(hass, _home())
    heard: list[None] = []
    reader = OverkizLinks(hass, overkiz.entry, lambda: heard.append(None))
    reader.async_start()

    assert not overkiz.coordinator.listeners
    freezer.tick(LOOK_AGAIN)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()
    assert heard == [None]

    reader.async_stop()
    freezer.tick(LOOK_AGAIN)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()
    assert heard == [None]
    overkiz.entry.mock_state(hass, ConfigEntryState.NOT_LOADED)


@pytest.mark.parametrize(
    ("path", "premise"),
    [
        # Where Home Assistant keeps the coordinator.
        (("overkiz", "__init__.py"), "    coordinator: OverkizDataUpdateCoordinator\n"),
        (
            ("overkiz", "__init__.py"),
            "    entry.runtime_data = HomeAssistantOverkizData(\n",
        ),
        # The boxes it cannot reach, and that they keep serving old states.
        (("overkiz", "coordinator.py"), "        self.unreachable_gateways: set[str]"),
        # How it registers a device, and a box.
        (
            ("overkiz", "entity.py"),
            "identifiers={(DOMAIN, self.device.identifier.base_device_url)},\n",
        ),
        (("overkiz", "__init__.py"), "identifiers={(DOMAIN, gateway.id)},\n"),
        # How it tells the API it talks to.
        (("overkiz", "const.py"), 'CONF_API_TYPE: Final = "api_type"\n'),
        # The workaround for the local API, mirrored by the reader.
        (
            ("overkiz", "entity.py"),
            "if self.coordinator.client.server_config.api_type != APIType.LOCAL:\n",
        ),
    ],
)
def test_home_assistant_keeps_it_where_spook_reads(
    path: tuple[str, ...], premise: str
) -> None:
    """Test the installed Home Assistant still has what the reader rests on."""
    assert premise in _COMPONENTS.joinpath(*path).read_text()
