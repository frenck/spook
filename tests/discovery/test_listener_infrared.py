"""Tests for discovery's ears for infrared.

Home Assistant's own infrared integration, its stand-in receiver, and frames
the library Home Assistant ships encodes, as a remote control sends them.
"""

# pylint: disable=redefined-outer-name,protected-access
from __future__ import annotations

from datetime import timedelta
import json
from typing import TYPE_CHECKING, Any

from infrared_protocols.codes.lg.tv import LGTVCode
from infrared_protocols.codes.nad.amplifier import NADAmplifierCode
from infrared_protocols.commands.daikin_ac import DaikinAcMode
from infrared_protocols.commands.daikin_arc import DaikinArcCommand
from infrared_protocols.commands.gree_ac import GreeAcCommand, GreeAcMode
from infrared_protocols.commands.lg_ac import LgAcCommand, LgAcMode
from infrared_protocols.commands.nec import NECCommand
import pytest
from pytest_homeassistant.common import async_fire_time_changed
from pytest_homeassistant.components.infrared.common import (
    MockInfraredEmitterEntity,
    MockInfraredReceiverEntity,
)

from homeassistant.components.infrared import DATA_COMPONENT, InfraredReceivedSignal
from homeassistant.setup import async_setup_component

from custom_components.spook.discovery import infrared as discovery_infrared
from custom_components.spook.discovery.entries import CatalogEntry, InfraredRule
from custom_components.spook.discovery.infrared import InfraredServiceInfo
from custom_components.spook.discovery.listeners.infrared import (
    BURST_SECONDS,
    MOST_BURSTS,
    SHORTEST_FRAME,
    InfraredListener,
)
from custom_components.spook.discovery.schema import INFRARED_FRAME_DECODERS

from .helpers import FIXTURES

if TYPE_CHECKING:
    from collections.abc import AsyncIterator

    from freezegun.api import FrozenDateTimeFactory

    from homeassistant.core import HomeAssistant

    from .conftest import Discovery

GREE = CatalogEntry(
    domain="gree_infrared",
    repository=None,
    name="Gree Infrared",
    device="Air conditioner that speaks Gree's protocol",
    card_per_integration=True,
    infrared=(InfraredRule(kind="F", decoders=("GreeAcCommand",)),),
)

# NAD has no integration yet. Its table stands in for the address rules the
# catalog will have: a minute for two buttons, five for three with one only
# NAD sends.
NAD = CatalogEntry(
    domain="nad_infrared",
    repository=None,
    name="NAD Infrared",
    device="NAD amplifier",
    card_per_integration=True,
    infrared=(
        InfraredRule(
            kind="A",
            decoders=("NECCommand",),
            address=0x7C87,
            codes=("nad.amplifier.NADAmplifierCode",),
            commands=2,
        ),
    ),
)
NAD_EXCLUSIVE = CatalogEntry(
    domain="nad_infrared",
    repository=None,
    name="NAD Infrared",
    device="NAD amplifier",
    card_per_integration=True,
    infrared=(
        InfraredRule(
            kind="B",
            decoders=("NECCommand",),
            address=0x7C87,
            codes=("nad.amplifier.NADAmplifierCode",),
            commands=3,
            exclusive=("ZONE_POWER_ON",),
        ),
    ),
)

LG = CatalogEntry(
    domain="lg_infrared",
    repository=None,
    name="LG Infrared",
    device="Air conditioner (LG protocol)",
    card_per_integration=True,
    infrared=(InfraredRule(kind="F", decoders=("LgAcCommand", "LgAcFixedCommand")),),
)

