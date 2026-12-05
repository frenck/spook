"""Spook's Thread tools, on Home Assistant's own integrations.

Thread is set up for real, with its real dataset store. The border routers
on mDNS are records in the real cache of a made-up zeroconf, read by
Thread's own reader. The host's routes are what a made-up pyroute2 hands
Thread's own diagnostics. The OpenThread Border Router is a real config
entry, with only the calls of its REST client answered here.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from dataclasses import dataclass, field
import socket
import struct
from typing import TYPE_CHECKING, Any, Self
from unittest.mock import AsyncMock, MagicMock, patch

import python_otbr_api
from pytest_homeassistant.common import MockConfigEntry
from zeroconf import DNSAddress, DNSPointer, DNSService, DNSText

from homeassistant.components.thread import async_add_dataset
from homeassistant.components.thread.dataset_store import async_get_store
from homeassistant.config_entries import ConfigEntryState
from homeassistant.setup import async_setup_component
import pytest

if TYPE_CHECKING:
    import threading
    from collections.abc import Awaitable, Callable, Iterator

    from homeassistant.core import HomeAssistant

THREAD = "thread"
OTBR = "otbr"
OTBR_URL = "http://core-openthread-border-router:8081"

# The network of Home Assistant's own border router. Its network key is the
# well-known default of the Thread web UI, so Home Assistant raises a repair
# for it.
HOME_NAME = "Home"
# With letters in it: the border router's REST API writes it in capitals,
# mDNS and the dataset store in small letters.
HOME_EXTENDED_PAN_ID = "dead00beef00cafe"
HOME_KEY = "00112233445566778899aabbccddeeff"
HOME_PSKC = "a1b2c3d4e5f60718293a4b5c6d7e8f90"

# A network a Google speaker formed.
NEST_NAME = "NEST-PAN-1A2B"
NEST_EXTENDED_PAN_ID = "feedface00c0ffee"
NEST_KEY = "f0e1d2c3b4a5968778695a4b3c2d1e0f"
NEST_PSKC = "0918273645546372819a0b1c2d3e4f5a"

# Home Assistant's own border router.
OTBR_EXTENDED_ADDRESS = "aeeb2f594b570bbf"
OTBR_BORDER_AGENT_ID = "230cfe2c0b6a4d07a0ea81d6f8e4c2b1"
OTBR_SERVER = "core-openthread-border-router.local."
OTBR_ADDRESS = "fd11::1"
# Its link-local address: the one router advertisements come from, so the
# host routes into the network via it.
OTBR_LINK_LOCAL = "fe80::acee:2f59:4b57:bbf"

NEST_EXTENDED_ADDRESS = "0102030405060708"
NEST_SERVER = "nest-hub.local."
NEST_ADDRESS = "fd22::1"

# The record types and class of DNS, by their numbers in RFC 1035 and 3596.
_TYPE_PTR = 12
_TYPE_TXT = 16
_TYPE_AAAA = 28
_TYPE_SRV = 33
_CLASS_IN = 1

# The prefix Home Assistant's border router announces to the host, the
# off-mesh routable one, and the mesh-local prefix of its network.
HOME_PREFIX = "fd8f:5c3a:1b2e:1::"
HOME_MESH_LOCAL_PREFIX = "fd11:aaaa::"


def _tlv(tag: int, value: bytes) -> bytes:
    """Return one TLV of a dataset."""
    return bytes([tag, len(value)]) + value


def dataset_tlv(  # noqa: PLR0913  # pylint: disable=too-many-arguments
    name: str,
    *,
    extended_pan_id: str,
    channel: int,
    pan_id: int,
    key: str,
    pskc: str,
    mesh_local_prefix: str,
) -> str:
    """Return a whole active dataset, as hex, the way a border router hands one out."""
    return (
        _tlv(14, struct.pack("!Q", 1 << 16))
        + _tlv(0, bytes([0]) + channel.to_bytes(2, "big"))
        + _tlv(1, pan_id.to_bytes(2, "big"))
        + _tlv(2, bytes.fromhex(extended_pan_id))
        + _tlv(3, name.encode())
        + _tlv(4, bytes.fromhex(pskc))
        + _tlv(5, bytes.fromhex(key))
        + _tlv(7, bytes.fromhex(mesh_local_prefix))
        + _tlv(12, bytes.fromhex("02a0f7f8"))
    ).hex()


HOME_TLV = dataset_tlv(
    HOME_NAME,
    extended_pan_id=HOME_EXTENDED_PAN_ID,
    channel=15,
    pan_id=0x1234,
    key=HOME_KEY,
    pskc=HOME_PSKC,
    mesh_local_prefix="fd11aaaa00000000",
)
NEST_TLV = dataset_tlv(
    NEST_NAME,
    extended_pan_id=NEST_EXTENDED_PAN_ID,
    channel=20,
    pan_id=0xABCD,
    key=NEST_KEY,
    pskc=NEST_PSKC,
    mesh_local_prefix="fd22bbbb00000000",
)

# What may never be in an answer.
SECRETS = (HOME_KEY, HOME_PSKC, NEST_KEY, NEST_PSKC, HOME_TLV, NEST_TLV)


def add_router(  # noqa: PLR0913  # pylint: disable=too-many-arguments
    zeroconf: MagicMock,
    *,
    instance: str,
    server: str,
    addresses: list[str],
    extended_address: str,
    extended_pan_id: str,
    network_name: str,
    vendor: str,
    model: str,
    border_agent_id: str | None = None,
    configured: bool = True,
) -> None:
    """Put a border router in the mDNS cache, the way it announces itself.

    A border router of Home Assistant without an active timestamp is one
    that forms no network: Thread calls it unconfigured.
    """
    name = f"{instance}._meshcop._udp.local."
    properties = {
        b"nn": network_name.encode(),
        b"xp": bytes.fromhex(extended_pan_id),
        b"xa": bytes.fromhex(extended_address),
        b"vn": vendor.encode(),
        b"mn": model.encode(),
        b"tv": b"1.3.0",
    }
    if border_agent_id is not None:
        properties[b"id"] = bytes.fromhex(border_agent_id)
    if configured:
        properties[b"at"] = bytes(8)
    text = b"".join(
        bytes([len(key) + 1 + len(value)]) + key + b"=" + value
        for key, value in properties.items()
    )

    zeroconf.zeroconf.cache.async_add_records(
        [
            DNSPointer("_meshcop._udp.local.", _TYPE_PTR, _CLASS_IN, 4500, name),
            DNSService(name, _TYPE_SRV, _CLASS_IN, 120, 0, 0, 49154, server),
            DNSText(name, _TYPE_TXT, _CLASS_IN, 4500, text),
            *(
                DNSAddress(
                    server,
                    _TYPE_AAAA,
                    _CLASS_IN,
                    120,
                    socket.inet_pton(socket.AF_INET6, address),
                )
                for address in addresses
            ),
        ]
    )


@dataclass
class Host:
    """The routes and neighbours of the host, as pyroute2 reads them.

    `error` is raised instead, the way pyroute2 fails on a host without
    netlink.
    """

    routes: list[dict[str, Any]] = field(
        default_factory=lambda: [
            {
                "family": 10,
                "dst_len": 64,
                "dst": HOME_PREFIX,
                "gateway": OTBR_LINK_LOCAL,
                "nh_gateway": None,
                "metrics": 1024,
                "priority": 100,
            }
        ]
    )
    neighbours: list[dict[str, Any]] = field(
        default_factory=lambda: [
            {
                "dst": OTBR_LINK_LOCAL,
                "lladdr": "aa:bb:cc:dd:ee:ff",
                "state": 2,
                "probes": 0,
            }
        ]
    )
    error: Exception | None = None
    # Set to have reading hang until it is set, the way netlink can.
    hang: threading.Event | None = None
    # How many times pyroute2 was opened.
    opened: int = 0

    def ndb(self) -> MagicMock:
        """Return the NDB pyroute2 opens, or fail to open."""
        self.opened += 1
        if self.hang is not None:
            self.hang.wait(10)
        if self.error is not None:
            raise self.error

        ndb = MagicMock()
        ndb.__enter__.return_value = ndb
        ndb.routes = [MagicMock(**route) for route in self.routes]
        ndb.neighbours = [MagicMock(**neighbour) for neighbour in self.neighbours]
        return ndb


@pytest.fixture
def host() -> Iterator[Host]:
    """Return the host's routes, and hand them to Thread's diagnostics."""
    made_up = Host()
    with patch("pyroute2.NDB", side_effect=made_up.ndb):
        yield made_up
    # Never leave a read hanging in the executor past the test.
    if made_up.hang is not None:
        made_up.hang.set()


@pytest.fixture
async def thread(
    hass: HomeAssistant, mock_async_zeroconf: MagicMock, host: Host
) -> MockConfigEntry:
    """Set Thread up, with the networks Home Assistant knows and the routers it sees."""
    _ = mock_async_zeroconf, host
    entry = MockConfigEntry(domain=THREAD, title="Thread")
    entry.add_to_hass(hass)
    assert await async_setup_component(hass, THREAD, {})
    await hass.async_block_till_done()
    return entry


@dataclass
class BorderRouter:
    """What the REST API of Home Assistant's own border router answers.

    A value, or an exception to fail with, by method of the client.
    """

    answers: dict[str, Any] = field(
        default_factory=lambda: {
            "get_border_agent_id": bytes.fromhex(OTBR_BORDER_AGENT_ID),
            "get_extended_address": bytes.fromhex(OTBR_EXTENDED_ADDRESS),
            "get_active_dataset_tlvs": bytes.fromhex(HOME_TLV),
            "get_active_dataset": python_otbr_api.ActiveDataSet(
                channel=15,
                extended_pan_id=HOME_EXTENDED_PAN_ID.upper(),
                network_name=HOME_NAME,
                pan_id=0x1234,
                network_key=HOME_KEY,
                psk_c=HOME_PSKC,
            ),
            "get_coprocessor_version": "SL-OPENTHREAD/2.4.4.0_GitHub-7074a43e4",
        }
    )

    def answer(self, method: str) -> AsyncMock:
        """Return the call of one method, answered from `answers`."""

        async def _answer(*_args: Any, **_kwargs: Any) -> Any:
            answer = self.answers[method]
            if callable(answer):
                answer = await answer()
            if isinstance(answer, Exception):
                raise answer
            return answer

        return AsyncMock(side_effect=_answer)

    @classmethod
    def patched(cls) -> Iterator[Self]:
        """Answer the client's calls for as long as this is open."""
        made_up = cls()
        with patch.multiple(
            python_otbr_api.OTBR,
            **{method: made_up.answer(method) for method in made_up.answers},
        ):
            yield made_up


