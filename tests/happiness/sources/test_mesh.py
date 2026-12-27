"""Tests for how Spook's happiness reads Zigbee and Z-Wave devices offline.

Neither ZHA's `zha` library nor Z-Wave JS's `zwave_js_server` is installed
for the tests, so the networks are stand-ins at exactly the boundary Spook
reads: the gateway proxy ZHA keeps in `hass.data`, and the client Z-Wave JS
keeps in its entry. The Home Assistant side of that boundary is pinned on
the installed Home Assistant's own files.
"""

from __future__ import annotations

from datetime import timedelta
from enum import IntEnum
from fractions import Fraction
from pathlib import Path
import sys
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any

import pytest
from pytest_homeassistant.common import MockConfigEntry

from homeassistant import const as ha_const
from homeassistant.config_entries import ConfigEntryDisabler, ConfigEntryState
from homeassistant.const import EVENT_HOMEASSISTANT_FINAL_WRITE
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    floor_registry as fr,
)
from homeassistant.util import dt as dt_util

from custom_components.spook.happiness.catalogue import (
    CHECKS_BY_KEY,
    WEIGHT_BROKEN,
    Lens,
)
from custom_components.spook.happiness.lasts import (
    DATA_HAPPINESS_LASTS,
    STORAGE_KEY,
    Lasts,
    async_load_lasts,
)
from custom_components.spook.happiness.readings import (
    CheckState,
    Found,
    FoundKind,
    Reading,
)
from custom_components.spook.happiness.sources.mesh import (
    MATTER,
    MESH_DEVICES_OFFLINE,
    ZHA,
    ZWAVE_JS,
    async_read_mesh_devices,
)
from custom_components.spook.base.settings import (
    HAPPINESS_COUNTS_AFTER_HOURS,
    async_get_settings,
)
from custom_components.spook.issues.exclusions import async_label_id
from tests.battery_device_helpers import async_follow_exclusions

if TYPE_CHECKING:
    from collections.abc import Iterator

    from freezegun.api import FrozenDateTimeFactory

    from homeassistant.core import HomeAssistant

FAILED = Reading(CheckState.FAILED)
PASSED = Reading(CheckState.PASSED)
NOTHING_TO_LOOK_AT = Reading(CheckState.NOTHING_TO_LOOK_AT)
COULD_NOT_LOOK = Reading(CheckState.COULD_NOT_LOOK)

A_DAY = timedelta(hours=24)

HOME_ID = 3_967_204_417

_COMPONENTS = Path(ha_const.__file__).parent / "components"


class NodeStatus(IntEnum):
    """Z-Wave JS's node status (`zwave_js_server` 0.74.0, `const/__init__.py`)."""

    UNKNOWN = 0
    ASLEEP = 1
    AWAKE = 2
    DEAD = 3
    ALIVE = 4


class _Zigbee:  # pylint: disable=too-few-public-methods
    """A ZHA network: its entry, and the gateway proxy ZHA keeps."""

    def __init__(self, hass: HomeAssistant) -> None:
        """Load ZHA with a coordinator, and no other device yet."""
        self.hass = hass
        self.entry = MockConfigEntry(domain=ZHA, state=ConfigEntryState.LOADED)
        self.entry.add_to_hass(hass)
        self.device_proxies: dict[str, SimpleNamespace] = {}
        self.gateway_proxy = SimpleNamespace(
            config_entry=self.entry, device_proxies=self.device_proxies
        )
        hass.data[ZHA] = SimpleNamespace(gateway_proxy=self.gateway_proxy)
        self.coordinator = self.add("00:00:00:00:00:00:00:00", coordinator=True)

    def add(self, ieee: str, *, coordinator: bool = False) -> SimpleNamespace:
        """Add an available device, and return what ZHA knows of it."""
        device = dr.async_get(self.hass).async_get_or_create(
            config_entry_id=self.entry.entry_id, identifiers={(ZHA, ieee)}
        )
        proxy = SimpleNamespace(
            device_id=device.id,
            device=SimpleNamespace(available=True, is_active_coordinator=coordinator),
        )
        self.device_proxies[ieee] = proxy
        return proxy.device


