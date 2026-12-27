"""How long X-ray takes to read a large home, and how much it sends.

A made-up home, the same every time: 30 areas on three floors, 400 devices
and 3,000 entities. Three Zigbee sticks with devices behind them, plugs the
router sees too, a few devices without a room. And a Zigbee network of its
own, for its links: 60 devices, 15 of them routers. And a Z-Wave network
of 60 nodes, each with a route of its own. And a busy Bluetooth home: five
proxies that each hear 400 addresses, 60 of them devices of Home
Assistant, the rest the neighbours'. The numbers are printed,
and held to ceilings well above them, so only a real slowdown fails.
"""

from __future__ import annotations

import gzip
import random
import time
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry

from homeassistant.config_entries import ConfigEntryState
from homeassistant.const import STATE_UNAVAILABLE
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
    floor_registry as fr,
    issue_registry as ir,
)
from homeassistant.components.lovelace.dashboard import LovelaceStorage
from homeassistant.helpers.json import json_bytes
from homeassistant.setup import async_setup_component
from zwave_js_server.event import Event

from custom_components.spook.xray.model import (
    KIND_HUB,
    async_area,
    async_focus,
    async_integration_names,
    async_overview,
    async_read_model,
    between,
)
from custom_components.spook.base.configuration_cache import forget_dashboards
from custom_components.spook.const import DOMAIN
from custom_components.spook.issues.exclusions import IssueOwner, async_get_issue_owners
from custom_components.spook.usage.finding import async_sources
from custom_components.spook.xray.problems import async_problems
from custom_components.spook.xray.usage import (
    XrayUsage,
    async_impact,
    async_usage_counts,
)
from custom_components.spook.xray.connections import answer
from custom_components.spook.xray.connections.reading import read as read_connections
from custom_components.spook.xray.links import XrayLinks
from custom_components.spook.xray.links.behind import links_answer
from custom_components.spook.xray.links.link import route_known, route_of
from tests.xray.links.xray_bluetooth import Bluetooth
from tests.xray.links.xray_matter import Matter
from tests.xray.links.xray_zigbee import COORDINATOR, Zigbee
from tests.xray.links.xray_zigbee2mqtt import Zigbee2Mqtt, async_unload_mqtt
from tests.xray.links.zwave_network import (  # noqa: F401 # pylint: disable=unused-import
    HOME_ID,
    QUIET_STATISTICS,
    make_network,
    node_state,
    server,
)

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable

    from pytest_homeassistant.typing import MqttMockHAClient, MqttMockPahoClient

    from homeassistant.core import HomeAssistant

_FLOORS = ("Ground floor", "First floor", "Second floor")
_ROOMS = (
    "Kitchen",
    "Living room",
    "Bedroom",
    "Bathroom",
    "Office",
    "Hallway",
    "Storage",
    "Laundry",
    "Studio",
    "Garage",
)
_DEVICES = 400
_ENTITIES = 3000

# Ceilings, a few times what a laptop takes, for a slow runner in CI.
_READ_SECONDS = 0.25
_OVERVIEW_SECONDS = 0.1
# A row says enough to draw the device without asking again: what it is,
# its integration's name, its twin, its room's source, its battery. That is
# most of the bytes, and a flag for each way a room comes from another
# device is a row's worth of them: 400 devices say about 10 kB more.
# Home Assistant's websocket compresses what it sends, so what travels is
# held to a ceiling of its own.
_OVERVIEW_BYTES = 170_000
_OVERVIEW_GZIPPED_BYTES = 30_000
_AREA_BYTES = 50_000
# The focus of the busiest hub names every device behind it, with its row.
_FOCUS_SECONDS = 0.01
_FOCUS_BYTES = 30_000
# The slowest chain there is: two devices that do not hang together, so
# all that hangs together with the first is walked.
_BETWEEN_SECONDS = 0.002
# A Zigbee network of 60 devices, read from memory, every time it is asked.
_LINKS_SECONDS = 0.02
_LINKS_BYTES = 80_000
_ROUTE_SECONDS = 0.002
# What leans on every link, worked out for the answer each time it is asked.
_BEHIND_SECONDS = 0.01
# A Z-Wave node names every hop of its own route.
_ZWAVE_LINKS_BYTES = 160_000
# The Connections of the large home with its Zigbee network: read anew at
# every ask, the home once and the floor or room a cut of it.
_CONNECTIONS_SECONDS = 0.05
# Five proxies of 400 addresses each, read every five minutes.
_BLUETOOTH_PROXIES = 5
_BLUETOOTH_HEARD = 400
_BLUETOOTH_DEVICES = 60
_BLUETOOTH_SECONDS = 0.02
_BLUETOOTH_BYTES = 200_000