@pytest.fixture
def border_router() -> Iterator[BorderRouter]:
    """Return what Home Assistant's own border router answers."""
    yield from BorderRouter.patched()


@pytest.fixture
def make_otbr(
    hass: HomeAssistant, border_router: BorderRouter
) -> Iterator[Callable[[], Awaitable[MockConfigEntry]]]:
    """Return a way to set Home Assistant's own border router up.

    It hands Thread its dataset when it sets up, the way it does. Thread
    then looks on mDNS whether it is the only border router around, to
    make its network preferred: not here, that is up to the test.
    """
    _ = border_router

    async def _make() -> MockConfigEntry:
        entry = MockConfigEntry(
            domain=OTBR,
            title="OpenThread Border Router",
            data={"url": OTBR_URL},
            unique_id=OTBR_BORDER_AGENT_ID,
        )
        entry.add_to_hass(hass)
        assert await async_setup_component(hass, OTBR, {})
        await hass.async_block_till_done()
        assert entry.state is ConfigEntryState.LOADED
        return entry

    with patch(
        "homeassistant.components.thread.dataset_store.BORDER_AGENT_DISCOVERY_TIMEOUT",
        0,
    ):
        yield _make


async def add_nest_network(hass: HomeAssistant) -> None:
    """Have Home Assistant know the network of the Google speaker, as Google shares it."""
    await async_add_dataset(hass, "Google", NEST_TLV)


