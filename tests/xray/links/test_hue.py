"""Tests for whether the devices of a Hue Bridge reach it, in X-ray.

The bridge is `aiohue`'s real controllers on a trimmed copy of Home
Assistant's own Hue fixture, and a change comes as an event on its event
stream: see `xray_hue.py`.
"""

# pylint: disable=redefined-outer-name
from __future__ import annotations

from datetime import timedelta
from importlib.metadata import version
import json
from pathlib import Path
from types import SimpleNamespace
from typing import TYPE_CHECKING

from pytest_homeassistant.common import MockConfigEntry, async_fire_time_changed

from aiohue.v2.controllers.events import EventType
from homeassistant import const as ha_const
from homeassistant.config_entries import ConfigEntryState
from homeassistant.helpers import device_registry as dr
from homeassistant.util import dt as dt_util
import pytest

from custom_components.spook.xray.links import SIGNAL_XRAY_LINKS_CHANGED, XrayLinks
from custom_components.spook.xray.links.link import (
    PROBLEM_BRIDGE_TOO_OLD,
    PROBLEM_COULD_NOT_READ,
    STATUS_ISSUE,
    STATUS_ONE_WAY,
    STATUS_REACHED,
    STATUS_UNREACHABLE,
    UNKNOWN,
    WEAK,
    Links,
    Measured,
    Signal,
    route_of,
)
from custom_components.spook.xray.links.hue import HueLinks
from tests.dispatcher_helpers import listen
from tests.xray.links.xray_hue import (
    BRIDGE,
    BUTTON,
    CEILING,
    DIMMER,
    FLOOR_LAMP,
    MAC,
    SOCKET,
    STRIP,
    Hue,
    stream,
)

if TYPE_CHECKING:
    from collections.abc import AsyncIterator

    from freezegun.api import FrozenDateTimeFactory

    from homeassistant.core import HomeAssistant

# Past the wait before a change of links is compared.
_PAST_COMPARE = timedelta(seconds=31)

_COMPONENTS = Path(ha_const.__file__).parent / "components"


@pytest.fixture
async def readers(hass: HomeAssistant) -> AsyncIterator[XrayLinks]:
    """Follow the links of every network, and stop after."""
    readers = XrayLinks(hass)
    readers.async_start()
    yield readers
    readers.async_stop()
    for entry in hass.config_entries.async_entries("hue"):
        entry.mock_state(hass, ConfigEntryState.NOT_LOADED)


def _signal(found: Links, hue_device: str) -> Signal:
    """Return the one signal of a Hue device."""
    (signal,) = (signal for signal in found.signals if signal.node == MAC[hue_device])
    return signal


async def test_no_now_while_the_stream_is_down(
    hass: HomeAssistant, readers: XrayLinks
) -> None:
    """Test the last word heard is no word of now, while the stream is down.

    Home Assistant keeps the last word, and so does X-ray: since when, nobody
    knows. Connected again, the word is of now again.
    """
    hue = Hue(hass)
    await hue.async_load()
    stream(hue.api, connected=False)

    found = await readers.async_read()

    assert _signal(found, FLOOR_LAMP).measured == UNKNOWN
    assert _signal(found, FLOOR_LAMP).status == STATUS_REACHED

    stream(hue.api, connected=True)

    assert (await readers.async_read()).signals[0].measured.exact is True


@pytest.mark.usefixtures("freezer")
async def test_each_word_of_the_bridge(hass: HomeAssistant, readers: XrayLinks) -> None:
    """Test each word the bridge has for a device, as a status and a strength.

    Connected says it arrives, not how well: no strength. Disconnected is a
    lamp switched off at the wall as often as one gone: no strength either.
    """
    hue = Hue(hass)
    await hue.async_load(
        **{
            CEILING: "connectivity_issue",
            STRIP: "unidirectional_incoming",
            SOCKET: "disconnected",
        }
    )

    found = await readers.async_read()

    assert found.links == ()
    (source,) = found.sources
    assert (source.integration, source.title, source.protocol, source.problem) == (
        "hue",
        "Hue Bridge",
        "zigbee",
        None,
    )
    assert _signal(found, FLOOR_LAMP) == Signal(
        protocol="zigbee",
        source="hue",
        entry_id=hue.entry.entry_id,
        node=MAC[FLOOR_LAMP],
        device=hue.devices[FLOOR_LAMP],
        strength=None,
        value=None,
        unit=None,
        rssi=None,
        # What the bridge says now, pushed as it changes.
        measured=Measured(dt_util.utcnow(), exact=True),
        status=STATUS_REACHED,
    )
    assert {
        hue_device: (signal.strength, signal.status)
        for hue_device in (FLOOR_LAMP, CEILING, STRIP, SOCKET, DIMMER)
        for signal in [_signal(found, hue_device)]
    } == {
        FLOOR_LAMP: (None, STATUS_REACHED),
        CEILING: (None, STATUS_ISSUE),
        STRIP: (WEAK, STATUS_ONE_WAY),
        SOCKET: (None, STATUS_UNREACHABLE),
        DIMMER: (None, STATUS_REACHED),
    }
    assert _signal(found, SOCKET).as_dict()["status"] == "unreachable"
    # No route: the bridge says nothing about the way.
    assert route_of(found.links, [hue.devices[CEILING]]) == []