class _ZWave:  # pylint: disable=too-few-public-methods
    """A Z-Wave JS network: its entry, and the client in its runtime data."""

    def __init__(self, hass: HomeAssistant, **kwargs: Any) -> None:
        """Load Z-Wave JS with a controller, and no other node yet."""
        self.hass = hass
        self.entry = MockConfigEntry(
            domain=ZWAVE_JS, **({"state": ConfigEntryState.LOADED} | kwargs)
        )
        self.entry.add_to_hass(hass)
        self.nodes: dict[int, SimpleNamespace] = {}
        self.driver = SimpleNamespace(
            controller=SimpleNamespace(home_id=HOME_ID, nodes=self.nodes)
        )
        self.entry.runtime_data = SimpleNamespace(
            client=SimpleNamespace(driver=self.driver)
        )
        self.controller = self.add(1, controller=True)

    def add(self, node_id: int, *, controller: bool = False) -> SimpleNamespace:
        """Add a node that is alive, and its device, and return the node."""
        dr.async_get(self.hass).async_get_or_create(
            config_entry_id=self.entry.entry_id,
            identifiers={(ZWAVE_JS, f"{HOME_ID}-{node_id}")},
        )
        node = self.nodes[node_id] = SimpleNamespace(
            node_id=node_id, is_controller_node=controller, status=NodeStatus.ALIVE
        )
        return node


class _Matter:  # pylint: disable=too-few-public-methods
    """A Matter network: its entry, and the client of its adapter."""

    def __init__(self, hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch) -> None:
        """Load Matter without any node yet."""
        self.hass = hass
        self.entry = MockConfigEntry(domain=MATTER, state=ConfigEntryState.LOADED)
        self.entry.add_to_hass(hass)
        self.nodes: list[SimpleNamespace] = []
        self.client = SimpleNamespace(
            connection=SimpleNamespace(connected=True),
            server_info=SimpleNamespace(),
            get_nodes=lambda: self.nodes,
        )
        adapter = SimpleNamespace(matter_client=self.client)
        package = "homeassistant.components.matter"
        for name, module in {
            package: SimpleNamespace(),
            f"{package}.const": SimpleNamespace(ID_TYPE_DEVICE_ID="deviceid"),
            f"{package}.helpers": SimpleNamespace(
                get_matter=lambda _: adapter,
                get_device_id=lambda _, endpoint: endpoint.key,
            ),
        }.items():
            monkeypatch.setitem(sys.modules, name, module)

    def add(self, key: str, *, bridged: bool = False) -> SimpleNamespace:
        """Add an available node with one endpoint, and its device."""
        dr.async_get(self.hass).async_get_or_create(
            config_entry_id=self.entry.entry_id,
            identifiers={(MATTER, f"deviceid_{key}")},
        )
        endpoint = SimpleNamespace(
            key=key,
            is_bridged_device=bridged,
            device_info=SimpleNamespace(reachable=True),
        )
        node = SimpleNamespace(available=True, endpoints={0: endpoint})
        self.nodes.append(node)
        return node


@pytest.fixture(autouse=True)
def fixture_unloaded_at_the_end(hass: HomeAssistant) -> Iterator[None]:
    """Leave the stand-in networks not loaded, once the test is done.

    Home Assistant unloads what is loaded when a test ends, and could not
    import either integration to do so.
    """
    yield
    for entry in hass.config_entries.async_entries():
        if entry.domain in (MATTER, ZHA, ZWAVE_JS):
            entry.mock_state(hass, ConfigEntryState.NOT_LOADED)


def _read(hass: HomeAssistant, lasts: Lasts) -> Reading:
    """Return what the mesh check found."""
    return async_read_mesh_devices(hass, lasts)[MESH_DEVICES_OFFLINE]


def test_the_check_is_a_reliable_one_of_the_catalogue() -> None:
    """Test the reader is for a check the catalogue has, in its lens."""
    check = CHECKS_BY_KEY[MESH_DEVICES_OFFLINE]

    assert check.lens is Lens.RELIABLE
    assert check.weight == WEIGHT_BROKEN