async def dataset_id(hass: HomeAssistant, network_name: str) -> str:
    """Return the ID of the dataset Home Assistant keeps of a network."""
    store = await async_get_store(hass)
    return next(
        entry.id
        for entry in store.datasets.values()
        if entry.network_name == network_name
    )


async def prefer(hass: HomeAssistant, network_name: str) -> None:
    """Make a network preferred, the way Thread's settings do."""
    store = await async_get_store(hass)
    store.preferred_dataset = await dataset_id(hass, network_name)


async def preferred(hass: HomeAssistant) -> str | None:
    """Return the ID of the dataset of the preferred network."""
    return (await async_get_store(hass)).preferred_dataset


def add_home_router(zeroconf: MagicMock) -> None:
    """Put Home Assistant's own border router in the mDNS cache."""
    add_router(
        zeroconf,
        instance="HomeAssistant OpenThreadBorderRouter #0BBF",
        server=OTBR_SERVER,
        addresses=[OTBR_ADDRESS, OTBR_LINK_LOCAL],
        extended_address=OTBR_EXTENDED_ADDRESS,
        extended_pan_id=HOME_EXTENDED_PAN_ID,
        network_name=HOME_NAME,
        vendor="HomeAssistant",
        model="OpenThreadBorderRouter",
        border_agent_id=OTBR_BORDER_AGENT_ID,
    )


def add_nest_router(zeroconf: MagicMock) -> None:
    """Put the Google speaker in the mDNS cache."""
    add_router(
        zeroconf,
        instance="Google Nest Hub #1234",
        server=NEST_SERVER,
        addresses=[NEST_ADDRESS],
        extended_address=NEST_EXTENDED_ADDRESS,
        extended_pan_id=NEST_EXTENDED_PAN_ID,
        network_name=NEST_NAME,
        vendor="Google Inc.",
        model="Google Nest Hub",
    )
