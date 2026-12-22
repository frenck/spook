"""Tests for X-ray's real links on the wire: the links command, and the focus."""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, Any, override

from homeassistant.config_entries import ConfigEntryState
from homeassistant.helpers import area_registry as ar, device_registry as dr
import pytest
from pytest_homeassistant.common import MockConfigEntry

from custom_components.spook.xray import links as xray_links
from custom_components.spook.xray.model import DATA_XRAY
from custom_components.spook.xray.links.link import (
    KNOWN_HEARING,
    KNOWN_ROUTE_TABLE,
    KNOWN_TRIED,
    NONE,
    PROBLEM_LINK_QUALITY_OFF,
    UNKNOWN,
    CouldNotReadError,
    Found,
    Link,
    LinkReader,
)
from tests.bare_spook_helpers import bare_spook
from tests.xray.links.test_link import (
    BEDROOM_SENSOR,
    HALLWAY_PLUG,
    KITCHEN_PLUG,
    STRANGER,
    House,
)
from tests.xray.links import xray_overkiz
from tests.xray.links.xray_hue import CEILING, FLOOR_LAMP, STRIP, Hue
from tests.xray.links.xray_zigbee import COORDINATOR, Zigbee

if TYPE_CHECKING:
    from collections.abc import Iterator

    from pytest_homeassistant.typing import MockHAClientWebSocket, WebSocketGenerator

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