def _time(function: Callable[[], Any], rounds: int) -> float:
    """Return the best time a function took of a few rounds, in seconds."""
    best = float("inf")
    for _ in range(rounds):
        started = time.perf_counter()
        function()
        best = min(best, time.perf_counter() - started)
    return best


def large_home(hass: HomeAssistant) -> list[str]:  # pylint: disable=too-many-locals
    """Put the large home in the registries. Returns the IDs of the areas."""
    random_ = random.Random(2026)  # noqa: S311
    floors = fr.async_get(hass)
    areas = ar.async_get(hass)
    area_ids = []
    for level, floor in enumerate(_FLOORS):
        floor_id = floors.async_create(floor, level=level).floor_id
        area_ids.extend(
            areas.async_create(f"{floor} {room}", floor_id=floor_id).id
            for room in _ROOMS
        )

    devices = dr.async_get(hass)
    entities = er.async_get(hass)
    entries: dict[str, MockConfigEntry] = {}

    def entry(domain: str) -> MockConfigEntry:
        if domain not in entries:
            entries[domain] = MockConfigEntry(domain=domain)
            entries[domain].add_to_hass(hass)
        return entries[domain]

    sticks = [
        devices.async_get_or_create(
            config_entry_id=entry("zha").entry_id,
            identifiers={("zha", f"stick_{number}")},
            name=f"Zigbee stick {number}",
        ).id
        for number in range(3)
    ]

    # Devices until there are 400, the router's clients counted.
    own: list[tuple[str, str]] = []
    count = len(sticks)
    while count < _DEVICES:
        number = len(own)
        domain = random_.choice(("zha", "hue", "shelly", "esphome", "zwave_js"))
        mac = f"02:00:00:00:{number // 256:02x}:{number % 256:02x}"
        device = devices.async_get_or_create(
            config_entry_id=entry(domain).entry_id,
            identifiers={(domain, f"device_{number}")},
            name=f"Device {number}",
            manufacturer=domain.title(),
            model=f"Model {random_.randint(1, 40)}",
            via_device_id=random_.choice(sticks) if domain == "zha" else None,
            connections=(
                {(dr.CONNECTION_NETWORK_MAC, mac)} if domain == "shelly" else set()
            ),
        )
        own.append((device.id, domain))
        count += 1
        # One in twenty has no room yet.
        if number % 20:
            devices.async_update_device(device.id, area_id=random_.choice(area_ids))
        # The router sees every plug too.
        if domain == "shelly" and count < _DEVICES:
            devices.async_get_or_create(
                config_entry_id=entry("unifi").entry_id,
                identifiers={("unifi", mac)},
                connections={(dr.CONNECTION_NETWORK_MAC, mac)},
                name=f"Client {mac}",
            )
            count += 1

    # The entities, spread over the devices. A third is a diagnostic one, a
    # seventh says how full a battery is.
    for number in range(_ENTITIES):
        device_id, domain = own[number % len(own)]
        registered = entities.async_get_or_create(
            random_.choice(("sensor", "light", "switch", "binary_sensor")),
            domain,
            f"entity_{number}",
            config_entry=entry(domain),
            device_id=device_id,
            original_device_class="battery" if number % 7 == 0 else None,
            entity_category=(er.EntityCategory.DIAGNOSTIC if number % 3 == 0 else None),
        )
        hass.states.async_set(registered.entity_id, str(random_.randint(0, 100)))

    return area_ids