# Both of LG's: the air conditioner and the TV, each with its own word for
# what was heard.
LG_BOTH = CatalogEntry(
    domain="lg_infrared",
    repository=None,
    name="LG Infrared",
    device="Something of LG's",
    card_per_integration=True,
    infrared=(
        InfraredRule(
            kind="F",
            decoders=("LgAcCommand", "LgAcFixedCommand"),
            device="Air conditioner (LG protocol)",
        ),
        InfraredRule(
            kind="B",
            decoders=("NECCommand",),
            address=0xFB04,
            codes=("lg.tv.LGTVCode",),
            commands=3,
            exclusive=("HDMI_2",),
            device="LG TV",
            emitter=False,
        ),
    ),
)

# Not in the catalog. Daikin's ARC remotes speak a protocol whose decoder
# joins the bursts a receiver split one press into. The four decoders the
# catalog names cannot do that yet.
DAIKIN_ARC = CatalogEntry(
    domain="daikin_arc_infrared",
    repository=None,
    name="Daikin ARC Infrared",
    device="Air conditioner (Daikin ARC protocol)",
    card_per_integration=True,
    infrared=(InfraredRule(kind="F", decoders=("DaikinArcCommand",)),),
)

LG_COOL = list(LgAcCommand(mode=LgAcMode.COOL, temperature=22).get_raw_timings())
COOL = list(GreeAcCommand(mode=GreeAcMode.COOL, temperature=22).get_raw_timings())
VOLUME_UP = list(NADAmplifierCode.VOLUME_UP.to_command().get_raw_timings())
VOLUME_DOWN = list(NADAmplifierCode.VOLUME_DOWN.to_command().get_raw_timings())
MUTE = list(NADAmplifierCode.MUTE.to_command().get_raw_timings())
ZONE_POWER_ON = list(NADAmplifierCode.ZONE_POWER_ON.to_command().get_raw_timings())

# A button on NAD's address its table does not have.
NOT_NAD = list(NECCommand(address=0x7C87, command=0).get_raw_timings())

DAIKIN_ARC_COOL = list(
    DaikinArcCommand(mode=DaikinAcMode.COOL, temperature=22).get_raw_timings()
)

# What a receiver idles at before it ends a burst: ESPHome's default.
IDLE = 10000

RECEIVER = "infrared.living_room"


def _split(timings: list[int], *, idle_space: bool = False) -> list[list[int]]:
    """Split a press where a receiver goes quiet, the way ESPHome's does.

    Every space as long as the idle time, or longer, ends a burst. Some receivers end
    a burst on the idle space they waited, others on its last mark.
    """
    bursts: list[list[int]] = [[]]
    for duration in timings:
        if duration > -IDLE:
            bursts[-1].append(duration)
            continue

        if idle_space:
            bursts[-1].append(-IDLE)
        bursts.append([])

    # A press ending on a long space leaves nothing after it to hand over.
    return [burst for burst in bursts if burst]


def _unsigned(timings: list[int]) -> list[int]:
    """Return timings the way a receiver without signs hands them over."""
    return [abs(duration) for duration in timings]


class Heard:
    """What the listener reported, in order."""

    def __init__(self) -> None:
        """Start with nothing heard."""
        self.found: list[tuple[str, InfraredServiceInfo]] = []
        self.gone: list[str] = []

    def on_found(self, entry: CatalogEntry, info: InfraredServiceInfo) -> None:
        """Note a match."""
        self.found.append((entry.domain, info))

    def on_gone(self, receiver: str) -> None:
        """Note a receiver that left."""
        self.gone.append(receiver)


async def _set_up_infrared(hass: HomeAssistant) -> None:
    """Set up Home Assistant's infrared integration, no receivers yet."""
    assert await async_setup_component(hass, "infrared", {})
    await hass.async_block_till_done()


async def _add_receiver(
    hass: HomeAssistant, name: str = "living_room"
) -> MockInfraredReceiverEntity:
    """Add a receiver, the way an integration that has one adds it."""
    entity = MockInfraredReceiverEntity(name, name=name.replace("_", " ").title())
    await hass.data[DATA_COMPONENT].async_add_entities([entity])
    await hass.async_block_till_done()
    return entity


