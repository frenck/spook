"""How long X-ray takes to read a large home, and how much it sends.

A made-up home, the same every time: 30 areas on three floors, 400 devices
and 3,000 entities. Three Zigbee sticks with devices behind them, plugs the
router sees too, a few devices without a room. The numbers are printed, and
held to ceilings well above them, so only a real slowdown fails.
"""

from __future__ import annotations

import gzip
import random
import time
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry

from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
    floor_registry as fr,
)
from homeassistant.helpers.json import json_bytes

from custom_components.spook.xray import (
    KIND_HUB,
    async_area,
    async_focus,
    async_integration_names,
    async_overview,
    async_read_model,
    between,
)

if TYPE_CHECKING:
    from collections.abc import Callable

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
# most of the bytes. Home Assistant's websocket compresses what it sends,
# so what travels is held to a ceiling of its own.
_OVERVIEW_BYTES = 160_000
_OVERVIEW_GZIPPED_BYTES = 30_000
_AREA_BYTES = 50_000
# The focus of the busiest hub names every device behind it, with its row.
_FOCUS_SECONDS = 0.01
_FOCUS_BYTES = 30_000
# The slowest chain there is: two devices that do not hang together, so
# all that hangs together with the first is walked.
_BETWEEN_SECONDS = 0.002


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