async def test_a_device_another_entry_knows_too(
    hass: HomeAssistant, readers: XrayLinks
) -> None:
    """Test a device is the one of this bridge's entry, not another's.

    Identifiers are only unique per entry: another entry, registered first,
    may know a device by the same Hue device ID.
    """
    other = MockConfigEntry(domain="hue", title="Old Hue Bridge")
    other.add_to_hass(hass)
    dr.async_get(hass).async_get_or_create(
        config_entry_id=other.entry_id,
        identifiers={("hue", FLOOR_LAMP)},
        name=FLOOR_LAMP,
    )
    hue = Hue(hass)
    await hue.async_load()

    found = await readers.async_read()

    assert _signal(found, FLOOR_LAMP).device == hue.devices[FLOOR_LAMP]


async def test_what_is_left_out(hass: HomeAssistant, readers: XrayLinks) -> None:
    """Test the bridge itself, a device still joining and one unknown are left out.

    The bridge has a Zigbee connectivity of its own: it reaches itself. The
    button is the bridge's, but Home Assistant has no device for it.
    """
    hue = Hue(hass)
    await hue.async_load(**{DIMMER: "pending_discovery"})

    found = await readers.async_read()

    assert {signal.device for signal in found.signals} == {
        hue.devices[FLOOR_LAMP],
        hue.devices[CEILING],
        hue.devices[STRIP],
        hue.devices[SOCKET],
    }
    assert hue.devices[BRIDGE] not in {signal.device for signal in found.signals}
    assert MAC[BUTTON] not in {signal.node for signal in found.signals}


async def test_a_first_bridge_is_too_old(
    hass: HomeAssistant, readers: XrayLinks
) -> None:
    """Test a bridge on the old API says it is too old, once, with nothing read."""
    hue = Hue(hass, api_version=1)
    await hue.async_load()

    found = await readers.async_read()

    assert found.signals == ()
    assert [source.problem for source in found.sources] == [PROBLEM_BRIDGE_TOO_OLD]


@pytest.mark.parametrize(
    "broken",
    [
        # No bridge on the entry at all.
        None,
        # A bridge without its API.
        SimpleNamespace(api_version=2),
        # An API without its sensors.
        SimpleNamespace(api_version=2, api=SimpleNamespace()),
        # Connectivity that is no list of resources.
        SimpleNamespace(
            api_version=2,
            api=SimpleNamespace(
                sensors=SimpleNamespace(
                    zigbee_connectivity=SimpleNamespace(
                        items=None, subscribe=lambda _callback: lambda: None
                    )
                ),
                config=SimpleNamespace(bridge_device=SimpleNamespace(id=BRIDGE)),
            ),
        ),
    ],
)
async def test_what_it_cannot_read(
    hass: HomeAssistant, readers: XrayLinks, broken: object
) -> None:
    """Test a bridge that is not where Spook reads it says so, never more."""
    hue = Hue(hass)
    await hue.async_load()
    hue.entry.runtime_data = broken

    found = await readers.async_read()

    assert found.signals == ()
    assert [source.problem for source in found.sources] == [PROBLEM_COULD_NOT_READ]


async def test_a_resource_of_another_shape(
    hass: HomeAssistant, readers: XrayLinks
) -> None:
    """Test a resource without an owner, or a bridge not found yet, is unread."""
    hue = Hue(hass)
    await hue.async_load()
    (resource, *_) = hue.api.sensors.zigbee_connectivity
    resource.owner = None

    found = await readers.async_read()

    assert [source.problem for source in found.sources] == [PROBLEM_COULD_NOT_READ]


async def test_a_bridge_not_found_yet(hass: HomeAssistant, readers: XrayLinks) -> None:
    """Test an API that has not found its own bridge device is unread.

    Without it, the bridge would be a device of its own network.
    """
    hue = Hue(hass)
    await hue.async_load()
    hue.entry.runtime_data.api.config = SimpleNamespace()

    found = await readers.async_read()

    assert [source.problem for source in found.sources] == [PROBLEM_COULD_NOT_READ]