async def test_large_home(hass: HomeAssistant) -> None:  # pylint: disable=too-many-locals
    """Test a large home is read, shown and sized well within its ceilings."""
    area_ids = large_home(hass)

    # Cold: the first read of all, before anything is cached anywhere. The
    # names of the integrations too: in a home they were looked up while
    # setting up, here they come from disk.
    started = time.perf_counter()
    names = await async_integration_names(hass)
    model = async_read_model(hass, names)
    cold = time.perf_counter() - started
    read = _time(lambda: async_read_model(hass, names), 5)

    # What a call of spook/xray/overview does on a kept model: read the
    # states, and turn it into JSON.
    warm = _time(lambda: json_bytes(async_overview(hass, model)), 5)
    overview = json_bytes(async_overview(hass, model))
    overview_gzipped = len(gzip.compress(overview))
    area_bytes = max(
        len(json_bytes(async_area(hass, model, area_id))) for area_id in area_ids
    )
    no_room_bytes = len(json_bytes(async_area(hass, model, None)))

    # The busiest hub, and a device behind another hub, which it does not
    # hang together with.
    hubs = sorted(
        (device for device in model.devices.values() if device.kind == KIND_HUB),
        key=lambda device: -len(device.behind),
    )
    busiest, other = hubs[0], hubs[1]
    focus = _time(lambda: json_bytes(async_focus(hass, model, device_id=busiest.id)), 5)
    focus_bytes = len(json_bytes(async_focus(hass, model, device_id=busiest.id)))
    apart = _time(lambda: between(model, busiest.behind[0], other.behind[0]), 5)

    report = (
        f"{len(model.devices)} devices, {len(model.entities)} entities, "
        f"{len(model.areas)} areas: read {cold * 1000:.1f} ms cold, "
        f"{read * 1000:.1f} ms again, overview call {warm * 1000:.1f} ms warm, "
        f"overview {len(overview):,} bytes, {overview_gzipped:,} gzipped, "
        f"largest area {area_bytes:,} bytes, no room {no_room_bytes:,} bytes, "
        f"focus of a hub of {len(busiest.behind)} {focus * 1000:.1f} ms "
        f"{focus_bytes:,} bytes, between hubs {apart * 1000:.2f} ms"
    )
    print(report)  # noqa: T201

    assert len(model.entities) == _ENTITIES
    assert len(model.devices) == _DEVICES
    assert read < _READ_SECONDS, report
    assert warm < _OVERVIEW_SECONDS, report
    assert len(overview) < _OVERVIEW_BYTES, report
    assert overview_gzipped < _OVERVIEW_GZIPPED_BYTES, report
    assert area_bytes < _AREA_BYTES, report
    assert between(model, busiest.behind[0], other.behind[0]) is None
    assert focus < _FOCUS_SECONDS, report
    assert focus_bytes < _FOCUS_BYTES, report
    assert apart < _BETWEEN_SECONDS, report


_AUTOMATIONS = 150
_SCRIPTS = 40
_DASHBOARDS = 10
_CARDS = 40

# Ceilings for what uses what, a few times what a laptop takes.
_USAGES_COLD_SECONDS = 5.0
# Taken at every ask, so it has to be far under a millisecond.
_FINGERPRINT_SECONDS = 0.001
_USAGES_WARM_SECONDS = 0.002
# Home Assistant resolves every room, floor and label that reaches the hub
# behind it, the way an action would: a floor is thousands of entities.
_IMPACT_SECONDS = 0.025
_COUNTS_SECONDS = 0.25


def _actions(
    random_: random.Random, entity_ids: list[str], area_ids: list[str]
) -> list[Any]:
    """Return a few actions naming entities, an area, and a template."""
    return [
        {
            "action": "light.turn_on",
            "target": {"entity_id": random_.sample(entity_ids, 3)},
        },
        {"action": "light.turn_off", "target": {"area_id": random_.choice(area_ids)}},
        {
            "condition": "template",
            "value_template": "{{ is_state('"
            + random_.choice(entity_ids)
            + "', 'on') }}",
        },
    ]


async def _places(
    hass: HomeAssistant, hass_storage: dict[str, Any], area_ids: list[str]
) -> None:
    """Put the automations, scripts and dashboards of a large home in place."""
    random_ = random.Random(2027)  # noqa: S311
    entity_ids = sorted(er.async_get(hass).entities)

    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": [
                {
                    "id": f"automation_{number}",
                    "alias": f"Automation {number}",
                    "triggers": [
                        {
                            "trigger": "state",
                            "entity_id": random_.choice(entity_ids),
                            "to": "on",
                        }
                    ],
                    "actions": _actions(random_, entity_ids, area_ids),
                }
                for number in range(_AUTOMATIONS)
            ]
        },
    )
    assert await async_setup_component(
        hass,
        "script",
        {
            "script": {
                f"script_{number}": {
                    "alias": f"Script {number}",
                    "sequence": _actions(random_, entity_ids, area_ids),
                }
                for number in range(_SCRIPTS)
            }
        },
    )

    assert await async_setup_component(hass, "lovelace", {})
    dashboards = hass.data["lovelace"].dashboards
    for number in range(_DASHBOARDS):
        hass_storage[f"lovelace.dash_{number}"] = {
            "version": 1,
            "key": f"lovelace.dash_{number}",
            "data": {
                "config": {
                    "views": [
                        {
                            "path": f"view_{view}",
                            "cards": [
                                {"type": "tile", "entity": random_.choice(entity_ids)}
                                for _ in range(_CARDS)
                            ],
                        }
                        for view in range(3)
                    ]
                }
            },
        }
        dashboards[f"dash-{number}"] = LovelaceStorage(
            hass,
            {"id": f"dash_{number}", "url_path": f"dash-{number}", "mode": "storage"},
        )
    await hass.async_block_till_done()


async def _best(function: Callable[[], Awaitable[Any]], rounds: int) -> float:
    """Return the best time an async function took of a few rounds, in seconds."""
    best = float("inf")
    for _ in range(rounds):
        started = time.perf_counter()
        await function()
        best = min(best, time.perf_counter() - started)
    return best