@pytest.mark.parametrize(
    ("path", "premise"),
    [
        # Where ZHA keeps its gateway proxy, and when.
        (("zha", "const.py"), 'DATA_ZHA = "zha"\n'),
        (
            ("zha", "__init__.py"),
            (
                "ha_zha_data.gateway_proxy = ZHAGatewayProxy(hass, config_entry, "
                "zha_gateway)\n"
            ),
        ),
        (("zha", "__init__.py"), "ha_zha_data.gateway_proxy = None\n"),
        # What ZHA's own `zha/devices` command hands the frontend.
        (
            ("zha", "websocket_api.py"),
            (
                "device.zha_device_info for device in "
                "zha_gateway_proxy.device_proxies.values()"
            ),
        ),
        (("zha", "helpers.py"), "ATTR_AVAILABLE: info.available,\n"),
        (
            ("zha", "helpers.py"),
            (
                "device_info[ATTR_ACTIVE_COORDINATOR] = "
                "self.device.is_active_coordinator\n"
            ),
        ),
        (
            ("zha", "helpers.py"),
            "zha_device_proxy.device_id = device_registry_device.id\n",
        ),
        # Where Z-Wave JS keeps its client, and how it names a node's device.
        (("zwave_js", "models.py"), "    client: ZwaveClient\n"),
        (("zwave_js", "__init__.py"), "entry.runtime_data = entry_runtime_data\n"),
        (
            ("zwave_js", "helpers.py"),
            'return (DOMAIN, f"{driver.controller.home_id}-{node.node_id}")\n',
        ),
        # How Matter hands out its client, and names a device.
        (("matter", "helpers.py"), "def get_matter(hass: HomeAssistant)"),
        (("matter", "helpers.py"), "def get_device_id("),
        (("matter", "const.py"), 'ID_TYPE_DEVICE_ID = "deviceid"'),
    ],
)
def test_home_assistant_keeps_them_where_spook_reads(
    path: tuple[str, str], premise: str
) -> None:
    """Test the installed Home Assistant still has what the reader rests on.

    Read off the files: both integrations need a library the tests do not
    install, so neither can be imported.
    """
    assert premise in _COMPONENTS.joinpath(*path).read_text()


async def test_neither_network_is_nothing_to_look_at(hass: HomeAssistant) -> None:
    """Test a home without ZHA or Z-Wave JS has nothing to judge."""
    assert _read(hass, Lasts(hass)) == NOTHING_TO_LOOK_AT


async def test_only_the_coordinator_and_controller_is_nothing_to_look_at(
    hass: HomeAssistant,
) -> None:
    """Test Home Assistant's own end of each network is not a device in it."""
    zigbee = _Zigbee(hass)
    zwave = _ZWave(hass)

    # Neither is ever judged, so not even dead ones fail.
    zigbee.coordinator.available = False
    zwave.controller.status = NodeStatus.DEAD

    assert _read(hass, Lasts(hass)) == NOTHING_TO_LOOK_AT