LINKS = "spook/xray/links"
FOCUS = "spook/xray/focus"
CONNECTIONS = "spook/xray/connections"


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
        if entry.domain in (
            "hue",
            "zha",
            "broken",
            "shared",
            "scanner",
            "tried",
            "joining",
            "slow",
            "overkiz",
        ):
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
            "listen_only": [],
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
        "port",
        "behind",
    }
    # Who leans on a route: its own device first, then by name. A link two
    # nodes only hear each other over carries nobody.
    behind = {
        (link["from_node"], link["to_node"], link["uses"]): link["behind"]
        for link in result["links"]
    }
    assert behind[KITCHEN_PLUG, COORDINATOR, True] == [
        house.kitchen,
        house.sensor,
        house.hallway,
    ]
    assert behind[HALLWAY_PLUG, KITCHEN_PLUG, True] == [house.hallway, house.sensor]
    assert behind[BEDROOM_SENSOR, HALLWAY_PLUG, True] == [house.sensor]
    assert all(not things for (_, _, uses), things in behind.items() if not uses), (
        behind
    )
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
    assert response["result"] == {
        "links": [],
        "signals": [],
        "sources": [],
        "unnamed": [],
    }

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
    deconz = MockConfigEntry(domain="deconz", title="deCONZ")
    deconz.add_to_hass(hass)
    lamp = dr.async_get(hass).async_get_or_create(
        config_entry_id=deconz.entry_id,
        identifiers={("deconz", "lamp")},
        name="Lamp",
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
            "listen_only": [],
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
            "listen_only": [],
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


async def test_the_networks_of_a_child_device_are_its_parents(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test a child device is in the network of its parent.

    Only the parent is asked: a child device has no via_device_id or
    connections for a reader to look at.
    """
    asked: list[dr.DeviceEntry] = []

    class Shared(LinkReader):
        """A network that says each device it is asked about is in it."""

        domain = "shared"
        protocol = "zigbee"

        @override
        @classmethod
        def has_device(
            cls, hass: HomeAssistant, entry: ConfigEntry, device: dr.DeviceEntry
        ) -> bool:
            """Return whether the device is in this network: always."""
            asked.append(device)
            return True

        @override
        async def async_read(self) -> Found:
            """Return no links."""
            return Found(links=())

    monkeypatch.setitem(xray_links.READERS, "shared", Shared)
    shared = MockConfigEntry(domain="shared", title="Broker")
    shared.add_to_hass(hass)
    shared.mock_state(hass, ConfigEntryState.LOADED)
    registry = dr.async_get(hass)
    strip = registry.async_get_or_create(
        config_entry_id=shared.entry_id, identifiers={("shared", "s")}, name="Strip"
    )
    socket = registry.async_get_or_create_child(
        config_entry_id=shared.entry_id,
        identifiers={("shared", "s-1")},
        name="Socket",
        parent_device_id=strip.id,
    )
    await set_up_spook()
    client = await hass_ws_client(hass)

    response = await _call(client, type=FOCUS, device_id=socket.id)

    assert [source["entry_id"] for source in response["result"]["route_sources"]] == [
        shared.entry_id
    ]
    assert [device.id for device in asked] == [strip.id]


def _link(  # noqa: PLR0913 # pylint: disable=too-many-arguments
    entry: MockConfigEntry,
    from_node: str,
    to_node: str,
    *,
    from_device: str | None,
    to_device: str | None,
    uses: bool = True,
    known_from: str = KNOWN_ROUTE_TABLE,
    strength: str | None = None,
    to_home: bool = False,
    route_for: str | None = None,
) -> Link:
    """Return a link of a stand-in network, the rest of it of no matter here."""
    return Link(
        protocol="zwave",
        source=entry.domain,
        entry_id=entry.entry_id,
        from_node=from_node,
        to_node=to_node,
        from_device=from_device,
        to_device=to_device,
        uses=uses,
        known_from=known_from,
        strength=strength,
        value=None,
        unit=None,
        heard_by=None,
        measured=UNKNOWN,
        to_home=to_home,
        route_for=route_for,
    )


def _reader(domain: str, links: dict[str, list[Link]]) -> type[LinkReader]:
    """Return a reader of a stand-in network: per entry, the links it says."""

    class Reader(LinkReader):
        """A network that says what it is given."""

        protocol = "zwave"

        @override
        async def async_read(self) -> Found:
            """Return the links of this entry."""
            return Found(links=tuple(links.get(self.entry.entry_id, ())))

    Reader.domain = domain
    return Reader


def _loaded(hass: HomeAssistant, domain: str, title: str) -> MockConfigEntry:
    """Return a loaded entry of a stand-in network."""
    entry = MockConfigEntry(domain=domain, title=title)
    entry.add_to_hass(hass)
    entry.mock_state(hass, ConfigEntryState.LOADED)
    return entry


async def test_a_device_that_joins_while_the_links_are_read_leans(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test a device registered while a network is read is on its own link.

    Like a Matter node that joins while its topology is read: the link
    names it, so who leans on the link is worked out after the read.
    """
    # Set once the page asks: reads before that, at the start, find nothing.
    asked: list[bool] = []

    class Joining(LinkReader):
        """A network whose node gets its device while it is read."""

        domain = "joining"
        protocol = "zwave"

        @override
        async def async_read(self) -> Found:
            """Register the device, then say its link."""
            if not asked:
                return Found()
            device = dr.async_get(self.hass).async_get_or_create(
                config_entry_id=self.entry.entry_id,
                identifiers={("joining", "new")},
                name="New lock",
            )
            return Found(
                links=(
                    _link(
                        self.entry,
                        "5",
                        "1",
                        from_device=device.id,
                        to_device=None,
                        to_home=True,
                    ),
                )
            )

    monkeypatch.setitem(xray_links.READERS, "joining", Joining)
    _loaded(hass, "joining", "Z-Wave")
    await set_up_spook()
    client = await hass_ws_client(hass)
    await _call(client, type=LINKS)
    asked.append(True)

    response = await _call(client, type=LINKS)

    assert response["success"], response
    (link,) = response["result"]["links"]
    assert link["behind"] == [link["from"]]


async def test_the_networks_a_heard_device_is_heard_through(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test a device of another integration gets the networks that hear it.

    Like a Bluetooth sensor: of its own integration's entry, never of the
    scanners'. The scanner its route goes through first, then the one
    that only hears it, each once.
    """
    links: dict[str, list[Link]] = {}
    monkeypatch.setitem(xray_links.READERS, "scanner", _reader("scanner", links))
    kitchen = _loaded(hass, "scanner", "Kitchen proxy")
    hallway = _loaded(hass, "scanner", "Hallway proxy")
    thermometer_entry = MockConfigEntry(domain="thermometers", title="Thermometers")
    thermometer_entry.add_to_hass(hass)
    registry = dr.async_get(hass)
    thermometer = registry.async_get_or_create(
        config_entry_id=thermometer_entry.entry_id,
        identifiers={("thermometers", "t")},
        name="Thermometer",
    )
    links[kitchen.entry_id] = [
        _link(
            kitchen,
            "AA",
            "K",
            from_device=thermometer.id,
            to_device=None,
            known_from=KNOWN_HEARING,
            to_home=True,
        )
    ]
    links[hallway.entry_id] = [
        _link(
            hallway,
            "AA",
            "H",
            from_device=thermometer.id,
            to_device=None,
            uses=False,
            known_from=KNOWN_HEARING,
            to_home=True,
        ),
        _link(
            hallway,
            "BB",
            "H",
            from_device=thermometer.id,
            to_device=None,
            uses=False,
            known_from=KNOWN_HEARING,
            to_home=True,
        ),
    ]
    await set_up_spook()
    client = await hass_ws_client(hass)

    response = await _call(client, type=FOCUS, device_id=thermometer.id)

    assert response["success"], response
    assert [
        (source["entry_id"], source["title"])
        for source in response["result"]["route_sources"]
    ] == [(kitchen.entry_id, "Kitchen proxy"), (hallway.entry_id, "Hallway proxy")]


async def test_the_signals_of_the_focus_only(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test the focus carries the signal of the device in it, and no other.

    The bridge has a word for every one of its devices, on the wire as it is.
    """
    hue = Hue(hass)
    await hue.async_load(**{STRIP: "unidirectional_incoming"})
    await set_up_spook()
    client = await hass_ws_client(hass)

    response = await _call(client, type=FOCUS, device_id=hue.devices[STRIP])

    assert response["success"], response
    (signal,) = response["result"]["signals"]
    assert signal["device"] == hue.devices[STRIP]
    assert (signal["protocol"], signal["source"], signal["status"]) == (
        "zigbee",
        "hue",
        "one_way",
    )
    assert signal["strength"] == "weak"
    assert signal["entry_id"] == hue.entry.entry_id

    response = await _call(client, type=FOCUS, device_id=hue.devices[FLOOR_LAMP])

    assert [signal["device"] for signal in response["result"]["signals"]] == [
        hue.devices[FLOOR_LAMP]
    ]
    assert hue.devices[CEILING] not in {
        signal["device"] for signal in response["result"]["signals"]
    }


async def test_the_way_last_tried(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test a message that did not get through gives the way it was tried.

    No route: nothing arrived. The way last tried instead, hop by hop, and
    the device on it named among the others.
    """
    links: dict[str, list[Link]] = {}
    monkeypatch.setitem(xray_links.READERS, "tried", _reader("tried", links))
    network = _loaded(hass, "tried", "Z-Wave")
    registry = dr.async_get(hass)
    sensor, light = (
        registry.async_get_or_create(
            config_entry_id=network.entry_id,
            identifiers={("tried", name)},
            name=name,
        )
        for name in ("Sensor", "Light")
    )
    links[network.entry_id] = [
        _link(
            network,
            "4",
            "3",
            from_device=sensor.id,
            to_device=light.id,
            uses=False,
            known_from=KNOWN_TRIED,
            route_for="4",
        ),
        _link(
            network,
            "3",
            "1",
            from_device=light.id,
            to_device=None,
            uses=False,
            known_from=KNOWN_TRIED,
            strength=NONE,
            to_home=True,
            route_for="4",
        ),
    ]
    await set_up_spook()
    client = await hass_ws_client(hass)

    response = await _call(client, type=FOCUS, device_id=sensor.id)

    assert response["success"], response
    result = response["result"]
    assert result["route"] == []
    assert result["route_known"] is False
    assert [
        (link["from_node"], link["to_node"], link["strength"])
        for link in result["route_tried"]
    ] == [("4", "3", None), ("3", "1", NONE)]
    assert light.id in result["others"]


async def test_a_box_and_what_only_listens(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test an Overkiz box on the wire: its io-homecontrol signal, and RTS.

    An RTS device only listens: on its source, and in focus, as that. A
    device the box hears is no such thing.
    """
    await set_up_spook()
    blinds = f"io://{xray_overkiz.TAHOMA}/6380765"
    shutter = f"rts://{xray_overkiz.TAHOMA}/16730022"
    overkiz = xray_overkiz.Overkiz(
        hass,
        [
            xray_overkiz.device(blinds, word="low", number=20),
            xray_overkiz.device(shutter, status=None),
        ],
    )
    client = await hass_ws_client(hass)

    response = await _call(client, type=LINKS, protocol="io_homecontrol")

    assert response["success"], response
    assert response["result"]["sources"] == [
        {
            "protocol": "io_homecontrol",
            "integration": "overkiz",
            "entry_id": overkiz.entry.entry_id,
            "title": "TaHoma",
            "problem": None,
            "listen_only": [overkiz.devices[shutter]],
        }
    ]
    assert [
        (signal["device"], signal["protocol"], signal["strength"], signal["value"])
        for signal in response["result"]["signals"]
    ] == [(overkiz.devices[blinds], "io_homecontrol", "weak", 20)]

    response = await _call(client, type=FOCUS, device_id=overkiz.devices[shutter])
    assert response["success"], response
    assert response["result"]["listen_only"] is True
    assert response["result"]["signals"] == []

    response = await _call(client, type=FOCUS, device_id=overkiz.devices[blinds])
    assert response["success"], response
    assert response["result"]["listen_only"] is False
    assert [signal["strength"] for signal in response["result"]["signals"]] == ["weak"]


@pytest.mark.parametrize("command", [LINKS, CONNECTIONS])
async def test_a_read_spook_unloads_during_starts_no_model(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    monkeypatch: pytest.MonkeyPatch,
    command: str,
) -> None:
    """Test Spook going while a network is read leaves nothing running.

    Like Matter, whose read waits on its server. The answer says Spook is
    not loaded, so a page offers to try again. No model of the home starts
    after it, following the registries with nobody left to stop it.
    """
    reading = asyncio.Event()
    go_on = asyncio.Event()
    # Set once the page asks: reads before that, at the start, wait for nothing.
    asked: list[bool] = []

    class Slow(LinkReader):
        """A network whose read waits, the way Matter's does."""

        domain = "slow"
        protocol = "thread"

        @override
        async def async_read(self) -> Found:
            """Wait to be let go, once the page asks."""
            if asked:
                reading.set()
                await go_on.wait()
            return Found()

    monkeypatch.setitem(xray_links.READERS, "slow", Slow)
    _loaded(hass, "slow", "Matter")
    entry = await set_up_spook()
    client = await hass_ws_client(hass)
    asked.append(True)

    await client.send_json_auto_id({"type": command})
    await reading.wait()
    assert await hass.config_entries.async_unload(entry.entry_id)
    assert DATA_XRAY not in hass.data

    go_on.set()
    response = await client.receive_json()
    await hass.async_block_till_done()

    assert not response["success"]
    assert response["error"]["code"] == "not_loaded"
    assert DATA_XRAY not in hass.data