async def test_ticks_when_the_bridge_says_another_word(
    hass: HomeAssistant,
    readers: XrayLinks,  # noqa: ARG001 # pylint: disable=unused-argument
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a device the bridge loses ticks, and one that comes back too.

    Connected and disconnected both have no strength: the status is the
    word that changed.
    """
    ticks: list[set[str]] = []
    listen(hass, SIGNAL_XRAY_LINKS_CHANGED, ticks.append)
    hue = Hue(hass)
    await hue.async_load()

    async def settle() -> None:
        freezer.tick(_PAST_COMPARE)
        async_fire_time_changed(hass)
        await hass.async_block_till_done()

    await settle()
    ticks.clear()

    await hue.async_say(SOCKET, "disconnected")
    await settle()
    assert ticks == [{hue.devices[SOCKET]}]

    ticks.clear()
    await hue.async_say(SOCKET, "connected")
    await settle()
    assert ticks == [{hue.devices[SOCKET]}]


async def test_ticks_when_the_stream_goes_and_comes_back(
    hass: HomeAssistant,
    readers: XrayLinks,  # noqa: ARG001 # pylint: disable=unused-argument
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test the stream going and coming back ticks every device of the bridge.

    No word changed, but none is of now any more: an open page has to learn
    it says the last word. Back, the words are of now again.
    """
    ticks: list[set[str]] = []
    listen(hass, SIGNAL_XRAY_LINKS_CHANGED, ticks.append)
    hue = Hue(hass)
    await hue.async_load()
    every_device = {
        hue.devices[hue_device]
        for hue_device in (FLOOR_LAMP, CEILING, STRIP, SOCKET, DIMMER)
    }

    async def settle() -> None:
        freezer.tick(_PAST_COMPARE)
        async_fire_time_changed(hass)
        await hass.async_block_till_done()

    await settle()
    ticks.clear()

    stream(hue.api, connected=False)
    hue.api.events.emit(EventType.DISCONNECTED)
    await settle()
    assert ticks == [every_device]

    ticks.clear()
    stream(hue.api, connected=True)
    hue.api.events.emit(EventType.RECONNECTED)
    await settle()
    assert ticks == [every_device]


async def test_stops_listening(hass: HomeAssistant) -> None:
    """Test a reader stopped no longer hears the bridge."""
    hue = Hue(hass)
    await hue.async_load()
    heard: list[None] = []
    reader = HueLinks(hass, hue.entry, lambda: heard.append(None))
    reader.async_start()

    await hue.async_say(SOCKET, "disconnected")
    assert heard == [None]

    hue.api.events.emit(EventType.DISCONNECTED)
    assert heard == [None, None]

    reader.async_stop()
    await hue.async_say(SOCKET, "connected")
    hue.api.events.emit(EventType.RECONNECTED)
    assert heard == [None, None]
    hue.entry.mock_state(hass, ConfigEntryState.NOT_LOADED)


@pytest.mark.parametrize(
    ("path", "premise"),
    [
        # Where Home Assistant keeps the bridge, and which API it speaks.
        (("hue", "bridge.py"), "type HueConfigEntry = ConfigEntry[HueBridge]\n"),
        (("hue", "bridge.py"), "        self.config_entry.runtime_data = self\n"),
        (("hue", "bridge.py"), "    def api_version(self) -> int:\n"),
        (
            ("hue", "bridge.py"),
            "            self.api = HueBridgeV2(self.host, app_key)\n",
        ),
        # How it registers a Hue device.
        (("hue", "v2", "device.py"), "identifiers = {(DOMAIN, hue_resource.id)}\n"),
        # It follows the connectivity itself, for availability.
        (
            ("hue", "v2", "entity.py"),
            "self.bridge.api.sensors.zigbee_connectivity.subscribe(\n",
        ),
    ],
)
def test_home_assistant_keeps_it_where_spook_reads(
    path: tuple[str, ...], premise: str
) -> None:
    """Test the installed Home Assistant still has what the reader rests on."""
    assert premise in _COMPONENTS.joinpath(*path).read_text()


def test_aiohue_is_the_one_home_assistant_runs() -> None:
    """Test the aiohue the tests build with is the one Home Assistant's Hue uses.

    When Home Assistant moves to another, check the reader against it, then
    pin that one in `pyproject.toml`. On the development branch it is the one
    that branch asks for, so the reader is tested against it ahead of time.
    """
    manifest = json.loads(_COMPONENTS.joinpath("hue", "manifest.json").read_text())
    assert f"aiohue=={version('aiohue')}" in manifest["requirements"], (
        "Home Assistant moved to another aiohue: check X-ray's Hue reader "
        "against it, and pin that one."
    )