async def test_who_uses_what_in_a_large_home(  # pylint: disable=too-many-locals
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """Test what uses what in a large home is read, kept and asked within its ceilings."""
    # The tests run the event loop in debug mode, which looks up where
    # every task and callback came from. Each dashboard hands the loop a
    # turn, and in debug mode that turn costs many times what it costs in
    # a running Home Assistant: it would be most of what is measured.
    hass.loop.set_debug(False)
    area_ids = large_home(hass)
    await _places(hass, hass_storage, area_ids)
    model = async_read_model(hass, await async_integration_names(hass))
    usage = XrayUsage(hass)

    # Cold: every automation, script and dashboard read for the first time.
    started = time.perf_counter()
    usages = await usage.async_usages()
    cold = time.perf_counter() - started

    # The dashboards on their own, read again from scratch: the part of the
    # cold read that grows with every card.
    forget_dashboards()
    dashboard_sources = [
        source for source in await async_sources(hass) if source.key[0] == "dashboard"
    ]
    started = time.perf_counter()
    for source in dashboard_sources:
        await source.read()
    dashboards_cold = time.perf_counter() - started

    # What every ask takes first: what each place is read from, nothing read.
    fingerprint = await _best(lambda: async_sources(hass), 20)
    warm = await _best(usage.async_usages, 20)
    assert await usage.async_usages() is usages

    hub = max(model.devices.values(), key=lambda device: len(device.behind))
    impact = await _best(
        _awaitable(lambda: async_impact(hass, model, usages, device_id=hub.id)), 5
    )
    impact_bytes = len(json_bytes(async_impact(hass, model, usages, device_id=hub.id)))
    counts = await _best(_awaitable(lambda: async_usage_counts(hass, model, usages)), 3)
    counts_bytes = len(json_bytes(async_usage_counts(hass, model, usages)))

    report = (
        f"{len(usages.places)} places: read {cold * 1000:.0f} ms cold, "
        f"of which {_DASHBOARDS} dashboards of {_CARDS * 3} cards "
        f"{dashboards_cold * 1000:.0f} ms, "
        f"fingerprint {fingerprint * 1000:.3f} ms, warm ask "
        f"{warm * 1000:.3f} ms, impact of a hub of {len(hub.behind)} "
        f"{impact * 1000:.2f} ms {impact_bytes:,} bytes, counts "
        f"{counts * 1000:.1f} ms {counts_bytes:,} bytes"
    )
    print(report)  # noqa: T201

    assert len(usages.places) == _AUTOMATIONS + _SCRIPTS + _DASHBOARDS
    assert cold < _USAGES_COLD_SECONDS, report
    assert fingerprint < _FINGERPRINT_SECONDS, report
    assert warm < _USAGES_WARM_SECONDS, report
    assert impact < _IMPACT_SECONDS, report
    assert counts < _COUNTS_SECONDS, report


# Problems of the large home with 50 open repairs. Cold reads what uses
# what for the first time, for the repairs of automations without a room.
_PROBLEMS_COLD_SECONDS = 5.0
_PROBLEMS_WARM_SECONDS = 0.025
_PROBLEMS_BYTES = 60_000
_REPAIRS = 50


def _repairs(hass: HomeAssistant, random_: random.Random) -> None:
    """File 50 open repairs, of every kind of place they can sit.

    Twenty of Spook's about an automation without a room, ten about a
    dashboard, fifteen of Home Assistant's naming an entity, five naming
    nothing.
    """
    entity_ids = sorted(er.async_get(hass).entities)
    owners = async_get_issue_owners(hass)

    def file(domain: str, issue_id: str, **kwargs: Any) -> None:
        ir.async_create_issue(
            hass,
            domain,
            issue_id,
            is_fixable=False,
            severity=ir.IssueSeverity.WARNING,
            translation_key=issue_id,
            **kwargs,
        )

    for number in range(20):
        issue_id = f"automation_unknown_entity_references_{number}"
        owners[issue_id] = IssueOwner(
            "entity", f"automation.automation_{number}", (f"light.gone_{number}",)
        )
        file(DOMAIN, issue_id)
    for number in range(10):
        issue_id = f"lovelace_unknown_entity_references_{number}"
        owners[issue_id] = IssueOwner("dashboard", f"dash_{number}")
        file(DOMAIN, issue_id)
    for number in range(15):
        file(
            "zha",
            f"named_{number}",
            translation_placeholders={"entity": random_.choice(entity_ids)},
        )
    for number in range(5):
        file("hue", f"nothing_{number}")


async def test_problems_in_a_large_home(  # pylint: disable=too-many-locals
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """Test what wants a look in a large home with 50 repairs, within its ceilings."""
    hass.loop.set_debug(False)
    random_ = random.Random(2028)  # noqa: S311
    area_ids = large_home(hass)
    await _places(hass, hass_storage, area_ids)

    # Twenty devices not reachable: every entity of theirs.
    devices = dr.async_get(hass)
    entities = er.async_get(hass)
    for device_id in random_.sample(
        sorted(device.id for device in devices.devices), 20
    ):
        for entry in er.async_entries_for_device(entities, device_id):
            hass.states.async_set(entry.entity_id, STATE_UNAVAILABLE)
    _repairs(hass, random_)
    model = async_read_model(hass, await async_integration_names(hass))

    started = time.perf_counter()
    found = await async_problems(hass, model)
    cold = time.perf_counter() - started
    warm = await _best(lambda: async_problems(hass, model), 5)
    room = await _best(
        lambda: async_problems(hass, model, area_id=area_ids[0], whole=False), 5
    )
    sent = json_bytes(found)
    gzipped = len(gzip.compress(sent))

    report = (
        f"problems of {len(model.devices)} devices and {_REPAIRS} repairs: "
        f"{cold * 1000:.0f} ms cold, {warm * 1000:.1f} ms warm, a room "
        f"{room * 1000:.1f} ms, {len(sent):,} bytes, {gzipped:,} gzipped, "
        f"{found['counts']}"
    )
    print(report)  # noqa: T201

    assert found["counts"]["repairs"] == _REPAIRS
    assert found["counts"]["not_in_house"] >= 15  # noqa: PLR2004
    assert cold < _PROBLEMS_COLD_SECONDS, report
    assert warm < _PROBLEMS_WARM_SECONDS, report
    assert room < _PROBLEMS_WARM_SECONDS, report
    assert len(sent) < _PROBLEMS_BYTES, report


def _awaitable(function: Callable[[], Any]) -> Callable[[], Awaitable[Any]]:
    """Return a function that does the same, to be awaited."""

    async def _call() -> Any:
        return function()

    return _call


def zigbee_network(hass: HomeAssistant) -> tuple[Zigbee, list[str]]:
    """Build a Zigbee network of 60 devices: 15 routers, 44 that sleep.

    The routers stand in a mesh where each hears a few others, some of them
    the coordinator. Each routes home over one it hears, nearer the
    coordinator. Each end device is a child of a router. Returns the
    network and its end devices.
    """
    random_ = random.Random(2026)  # noqa: S311
    zigbee = Zigbee(hass, loaded=False)

    routers = [f"00:12:4b:00:00:00:01:{number:02x}" for number in range(15)]
    for number, router in enumerate(routers):
        zigbee.add(router, 0x1000 + number, "router", f"Router {number}")
    end_devices = [f"00:12:4b:00:00:00:02:{number:02x}" for number in range(44)]
    for number, end_device in enumerate(end_devices):
        zigbee.add(
            end_device,
            0x2000 + number,
            "end_device",
            f"Sensor {number}",
            lqi=random_.randint(20, 255),
            last_seen=1_764_800_000.0,
        )

    # The first four hear the coordinator. Every other routes over one
    # before it, and hears a few more.
    for number, router in enumerate(routers):
        if number < 4:  # noqa: PLR2004
            zigbee.hears(COORDINATOR, router, random_.randint(150, 255))
            zigbee.hears(
                router, COORDINATOR, random_.randint(150, 255), kind="coordinator"
            )
            zigbee.routes_home(router, 0x0000)
            continue

        parent = random_.randrange(number)
        zigbee.routes_home(router, 0x1000 + parent)
        for other in {parent, *random_.sample(range(number), min(3, number))}:
            zigbee.hears(routers[other], router, random_.randint(30, 255))
            zigbee.hears(router, routers[other], random_.randint(30, 255))

    for end_device in end_devices:
        zigbee.hears(
            random_.choice(routers),
            end_device,
            random_.randint(20, 255),
            kind="end_device",
            relationship="Child",
            sleeps=True,
        )

    zigbee.entry.mock_state(hass, ConfigEntryState.LOADED)
    return zigbee, end_devices


async def test_a_large_zigbee_network(hass: HomeAssistant) -> None:  # pylint: disable=too-many-locals
    """Test the links of a large Zigbee network are read and sized well."""
    zigbee, end_devices = zigbee_network(hass)
    readers = XrayLinks(hass)
    readers.async_start()

    started = time.perf_counter()
    found = await readers.async_read()
    cold = time.perf_counter() - started
    best = float("inf")
    for _ in range(5):
        started = time.perf_counter()
        await readers.async_read()
        best = min(best, time.perf_counter() - started)
    model = async_read_model(hass, await async_integration_names(hass))
    bare_bytes = len(json_bytes(found.as_dict()))
    links_bytes = len(json_bytes(links_answer(model, found)))
    links_gzipped = len(gzip.compress(json_bytes(links_answer(model, found))))
    behind = _time(lambda: links_answer(model, found), 5)

    devices = dr.async_get(hass)
    sensor = devices.async_get_device_by_identifier(
        ("zha", end_devices[0]), zigbee.entry.entry_id
    )
    assert sensor is not None
    route = _time(lambda: route_of(found.links, [sensor.id]), 5)
    readers.async_stop()
    zigbee.entry.mock_state(hass, ConfigEntryState.NOT_LOADED)

    report = (
        f"{len(found.links)} links, {len(found.signals)} signals: read "
        f"{cold * 1000:.1f} ms cold, {best * 1000:.1f} ms again, "
        f"{links_bytes:,} bytes ({bare_bytes:,} without behind), "
        f"{links_gzipped:,} gzipped, answer with behind {behind * 1000:.2f} ms, "
        f"route of a sensor {route * 1000:.2f} ms"
    )
    print(report)  # noqa: T201

    assert sum(link.uses for link in found.links) == 15 + 44
    assert best < _LINKS_SECONDS, report
    assert links_bytes < _LINKS_BYTES, report
    assert behind < _BEHIND_SECONDS, report
    assert route < _ROUTE_SECONDS, report


async def test_connections_of_a_large_home(hass: HomeAssistant) -> None:  # pylint: disable=too-many-locals
    """Test the Connections of a large home are read well within their ceiling.

    The large home with the large Zigbee network, its devices spread over
    the rooms. What `spook/xray/connections` does at every ask: the
    overview and the links answer, read once, then cut to what was asked.
    """
    area_ids = large_home(hass)
    zigbee, _end_devices = zigbee_network(hass)
    random_ = random.Random(2026)  # noqa: S311
    devices = dr.async_get(hass)
    for device in dr.async_entries_for_config_entry(devices, zigbee.entry.entry_id):
        devices.async_update_device(device.id, area_id=random_.choice(area_ids))

    readers = XrayLinks(hass)
    readers.async_start()
    found = await readers.async_read()
    model = async_read_model(hass, await async_integration_names(hass))

    def connections(**scope: str) -> dict[str, Any]:
        return answer(
            read_connections(async_overview(hass, model), links_answer(model, found)),
            **scope,
        )

    home = _time(connections, 5)
    floor_id = next(iter(fr.async_get(hass).async_list_floors())).floor_id
    floor = _time(lambda: connections(floor=floor_id), 5)
    room = _time(lambda: connections(area=area_ids[0]), 5)
    reading = read_connections(async_overview(hass, model), links_answer(model, found))
    home_bytes = len(json_bytes(answer(reading)))
    floor_bytes = len(json_bytes(answer(reading, floor=floor_id)))
    readers.async_stop()
    zigbee.entry.mock_state(hass, ConfigEntryState.NOT_LOADED)

    report = (
        f"{len(reading.devices)} connected devices, {len(found.links)} links: "
        f"home {home * 1000:.1f} ms {home_bytes:,} bytes, floor "
        f"{floor * 1000:.1f} ms {floor_bytes:,} bytes, room {room * 1000:.1f} ms"
    )
    print(report)  # noqa: T201

    assert home < _CONNECTIONS_SECONDS, report
    assert floor < _CONNECTIONS_SECONDS, report
    assert room < _CONNECTIONS_SECONDS, report


async def test_a_large_zigbee2mqtt_network(
    hass: HomeAssistant,
    mqtt_mock: MqttMockHAClient,  # noqa: ARG001 # pylint: disable=unused-argument
    mqtt_client_mock: MqttMockPahoClient,
) -> None:
    """Test the signals of a large Zigbee2MQTT network are read and sized well.

    60 devices through Home Assistant's own MQTT discovery, each with its
    link quality and last seen turned on.
    """
    random_ = random.Random(2026)  # noqa: S311
    zigbee2mqtt = Zigbee2Mqtt(hass)
    await zigbee2mqtt.async_bridge()
    for number in range(60):
        name = f"Sensor {number}"
        await zigbee2mqtt.async_device(
            f"0x00158d00000000{number:02x}", name, last_seen="ISO_8601"
        )
        await zigbee2mqtt.async_state(
            name,
            linkquality=random_.randint(0, 255),
            last_seen="2026-12-04T10:00:00Z",
        )
    readers = XrayLinks(hass)
    readers.async_start()

    started = time.perf_counter()
    found = await readers.async_read()
    cold = time.perf_counter() - started
    best = float("inf")
    for _ in range(5):
        started = time.perf_counter()
        await readers.async_read()
        best = min(best, time.perf_counter() - started)
    links_bytes = len(json_bytes(found.as_dict()))
    readers.async_stop()
    await async_unload_mqtt(hass, mqtt_client_mock)

    report = (
        f"{len(found.signals)} Zigbee2MQTT signals: read {cold * 1000:.1f} ms "
        f"cold, {best * 1000:.1f} ms again, {links_bytes:,} bytes"
    )
    print(report)  # noqa: T201

    assert len(found.signals) == 60  # noqa: PLR2004
    assert best < _LINKS_SECONDS, report
    assert links_bytes < _LINKS_BYTES, report


def thread_network(hass: HomeAssistant) -> tuple[Matter, list[str | None]]:
    """Build a Thread network of 60 Matter devices: 15 routers, 45 that sleep.

    Two border routers. The first four routers hear one of them, every
    other hears a few routers before it. Each sleeping device has one
    parent. Returns the network and the devices that sleep.
    """
    random_ = random.Random(2026)  # noqa: S311
    matter = Matter(hass)
    border_routers = [
        matter.add_border_router(f"00000000000000B{number}", f"hub-{number}")
        for number in range(2)
    ]
    routers = [str(number) for number in range(1, 16)]
    for router in routers:
        matter.add(int(router), "router", f"Router {router}")
    sleepers = [
        matter.add(number, "sleepy_end_device", f"Sensor {number}")
        for number in range(100, 145)
    ]

    for number, router in enumerate(routers):
        if number < 4:  # noqa: PLR2004
            matter.hears(router, border_routers[number % 2], random_.randint(2, 3))
            continue
        for other in random_.sample(routers[:number], min(3, number)):
            matter.hears(router, other, random_.randint(1, 3))
            matter.hears(other, router, random_.randint(1, 3))

    for number in range(100, 145):
        parent = random_.choice(routers)
        matter.hears(str(number), parent, random_.randint(1, 3))
        matter.hears(parent, str(number), random_.randint(1, 3))

    return matter, sleepers


async def test_a_large_thread_network(hass: HomeAssistant) -> None:
    """Test the links of a large Thread network are read and sized well.

    Asked of the server once, then answered from what it sent.
    """
    matter, sleepers = thread_network(hass)
    readers = XrayLinks(hass)
    readers.async_start()
    await matter.async_load()

    started = time.perf_counter()
    found = await readers.async_read()
    cold = time.perf_counter() - started
    best = float("inf")
    for _ in range(5):
        started = time.perf_counter()
        await readers.async_read()
        best = min(best, time.perf_counter() - started)
    links_bytes = len(json_bytes(found.as_dict()))
    route = _time(lambda: route_of(found.links, [sleepers[0] or ""]), 5)
    readers.async_stop()
    matter.entry.mock_state(hass, ConfigEntryState.NOT_LOADED)

    report = (
        f"{len(found.links)} links: read {cold * 1000:.1f} ms cold, "
        f"{best * 1000:.1f} ms again, {links_bytes:,} bytes, route of a sensor "
        f"{route * 1000:.2f} ms"
    )
    print(report)  # noqa: T201

    assert sum(link.uses for link in found.links) == 4 + 45
    assert matter.commands() == [("get_network_topology", {"refresh": False})]
    assert best < _LINKS_SECONDS, report
    assert links_bytes < _LINKS_BYTES, report
    assert route < _ROUTE_SECONDS, report


def _add_zwave_nodes(entry: MockConfigEntry) -> None:
    """Give a Z-Wave network 60 nodes: 15 that repeat, 44 that sleep.

    Each with a route of its own, straight or over up to three of the
    repeaters, the way Z-Wave JS last reached it.
    """
    random_ = random.Random(2026)  # noqa: S311
    repeaters = list(range(2, 17))
    nodes = entry.runtime_data.client.driver.controller.nodes
    for node_id in range(2, 61):
        hops = random_.sample(repeaters, random_.randint(0, 3))
        hops = [repeater for repeater in hops if repeater != node_id]
        state = {
            **node_state(node_id),
            "canSleep": node_id not in repeaters,
            "lastSeen": "2026-12-04T08:00:00+00:00",
            "statistics": {
                **QUIET_STATISTICS,
                "rssi": random_.randint(-100, -50),
                "lwr": {
                    "protocolDataRate": 3,
                    "repeaters": hops,
                    "rssi": random_.randint(-100, -50),
                    "repeaterRSSI": [random_.randint(-100, -50) for _ in hops],
                },
            },
        }
        # The house the network starts with is there already: no second
        # inclusion of it.
        if (node := nodes.get(node_id)) is not None:
            node.update(state)
            continue
        entry.runtime_data.client.driver.receive_event(
            Event(
                "node added",
                {
                    "source": "controller",
                    "event": "node added",
                    "node": state,
                    "result": {},
                },
            )
        )


async def test_a_large_zwave_network(
    hass: HomeAssistant,
    make_network: Callable[..., Awaitable[MockConfigEntry]],  # noqa: F811 # pylint: disable=redefined-outer-name
) -> None:
    """Test the links of a large Z-Wave network are read and sized well.

    60 nodes: 15 that repeat, 44 that sleep. Each has a route of its own,
    straight or over up to three of the repeaters, the way Z-Wave JS last
    reached it.
    """
    entry = await make_network()
    _add_zwave_nodes(entry)
    await hass.async_block_till_done()

    readers = XrayLinks(hass)
    readers.async_start()
    found = await readers.async_read()
    best = float("inf")
    for _ in range(5):
        started = time.perf_counter()
        await readers.async_read()
        best = min(best, time.perf_counter() - started)
    model = async_read_model(hass, await async_integration_names(hass))
    bare_bytes = len(json_bytes(found.as_dict()))
    links_bytes = len(json_bytes(links_answer(model, found)))
    behind = _time(lambda: links_answer(model, found), 5)
    sensor = dr.async_get(hass).async_get_device_by_identifier(
        ("zwave_js", f"{HOME_ID}-60"), entry.entry_id
    )
    assert sensor is not None
    sensor_route = route_of(found.links, [sensor.id])
    assert sensor_route[0].from_device == sensor.id
    assert route_known(sensor_route)
    route = _time(lambda: route_of(found.links, [sensor.id]), 5)
    readers.async_stop()

    report = (
        f"{len(found.links)} Z-Wave links, {len(found.signals)} signals: read "
        f"{best * 1000:.1f} ms, {links_bytes:,} bytes ({bare_bytes:,} without "
        f"behind), answer with behind {behind * 1000:.2f} ms, route of a sensor "
        f"{route * 1000:.2f} ms"
    )
    print(report)  # noqa: T201

    assert {link.route_for for link in found.links if link.uses} == {
        str(node_id) for node_id in range(2, 61)
    }
    assert best < _LINKS_SECONDS, report
    assert links_bytes < _ZWAVE_LINKS_BYTES, report
    assert behind < _BEHIND_SECONDS, report
    assert route < _ROUTE_SECONDS, report


async def test_a_busy_bluetooth_home(  # pylint: disable=too-many-locals
    hass: HomeAssistant, enable_bluetooth: None
) -> None:
    """Test a busy Bluetooth home is read fast, the way every five minutes does.

    Five proxies, each hearing 400 addresses: the 60 devices of the home,
    each by every proxy, and 340 of the neighbours' that are no link.
    """
    _ = enable_bluetooth
    random_ = random.Random(2026)  # noqa: S311
    home = Bluetooth(hass)
    devices = [f"A4:C1:38:00:01:{number:02X}" for number in range(_BLUETOOTH_DEVICES)]
    for number, address in enumerate(devices):
        home.device(address, f"Sensor {number}")
    for proxy_number in range(_BLUETOOTH_PROXIES):
        proxy = await home.proxy(
            f"AA:BB:CC:DD:EF:{proxy_number:02X}", f"Proxy {proxy_number}"
        )
        strangers = [
            f"5C:F3:{proxy_number:02X}:00:{number // 256:02X}:{number % 256:02X}"
            for number in range(_BLUETOOTH_HEARD - _BLUETOOTH_DEVICES)
        ]
        for address in (*devices, *strangers):
            home.hears(proxy, address, random_.randint(-100, -40))

    readers = XrayLinks(hass)
    readers.async_start()
    started = time.perf_counter()
    found = await readers.async_read()
    cold = time.perf_counter() - started
    best = float("inf")
    for _ in range(5):
        started = time.perf_counter()
        await readers.async_read()
        best = min(best, time.perf_counter() - started)
    links_bytes = len(json_bytes(found.as_dict()))
    readers.async_stop()
    home.stop()

    report = (
        f"{len(found.links)} Bluetooth links of "
        f"{_BLUETOOTH_PROXIES * _BLUETOOTH_HEARD} heard: read "
        f"{cold * 1000:.1f} ms cold, {best * 1000:.1f} ms again, "
        f"{links_bytes:,} bytes"
    )
    print(report)  # noqa: T201

    assert len(found.links) == _BLUETOOTH_PROXIES * _BLUETOOTH_DEVICES
    assert sum(link.uses for link in found.links) == _BLUETOOTH_DEVICES
    assert best < _BLUETOOTH_SECONDS, report
    assert links_bytes < _BLUETOOTH_BYTES, report