def _press(receiver: MockInfraredReceiverEntity, timings: list[int]) -> None:
    """Have a receiver hear a button."""
    receiver._handle_received_signal(  # noqa: SLF001
        InfraredReceivedSignal(timings=timings, modulation=38000)
    )


_STARTED: list[InfraredListener] = []


@pytest.fixture(autouse=True)
async def _stop_listeners() -> AsyncIterator[None]:
    """Stop every listener a test started, and with it the counting it does."""
    yield
    while _STARTED:
        await _STARTED.pop().async_stop()


async def _listener(
    hass: HomeAssistant, *entries: CatalogEntry
) -> tuple[InfraredListener, Heard]:
    """Return a listener for the entries, started."""
    heard = Heard()
    listener = InfraredListener(hass, entries, heard.on_found, heard.on_gone)
    _STARTED.append(listener)
    await listener.async_start()
    return listener, heard


async def test_a_receiver_hears_a_remote_control(hass: HomeAssistant) -> None:
    """One frame its integration's decoder takes is enough for a frame rule."""
    await _set_up_infrared(hass)
    receiver = await _add_receiver(hass)
    listener, heard = await _listener(hass, GREE)

    _press(receiver, COOL)

    assert listener.receivers == {RECEIVER}
    assert heard.found == [("gree_infrared", InfraredServiceInfo(receiver=RECEIVER))]


async def test_the_listener_waits_for_home_assistant_s_infrared(
    hass: HomeAssistant,
) -> None:
    """Started before Home Assistant set infrared up, it follows once it did."""
    listener, heard = await _listener(hass, GREE)
    assert listener.receivers == set()

    await _set_up_infrared(hass)
    receiver = await _add_receiver(hass)
    _press(receiver, COOL)

    assert listener.receivers == {RECEIVER}
    assert len(heard.found) == 1


async def test_a_receiver_that_comes_later_is_heard(hass: HomeAssistant) -> None:
    """Set up after the listener started, like one more remote in the house."""
    await _set_up_infrared(hass)
    listener, heard = await _listener(hass, GREE)

    receiver = await _add_receiver(hass)
    _press(receiver, COOL)

    assert listener.receivers == {RECEIVER}
    assert len(heard.found) == 1


async def test_an_emitter_is_not_listened_to(hass: HomeAssistant) -> None:
    """Only receivers hear anything."""
    await _set_up_infrared(hass)
    listener, _ = await _listener(hass, GREE)

    await hass.data[DATA_COMPONENT].async_add_entities(
        [MockInfraredEmitterEntity("emitter")]
    )
    await hass.async_block_till_done()

    assert listener.receivers == set()


async def test_a_receiver_that_leaves_takes_its_card_along(
    hass: HomeAssistant,
) -> None:
    """Discovery hears it left, and the listener stops listening to it."""
    await _set_up_infrared(hass)
    receiver = await _add_receiver(hass)
    listener, heard = await _listener(hass, GREE)

    await receiver.async_remove()
    await hass.async_block_till_done()

    assert listener.receivers == set()
    assert heard.gone == [RECEIVER]


async def test_a_receiver_that_comes_back_is_heard_again(
    hass: HomeAssistant,
) -> None:
    """Reloaded, a receiver is a new entity: listened to again."""
    await _set_up_infrared(hass)
    receiver = await _add_receiver(hass)
    listener, heard = await _listener(hass, GREE)

    await receiver.async_remove()
    await hass.async_block_till_done()
    receiver = await _add_receiver(hass)
    _press(receiver, COOL)

    assert listener.receivers == {RECEIVER}
    assert len(heard.found) == 1


async def test_an_unavailable_receiver_is_not_listened_to(
    hass: HomeAssistant,
) -> None:
    """The way Home Assistant's own integrations follow one."""
    await _set_up_infrared(hass)
    receiver = await _add_receiver(hass)
    listener, heard = await _listener(hass, GREE)

    receiver._attr_available = False  # noqa: SLF001
    receiver.async_write_ha_state()
    assert listener.receivers == set()
    assert heard.gone == [RECEIVER]

    receiver._attr_available = True  # noqa: SLF001
    receiver.async_write_ha_state()
    assert listener.receivers == {RECEIVER}