async def test_offline_counts_after_a_day(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a device the network calls offline counts once it was for a day.

    Both networks in one share.
    """
    zigbee = _Zigbee(hass)
    zwave = _ZWave(hass)
    offline = zigbee.add("00:0d:6f:00:00:00:00:01")
    zigbee.add("00:0d:6f:00:00:00:00:02")
    zigbee.add("00:0d:6f:00:00:00:00:03")
    dead = zwave.add(2)
    zwave.add(3)
    # Asleep is how a battery node spends its day.
    zwave.add(4).status = NodeStatus.ASLEEP
    offline.available = False
    dead.status = NodeStatus.DEAD
    lasts = Lasts(hass)

    assert _read(hass, lasts) == PASSED

    freezer.tick(A_DAY - timedelta(minutes=1))
    assert _read(hass, lasts) == PASSED

    freezer.tick(timedelta(minutes=1))
    assert _read(hass, lasts) == Reading(CheckState.FAILED, credit=Fraction(4, 6))


async def test_offline_says_when_it_counts(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a device that is offline says when it counts, until it does."""
    zigbee = _Zigbee(hass)
    zigbee.add("00:0d:6f:00:00:00:00:01").available = False
    zigbee.add("00:0d:6f:00:00:00:00:02").available = False
    zigbee.add("00:0d:6f:00:00:00:00:03")
    lasts = Lasts(hass)
    counts_at = dt_util.utcnow() + A_DAY

    assert _read(hass, lasts).waiting == (counts_at, counts_at)

    freezer.tick(A_DAY)
    assert not _read(hass, lasts).waiting


async def test_offline_names_the_devices(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test each device offline is named, with whether it counts and since when."""
    zigbee = _Zigbee(hass)
    zwave = _ZWave(hass)
    zigbee.add("00:0d:6f:00:00:00:00:01").available = False
    for number in range(2, 5):
        zigbee.add(f"00:0d:6f:00:00:00:00:0{number}")
    dead = zwave.add(2)
    lasts = Lasts(hass)
    registry = dr.async_get(hass)
    sensor = registry.async_get_device_by_identifier(
        (ZHA, "00:0d:6f:00:00:00:00:01"), zigbee.entry.entry_id
    )
    plug = registry.async_get_device_by_identifier(
        (ZWAVE_JS, f"{HOME_ID}-2"), zwave.entry.entry_id
    )
    assert sensor is not None
    assert plug is not None

    first = dt_util.utcnow()
    _read(hass, lasts)
    freezer.tick(A_DAY)
    second = dt_util.utcnow()
    dead.status = NodeStatus.DEAD

    reading = _read(hass, lasts)

    assert reading == Reading(CheckState.FAILED, credit=Fraction(4, 5))
    assert reading.found == (
        Found(FoundKind.DEVICE, sensor.id, counts=True, first_seen=first),
        Found(FoundKind.DEVICE, plug.id, counts=False, first_seen=second),
    )


async def test_one_offline_of_a_few_never_says_when_it_counts(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test the one device offline of fewer than five is shown, without a time."""
    zigbee = _Zigbee(hass)
    zigbee.add("00:0d:6f:00:00:00:00:01").available = False
    zigbee.add("00:0d:6f:00:00:00:00:02")
    lasts = Lasts(hass)

    assert _read(hass, lasts).waiting == (None,)

    freezer.tick(A_DAY)
    reading = _read(hass, lasts)
    assert reading == PASSED
    assert reading.waiting == (None,)


async def test_two_offline_of_a_few_count_when_the_second_does(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test two devices offline of fewer than five both wait for the second."""
    zigbee = _Zigbee(hass)
    zigbee.add("00:0d:6f:00:00:00:00:01").available = False
    second = zigbee.add("00:0d:6f:00:00:00:00:02")
    zigbee.add("00:0d:6f:00:00:00:00:03")
    lasts = Lasts(hass)
    _read(hass, lasts)

    freezer.tick(timedelta(hours=12))
    second.available = False
    fails_at = dt_util.utcnow() + A_DAY
    assert _read(hass, lasts).waiting == (fails_at, fails_at)

    freezer.tick(timedelta(hours=12))
    assert _read(hass, lasts).waiting == (fails_at, fails_at)

    freezer.tick(timedelta(hours=12))
    assert not _read(hass, lasts).waiting


async def test_offline_counts_after_the_hours_somebody_set(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a device offline counts after the hours set, not after a day."""
    async_get_settings(hass).async_set_numbers({HAPPINESS_COUNTS_AFTER_HOURS: 2})
    zigbee = _Zigbee(hass)
    first = zigbee.add("00:0d:6f:00:00:00:00:01")
    second = zigbee.add("00:0d:6f:00:00:00:00:02")
    first.available = second.available = False
    lasts = Lasts(hass)

    assert _read(hass, lasts) == PASSED

    freezer.tick(timedelta(hours=1, minutes=59))
    assert _read(hass, lasts) == PASSED

    freezer.tick(timedelta(minutes=1))
    assert _read(hass, lasts) == FAILED


async def test_available_again_starts_over(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a device back on the network forgets how long it was gone."""
    zigbee = _Zigbee(hass)
    first = zigbee.add("00:0d:6f:00:00:00:00:01")
    second = zigbee.add("00:0d:6f:00:00:00:00:02")
    first.available = second.available = False
    lasts = Lasts(hass)
    _read(hass, lasts)
    freezer.tick(A_DAY - timedelta(hours=1))

    first.available = True
    assert _read(hass, lasts) == PASSED

    first.available = False
    freezer.tick(timedelta(hours=1))
    # Two of fewer than five would fail; one is still within its day.
    assert _read(hass, lasts) == PASSED

    freezer.tick(A_DAY)
    assert _read(hass, lasts) == FAILED


async def test_not_loaded_keeps_the_timer(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a network that is not loaded right now is not judged, timers kept.

    A reload or a retry says nothing about whether a device is there.
    """
    zwave = _ZWave(hass)
    zwave.add(2).status = NodeStatus.DEAD
    zwave.add(3).status = NodeStatus.DEAD
    lasts = Lasts(hass)
    _read(hass, lasts)
    freezer.tick(timedelta(hours=12))

    zwave.entry.mock_state(hass, ConfigEntryState.SETUP_RETRY)
    assert _read(hass, lasts) == NOTHING_TO_LOOK_AT

    freezer.tick(timedelta(hours=12))
    zwave.entry.mock_state(hass, ConfigEntryState.LOADED)
    assert _read(hass, lasts) == FAILED


async def test_a_disabled_device_is_skipped(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a device disabled in the device registry is not judged."""
    zigbee = _Zigbee(hass)
    first = zigbee.add("00:0d:6f:00:00:00:00:01")
    second = zigbee.add("00:0d:6f:00:00:00:00:02")
    first.available = second.available = False
    device_registry = dr.async_get(hass)
    device_registry.async_update_device(
        zigbee.device_proxies["00:0d:6f:00:00:00:00:02"].device_id,
        disabled_by=dr.DeviceEntryDisabler.USER,
    )
    lasts = Lasts(hass)
    _read(hass, lasts)
    freezer.tick(A_DAY)

    # One of one offline for a day is not more than one.
    assert _read(hass, lasts) == PASSED


async def test_a_skipped_device_is_not_judged(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test what Spook's skip list or label keeps out is not judged.

    The device, its area, its floor, or Spook's label on the device. Like
    a lamp somebody switches off at the wall, on purpose. Taken off the list
    again, it is judged again, with a day of its own from then on.
    """
    await async_follow_exclusions(hass)
    label_id = async_label_id(hass)
    assert label_id is not None
    settings = async_get_settings(hass)
    device_registry = dr.async_get(hass)
    floor = fr.async_get(hass).async_create("Upstairs")
    kitchen = ar.async_get(hass).async_create("Kitchen", floor_id=floor.floor_id)
    zigbee = _Zigbee(hass)
    zwave = _ZWave(hass)
    zigbee.add("00:0d:6f:00:00:00:00:01").available = False
    zwave.add(2).status = NodeStatus.DEAD
    lamp = zigbee.device_proxies["00:0d:6f:00:00:00:00:01"].device_id
    plug = device_registry.async_get_device_by_identifier(
        (ZWAVE_JS, f"{HOME_ID}-2"), zwave.entry.entry_id
    )
    assert plug is not None
    device_registry.async_update_device(lamp, area_id=kitchen.id)
    lasts = Lasts(hass)

    async def offline() -> set[str]:
        await hass.async_block_till_done()
        return {found.thing_id for found in _read(hass, lasts).found}

    assert await offline() == {lamp, plug.id}

    settings.async_add_exclusion("device", lamp)
    assert await offline() == {plug.id}
    settings.async_remove_exclusion("device", lamp)

    settings.async_add_exclusion("area", kitchen.id)
    assert await offline() == {plug.id}
    settings.async_remove_exclusion("area", kitchen.id)

    settings.async_add_exclusion("floor", floor.floor_id)
    assert await offline() == {plug.id}
    settings.async_remove_exclusion("floor", floor.floor_id)

    device_registry.async_update_device(lamp, labels={label_id})
    assert await offline() == {plug.id}

    # A day later, the lamp was never judged, so its day did not run along.
    # Back from the label, it starts one of its own. Two offline of a few,
    # so the plug waits for the lamp's day too.
    freezer.tick(A_DAY)
    device_registry.async_update_device(lamp, labels=set())
    await hass.async_block_till_done()
    assert _read(hass, lasts).found == (
        Found(FoundKind.DEVICE, lamp, counts=False, first_seen=dt_util.utcnow()),
        Found(
            FoundKind.DEVICE,
            plug.id,
            counts=False,
            first_seen=dt_util.utcnow() - A_DAY,
        ),
    )


def _retrying(zwave: _ZWave) -> None:
    """Have Z-Wave JS retry its setup."""
    zwave.entry.mock_state(zwave.hass, ConfigEntryState.SETUP_RETRY)


def _without_driver(zwave: _ZWave) -> None:
    """Have Z-Wave JS loaded, with a client that lost its driver."""
    zwave.entry.runtime_data.client.driver = None


@pytest.mark.parametrize(
    "silence",
    [
        pytest.param(_retrying, id="network retrying"),
        pytest.param(_without_driver, id="network that cannot be read"),
    ],
)
async def test_a_device_skipped_while_its_network_is_silent_loses_its_timer(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, silence: Any
) -> None:
    """Test a device skipped while its network says nothing loses its timer.

    Taken off the list again before the network is back, it starts a day of
    its own, the same as with its network there.
    """
    await async_follow_exclusions(hass)
    settings = async_get_settings(hass)
    zwave = _ZWave(hass)
    zwave.add(2).status = NodeStatus.DEAD
    plug = dr.async_get(hass).async_get_device_by_identifier(
        (ZWAVE_JS, f"{HOME_ID}-2"), zwave.entry.entry_id
    )
    assert plug is not None
    lasts = Lasts(hass)
    _read(hass, lasts)
    freezer.tick(timedelta(hours=12))

    silence(zwave)
    settings.async_add_exclusion("device", plug.id)
    await hass.async_block_till_done()
    _read(hass, lasts)
    settings.async_remove_exclusion("device", plug.id)
    await hass.async_block_till_done()

    freezer.tick(timedelta(hours=12))
    zwave.entry.mock_state(hass, ConfigEntryState.LOADED)
    zwave.entry.runtime_data.client.driver = zwave.driver
    assert _read(hass, lasts).found == (
        Found(FoundKind.DEVICE, plug.id, counts=False, first_seen=dt_util.utcnow()),
    )


async def test_a_disabled_network_is_nothing_to_look_at(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test an entry Home Assistant never sets up has nothing to judge.

    Its devices forget their timers, unlike those of an entry that is only
    not loaded for now.
    """
    zwave = _ZWave(
        hass,
        state=ConfigEntryState.NOT_LOADED,
        disabled_by=ConfigEntryDisabler.USER,
    )
    zwave.add(2).status = NodeStatus.DEAD
    device = dr.async_get(hass).async_get_device_by_identifier(
        (ZWAVE_JS, f"{HOME_ID}-2"), zwave.entry.entry_id
    )
    assert device is not None
    lasts = Lasts(hass)
    assert not lasts.async_has_lasted(MESH_DEVICES_OFFLINE, device.id, A_DAY)
    freezer.tick(A_DAY)

    assert _read(hass, lasts) == NOTHING_TO_LOOK_AT
    assert not lasts.async_has_lasted(MESH_DEVICES_OFFLINE, device.id, A_DAY)


async def test_a_device_that_is_gone_is_forgotten(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_storage: dict[str, Any],
) -> None:
    """Test the timer goes with the device, and a restart keeps the rest."""
    zigbee = _Zigbee(hass)
    for ieee in ("01", "02", "03"):
        zigbee.add(f"00:0d:6f:00:00:00:00:{ieee}").available = False
    lasts = await async_load_lasts(hass)
    _read(hass, lasts)
    freezer.tick(timedelta(hours=12))

    del zigbee.device_proxies["00:0d:6f:00:00:00:00:01"]
    _read(hass, lasts)
    hass.bus.async_fire(EVENT_HOMEASSISTANT_FINAL_WRITE)
    await hass.async_block_till_done()

    assert set(hass_storage[STORAGE_KEY]["data"][MESH_DEVICES_OFFLINE]) == {
        proxy.device_id for proxy in zigbee.device_proxies.values()
    } - {zigbee.device_proxies["00:00:00:00:00:00:00:00"].device_id}

    # A new run picks the day up where it was.
    del hass.data[DATA_HAPPINESS_LASTS]
    restarted = await async_load_lasts(hass)
    assert _read(hass, restarted) == PASSED

    freezer.tick(timedelta(hours=12))
    assert _read(hass, restarted) == FAILED


@pytest.mark.parametrize(
    "break_it",
    [
        pytest.param(
            lambda zigbee, _: setattr(zigbee.gateway_proxy, "device_proxies", None),
            id="zha without its device proxies",
        ),
        pytest.param(
            lambda zigbee, _: setattr(zigbee.hass.data[ZHA], "gateway_proxy", None),
            id="zha loaded without a gateway",
        ),
        pytest.param(
            lambda zigbee, _: zigbee.hass.data.pop(ZHA),
            id="zha without its data",
        ),
        pytest.param(
            lambda _, zwave: setattr(zwave.entry.runtime_data.client, "driver", None),
            id="z-wave js disconnected",
        ),
        pytest.param(
            lambda _, zwave: delattr(zwave.entry.runtime_data, "client"),
            id="z-wave js keeping its client elsewhere",
        ),
        pytest.param(
            lambda _, zwave: delattr(zwave.nodes[2], "status"),
            id="a z-wave node without a status",
        ),
    ],
)
async def test_a_network_that_cannot_be_read_could_not_look(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, break_it: Any
) -> None:
    """Test a loaded network Spook cannot read makes the check could not look.

    Even with the other network fine: a share over half the home is not the
    home. And every timer stays, since nothing was learned.
    """
    zigbee = _Zigbee(hass)
    zwave = _ZWave(hass)
    zigbee.add("00:0d:6f:00:00:00:00:01").available = False
    zwave.add(2).status = NodeStatus.DEAD
    lasts = Lasts(hass)
    _read(hass, lasts)
    freezer.tick(timedelta(hours=12))

    break_it(zigbee, zwave)

    assert _read(hass, lasts) == COULD_NOT_LOOK

    freezer.tick(timedelta(hours=12))
    zigbee.hass.data[ZHA] = SimpleNamespace(gateway_proxy=zigbee.gateway_proxy)
    zigbee.gateway_proxy.device_proxies = zigbee.device_proxies
    zwave.entry.runtime_data = SimpleNamespace(
        client=SimpleNamespace(driver=zwave.driver)
    )
    zwave.nodes[2].status = NodeStatus.DEAD
    assert _read(hass, lasts) == FAILED


async def test_matter_offline_counts_after_a_day(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test an unavailable node or unreachable bridged device counts."""
    matter = _Matter(hass, monkeypatch)
    unavailable = matter.add("1")
    unreachable = matter.add("2", bridged=True)
    matter.add("3")
    matter.add("4", bridged=True)
    matter.add("5")
    unavailable.available = False
    unreachable.endpoints[0].device_info.reachable = False
    lasts = Lasts(hass)

    assert _read(hass, lasts) == PASSED

    freezer.tick(A_DAY)
    assert _read(hass, lasts) == Reading(CheckState.FAILED, credit=Fraction(3, 5))


@pytest.mark.parametrize("reachable", [(True, False), (False, True)])
async def test_matter_endpoints_of_one_device_count_once(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch, reachable: tuple[bool, bool]
) -> None:
    """Test a device is offline when any of its endpoints is, whichever it is."""
    matter = _Matter(hass, monkeypatch)
    node = matter.add("1", bridged=True)
    node.endpoints[0].device_info.reachable = reachable[0]
    node.endpoints[1] = SimpleNamespace(
        key="1",
        is_bridged_device=True,
        device_info=SimpleNamespace(reachable=reachable[1]),
    )

    assert len(_read(hass, Lasts(hass)).found) == 1


async def test_a_bridged_matter_device_without_info_is_not_offline(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test a bridge that says nothing about a device does not stop the check."""
    matter = _Matter(hass, monkeypatch)
    node = matter.add("1", bridged=True)
    node.endpoints[0].device_info = None

    reading = _read(hass, Lasts(hass))

    assert reading == PASSED
    assert not reading.found


async def test_matter_without_server_info_could_not_look(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test a loaded Matter that cannot be read makes the check could not look."""
    matter = _Matter(hass, monkeypatch)
    matter.client.server_info = None

    assert _read(hass, Lasts(hass)) == COULD_NOT_LOOK


async def test_matter_disconnected_could_not_look(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test cached nodes of a disconnected client are not judged."""
    matter = _Matter(hass, monkeypatch)
    matter.add("1")
    matter.client.connection.connected = False

    assert _read(hass, Lasts(hass)) == COULD_NOT_LOOK