@pytest.mark.parametrize(
    "timings",
    [
        COOL[:19],
        [0] * 30,
        [1, -1] * 200,
        [],
    ],
    ids=["a frame cut short", "only zeros", "noise", "nothing"],
)
async def test_what_no_decoder_takes_is_nothing(
    hass: HomeAssistant, timings: list[int]
) -> None:
    """Too short, or nothing a decoder takes: never a match, never an error."""
    await _set_up_infrared(hass)
    receiver = await _add_receiver(hass)
    _, heard = await _listener(hass, GREE)

    _press(receiver, timings)

    assert heard.found == []


async def test_a_frame_shorter_than_any_runs_no_decoder(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A lone mark or a repeat code is thrown out before a decoder sees it."""
    await _set_up_infrared(hass)
    receiver = await _add_receiver(hass)
    _, heard = await _listener(hass, GREE)
    decoded: list[list[int]] = []
    monkeypatch.setattr(GreeAcCommand, "from_raw_timings", decoded.append)

    _press(receiver, COOL[: SHORTEST_FRAME - 1])
    assert not decoded

    _press(receiver, COOL[:SHORTEST_FRAME])
    assert len(decoded) == 1
    assert heard.found == []


async def test_a_decoder_that_trips_has_decoded_nothing(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """The library reads whatever a receiver heard. Its trouble is not Spook's.

    Nothing in the log, and the other rules still hear.
    """
    await _set_up_infrared(hass)
    receiver = await _add_receiver(hass)
    _, heard = await _listener(hass, GREE, LG)

    def _trip(_timings: list[int]) -> None:
        raise IndexError

    monkeypatch.setattr(GreeAcCommand, "from_raw_timings", _trip)
    _press(receiver, COOL)
    _press(receiver, LG_COOL)

    assert heard.found == [("lg_infrared", InfraredServiceInfo(receiver=RECEIVER))]
    assert "Error" not in caplog.text


async def test_a_rule_home_assistant_cannot_hear_follows_no_receiver(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A library without the decoder: nothing to listen for."""
    monkeypatch.setitem(INFRARED_FRAME_DECODERS, "GreeAcCommand", "no_such_module")
    await _set_up_infrared(hass)
    await _add_receiver(hass)

    listener, _ = await _listener(hass, GREE)

    assert listener.receivers == set()


async def test_the_rules_are_read_when_they_are_about_to_be_heard(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Not with the catalog: the library comes along with infrared."""
    read: list[InfraredRule] = []
    real = discovery_infrared.read_rule

    def _read(rule: InfraredRule) -> Any:
        read.append(rule)
        return real(rule)

    monkeypatch.setattr(
        "custom_components.spook.discovery.listeners.infrared.read_rule", _read
    )
    await _listener(hass, GREE)
    assert not read

    await _set_up_infrared(hass)

    assert read == list(GREE.infrared)


async def test_stopped_while_reading_the_rules_follows_nothing(
    hass: HomeAssistant,
) -> None:
    """The rules are read next to the event loop. Switched off meanwhile: off."""
    await _set_up_infrared(hass)
    await _add_receiver(hass)
    heard = Heard()
    listener = InfraredListener(hass, (GREE,), heard.on_found, heard.on_gone)

    hass.async_create_task(listener.async_start())
    await listener.async_stop()
    await hass.async_block_till_done()

    assert listener.receivers == set()


async def test_an_address_rule_needs_two_buttons(hass: HomeAssistant) -> None:
    """One button is never enough, and the same one twice is still one."""
    await _set_up_infrared(hass)
    receiver = await _add_receiver(hass)
    _, heard = await _listener(hass, NAD)

    _press(receiver, VOLUME_UP)
    _press(receiver, VOLUME_UP)
    assert heard.found == []

    _press(receiver, VOLUME_DOWN)
    assert heard.found == [("nad_infrared", InfraredServiceInfo(receiver=RECEIVER))]


async def test_an_address_rule_counts_within_a_minute(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Two buttons an hour apart are two remotes as much as one."""
    await _set_up_infrared(hass)
    receiver = await _add_receiver(hass)
    _, heard = await _listener(hass, NAD)

    _press(receiver, VOLUME_UP)
    freezer.tick(timedelta(seconds=61))
    async_fire_time_changed(hass)
    _press(receiver, VOLUME_DOWN)
    assert heard.found == []

    freezer.tick(timedelta(seconds=30))
    async_fire_time_changed(hass)
    _press(receiver, MUTE)
    assert len(heard.found) == 1


async def test_counted_buttons_are_forgotten_without_another_press(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Nothing pressed after: what was counted goes when the minute is up."""
    await _set_up_infrared(hass)
    receiver = await _add_receiver(hass)
    listener, _ = await _listener(hass, NAD)

    _press(receiver, VOLUME_UP)
    assert listener._windows  # noqa: SLF001

    freezer.tick(timedelta(seconds=61))
    async_fire_time_changed(hass)

    assert not listener._windows  # noqa: SLF001


async def test_receivers_count_on_their_own(hass: HomeAssistant) -> None:
    """A button in the living room and one in the bedroom are not two of one."""
    await _set_up_infrared(hass)
    living_room = await _add_receiver(hass)
    bedroom = await _add_receiver(hass, "bedroom")
    _, heard = await _listener(hass, NAD)

    _press(living_room, VOLUME_UP)
    _press(bedroom, VOLUME_DOWN)

    assert heard.found == []


async def test_an_address_rule_skips_a_button_outside_the_table(
    hass: HomeAssistant,
) -> None:
    """The maker's own remote has more buttons than the library knows."""
    await _set_up_infrared(hass)
    receiver = await _add_receiver(hass)
    _, heard = await _listener(hass, NAD)

    _press(receiver, VOLUME_UP)
    _press(receiver, NOT_NAD)
    assert heard.found == []

    _press(receiver, VOLUME_DOWN)
    assert heard.found == [("nad_infrared", InfraredServiceInfo(receiver=RECEIVER))]


async def test_an_exclusive_rule_skips_a_button_outside_the_table(
    hass: HomeAssistant,
) -> None:
    """On a shared address too: real remotes have more buttons than the library."""
    await _set_up_infrared(hass)
    receiver = await _add_receiver(hass)
    _, heard = await _listener(hass, NAD_EXCLUSIVE)

    _press(receiver, VOLUME_UP)
    _press(receiver, NOT_NAD)
    _press(receiver, VOLUME_DOWN)
    assert heard.found == []

    _press(receiver, ZONE_POWER_ON)
    assert heard.found == [("nad_infrared", InfraredServiceInfo(receiver=RECEIVER))]


async def test_an_exclusive_rule_never_reports_without_its_own_button(
    hass: HomeAssistant,
) -> None:
    """Every other button of the table, again and again: not one only NAD sends."""
    await _set_up_infrared(hass)
    receiver = await _add_receiver(hass)
    _, heard = await _listener(hass, NAD_EXCLUSIVE)

    shared = [
        list(code.to_command().get_raw_timings())
        for code in NADAmplifierCode
        if code is not NADAmplifierCode.ZONE_POWER_ON
    ]
    assert len(shared) > NAD_EXCLUSIVE.infrared[0].commands
    for _ in range(3):
        for timings in shared:
            _press(receiver, timings)

    assert heard.found == []


async def test_an_exclusive_rule_needs_a_button_only_that_maker_has(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Three buttons in five minutes, one of them NAD's own."""
    await _set_up_infrared(hass)
    receiver = await _add_receiver(hass)
    _, heard = await _listener(hass, NAD_EXCLUSIVE)

    _press(receiver, VOLUME_UP)
    _press(receiver, VOLUME_DOWN)
    _press(receiver, MUTE)
    assert heard.found == []

    freezer.tick(timedelta(minutes=4))
    async_fire_time_changed(hass)
    _press(receiver, ZONE_POWER_ON)
    assert len(heard.found) == 1


async def test_each_rule_says_what_it_found(hass: HomeAssistant) -> None:
    """One entry, two devices: the rule that heard it names the device."""
    await _set_up_infrared(hass)
    receiver = await _add_receiver(hass)
    _, heard = await _listener(hass, LG_BOTH)

    _press(receiver, LG_COOL)
    for code in (LGTVCode.VOLUME_UP, LGTVCode.MUTE, LGTVCode.HDMI_2):
        _press(receiver, list(code.to_command().get_raw_timings()))

    assert heard.found == [
        (
            "lg_infrared",
            InfraredServiceInfo(
                receiver=RECEIVER, device="Air conditioner (LG protocol)"
            ),
        ),
        (
            "lg_infrared",
            InfraredServiceInfo(receiver=RECEIVER, device="LG TV", emitter=False),
        ),
    ]


async def test_a_signal_heard_is_never_claimed(hass: HomeAssistant) -> None:
    """Even a press that a rule takes is not Spook's to recognize."""
    await _set_up_infrared(hass)
    receiver = await _add_receiver(hass)
    await _listener(hass, GREE)

    (heard,) = receiver._InfraredReceiverEntity__signal_callbacks  # noqa: SLF001
    assert heard(InfraredReceivedSignal(timings=COOL, modulation=38000)) is False


async def test_stopping_forgets_everything(hass: HomeAssistant) -> None:
    """No receiver listened to, no button remembered."""
    await _set_up_infrared(hass)
    receiver = await _add_receiver(hass)
    listener, heard = await _listener(hass, NAD)
    _press(receiver, VOLUME_UP)

    await listener.async_stop()
    _press(receiver, VOLUME_DOWN)
    assert listener.receivers == set()
    assert not receiver._InfraredReceiverEntity__signal_callbacks  # noqa: SLF001

    await listener.async_start()
    _press(receiver, VOLUME_DOWN)
    assert heard.found == []


def _fixture_timings(domain: str, kind: str) -> list[list[int]]:
    path = FIXTURES / domain / f"{kind}.json"
    return [
        fixture["timings"] for fixture in json.loads(path.read_text(encoding="utf-8"))
    ]


@pytest.mark.usefixtures("discovery")
async def test_a_receiver_hearing_a_gree_remote_puts_up_a_card(
    hass: HomeAssistant, discovery: Discovery
) -> None:
    """From the button to the card, with the catalog Spook ships."""
    await _set_up_infrared(hass)
    receiver = await _add_receiver(hass)
    await hass.data[DATA_COMPONENT].async_add_entities(
        [MockInfraredEmitterEntity("emitter")]
    )
    await hass.async_block_till_done()

    for timings in _fixture_timings("gree_infrared", "matches"):
        _press(receiver, timings)
    await hass.async_block_till_done(wait_background_tasks=True)

    [flow] = discovery.flows()
    assert flow["context"]["unique_id"] == "integration:gree_infrared"

    await receiver.async_remove()
    await hass.async_block_till_done(wait_background_tasks=True)
    assert discovery.flows() == []


@pytest.mark.usefixtures("discovery")
async def test_without_an_emitter_a_remote_gets_no_card(
    hass: HomeAssistant, discovery: Discovery
) -> None:
    """Nothing to set the air conditioner up with: Spook stays quiet."""
    await _set_up_infrared(hass)
    receiver = await _add_receiver(hass)

    _press(receiver, COOL)
    await hass.async_block_till_done(wait_background_tasks=True)

    assert discovery.flows() == []


async def test_discovery_switched_off_hears_nothing(
    hass: HomeAssistant, discovery: Discovery
) -> None:
    """Switched off: not a single receiver listened to."""
    await _set_up_infrared(hass)
    receiver = await _add_receiver(hass)
    await hass.data[DATA_COMPONENT].async_add_entities(
        [MockInfraredEmitterEntity("emitter")]
    )
    await discovery.switch(enabled=False)

    _press(receiver, COOL)
    await hass.async_block_till_done(wait_background_tasks=True)

    assert discovery.flows() == []


async def test_a_receiver_without_signs_is_heard(hass: HomeAssistant) -> None:
    """Marks and spaces take turns, starting with a mark: the signs follow."""
    await _set_up_infrared(hass)
    receiver = await _add_receiver(hass)
    _, heard = await _listener(hass, NAD, GREE)

    _press(receiver, _unsigned(VOLUME_UP))
    _press(receiver, _unsigned(VOLUME_DOWN))
    assert heard.found == [("nad_infrared", InfraredServiceInfo(receiver=RECEIVER))]

    _press(receiver, _unsigned(COOL))
    assert heard.found[1:] == [
        ("gree_infrared", InfraredServiceInfo(receiver=RECEIVER))
    ]


@pytest.fixture
def _daikin_arc(monkeypatch: pytest.MonkeyPatch) -> None:
    """Let a rule name the Daikin ARC decoder, which no catalog entry does."""
    monkeypatch.setitem(INFRARED_FRAME_DECODERS, "DaikinArcCommand", "daikin_arc")


@pytest.mark.usefixtures("_daikin_arc")
@pytest.mark.parametrize(
    "bursts",
    [_split(DAIKIN_ARC_COOL), _split(DAIKIN_ARC_COOL, idle_space=True)],
    ids=["ending on a mark", "ending on the idle space"],
)
async def test_a_press_split_in_bursts_is_joined(
    hass: HomeAssistant, bursts: list[list[int]]
) -> None:
    """A lone header mark and two sections: one press, one card."""
    await _set_up_infrared(hass)
    receiver = await _add_receiver(hass)
    _, heard = await _listener(hass, DAIKIN_ARC)
    header, first, second = bursts

    _press(receiver, header)
    _press(receiver, first)
    assert heard.found == []

    _press(receiver, second)
    assert heard.found == [
        ("daikin_arc_infrared", InfraredServiceInfo(receiver=RECEIVER))
    ]


@pytest.mark.usefixtures("_daikin_arc")
async def test_a_burst_of_another_remote_before_a_press_is_left_out(
    hass: HomeAssistant,
) -> None:
    """Joined from the newest burst back: what came before is no part of it."""
    await _set_up_infrared(hass)
    receiver = await _add_receiver(hass)
    _, heard = await _listener(hass, DAIKIN_ARC)

    _press(receiver, VOLUME_UP)
    for burst in _split(DAIKIN_ARC_COOL):
        _press(receiver, burst)

    assert heard.found == [
        ("daikin_arc_infrared", InfraredServiceInfo(receiver=RECEIVER))
    ]


@pytest.mark.usefixtures("_daikin_arc")
async def test_only_the_last_few_bursts_are_kept(hass: HomeAssistant) -> None:
    """A receiver going on and on: a few bursts at most, never all of them."""
    await _set_up_infrared(hass)
    receiver = await _add_receiver(hass)
    listener, _ = await _listener(hass, DAIKIN_ARC)

    for _ in range(MOST_BURSTS * 2):
        _press(receiver, VOLUME_UP)

    assert len(listener._bursts[RECEIVER].heard) == MOST_BURSTS - 1  # noqa: SLF001


@pytest.mark.usefixtures("_daikin_arc")
async def test_every_burst_is_forgotten_after_its_own_half_second(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """A burst after it does not keep the one before in memory any longer."""
    await _set_up_infrared(hass)
    receiver = await _add_receiver(hass)
    listener, _ = await _listener(hass, DAIKIN_ARC)

    _press(receiver, VOLUME_UP)
    freezer.tick(timedelta(seconds=0.3))
    _press(receiver, VOLUME_DOWN)
    assert [burst for _, burst in listener._bursts[RECEIVER].heard] == [  # noqa: SLF001
        VOLUME_UP,
        VOLUME_DOWN,
    ]

    freezer.tick(timedelta(seconds=0.25))
    async_fire_time_changed(hass)
    assert [burst for _, burst in listener._bursts[RECEIVER].heard] == [  # noqa: SLF001
        VOLUME_DOWN
    ]

    freezer.tick(timedelta(seconds=0.3))
    async_fire_time_changed(hass)
    assert not listener._bursts  # noqa: SLF001


@pytest.mark.usefixtures("_daikin_arc")
async def test_bursts_far_apart_are_not_one_press(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """A burst after the others went quiet starts over."""
    await _set_up_infrared(hass)
    receiver = await _add_receiver(hass)
    _, heard = await _listener(hass, DAIKIN_ARC)
    *before, last = _split(DAIKIN_ARC_COOL)

    for burst in before:
        _press(receiver, burst)
    freezer.tick(timedelta(seconds=BURST_SECONDS + 0.1))
    _press(receiver, last)

    assert heard.found == []


@pytest.mark.usefixtures("_daikin_arc")
async def test_bursts_are_forgotten_without_another_one(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Nothing after: the bursts go when their time is up."""
    await _set_up_infrared(hass)
    receiver = await _add_receiver(hass)
    listener, _ = await _listener(hass, DAIKIN_ARC)

    _press(receiver, _split(DAIKIN_ARC_COOL)[0])
    assert listener._bursts  # noqa: SLF001

    freezer.tick(timedelta(seconds=BURST_SECONDS + 0.1))
    async_fire_time_changed(hass)

    assert not listener._bursts  # noqa: SLF001


async def test_a_decoder_that_cannot_join_hears_as_before(
    hass: HomeAssistant,
) -> None:
    """Gree's press split at its mid-frame gap: no card, and nothing kept."""
    await _set_up_infrared(hass)
    receiver = await _add_receiver(hass)
    listener, heard = await _listener(hass, GREE)

    bursts = _split(COOL)
    assert len(bursts) > 1
    for burst in bursts:
        _press(receiver, burst)

    assert heard.found == []
    assert not listener._bursts  # noqa: SLF001


@pytest.mark.usefixtures("_daikin_arc")
async def test_stopping_forgets_the_bursts(hass: HomeAssistant) -> None:
    """Started again, the first half of a press is gone."""
    await _set_up_infrared(hass)
    receiver = await _add_receiver(hass)
    listener, heard = await _listener(hass, DAIKIN_ARC)
    *before, last = _split(DAIKIN_ARC_COOL)
    for burst in before:
        _press(receiver, burst)

    await listener.async_stop()
    assert not listener._bursts  # noqa: SLF001

    await listener.async_start()
    _press(receiver, last)
    assert heard.found == []


@pytest.mark.usefixtures("_daikin_arc")
async def test_a_receiver_that_leaves_forgets_its_bursts(
    hass: HomeAssistant,
) -> None:
    """Back again, it starts over."""
    await _set_up_infrared(hass)
    receiver = await _add_receiver(hass)
    listener, heard = await _listener(hass, DAIKIN_ARC)
    *before, last = _split(DAIKIN_ARC_COOL)
    for burst in before:
        _press(receiver, burst)

    await receiver.async_remove()
    await hass.async_block_till_done()
    assert not listener._bursts  # noqa: SLF001

    receiver = await _add_receiver(hass)
    _press(receiver, last)
    assert heard.found == []
