"""Tests for discovery over Bluetooth.

Through Home Assistant's own Bluetooth: its manager, its matcher, its
callbacks and its tracking of devices that go away. Only the adapter is
stood in for, with the advertisements Home Assistant's own Bluetooth tests
inject.
"""

# pylint: disable=redefined-outer-name
from __future__ import annotations

from datetime import timedelta
import logging
import time
from typing import TYPE_CHECKING, Any

import pytest
from pytest_homeassistant.common import MockConfigEntry, async_fire_time_changed
from pytest_homeassistant.components.bluetooth import (
    NON_CONNECTABLE_REMOTE_SOURCE_ADDRESS,
    FakeScanner,
    generate_ble_device,
    inject_advertisement_with_time_and_source_connectable,
    patch_bluetooth_time,
)

from homeassistant.components import bluetooth
from homeassistant.components.bluetooth.const import (
    FALLBACK_MAXIMUM_STALE_ADVERTISEMENT_SECONDS,
    UNAVAILABLE_TRACK_SECONDS,
)
from homeassistant.config_entries import SOURCE_BLUETOOTH, SOURCE_IGNORE, FlowType
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.helpers.discovery_flow import DiscoveryKey
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util

from custom_components.spook.const import DOMAIN
from custom_components.spook.discovery import DATA_DISCOVERY, HANDOFF_SETTLE_SECONDS
from custom_components.spook.discovery.entries import load_catalog
from custom_components.spook.discovery.listeners import (
    bluetooth as bluetooth_listener,
)

from .conftest import fake_install
from .helpers import bluetooth_advertisement, fixtures

if TYPE_CHECKING:
    from collections.abc import Callable

    from homeassistant.components.marketplace.repositories.base import Repository
    from homeassistant.core import HomeAssistant

    from .conftest import Discovery

RADIO = fixtures("meshtastic", "matches", "bluetooth")[0]
RADIO_UNIQUE_ID = "bluetooth:48:ca:43:5a:a1:b2"
POWER_STATION = fixtures("ef_ble", "matches", "bluetooth")[0]
# An EnOcean switch, heard by an adapter that can connect: the rule takes
# advertisements of either kind.
SWITCH = fixtures("enocean_ble", "matches", "bluetooth")[0]

# One callback for every Bluetooth rule of the catalog.
BLUETOOTH_RULES = sum(len(entry.bluetooth) for entry in load_catalog().values())


class _HearingScanner(FakeScanner):
    """An adapter that still hears the addresses the test says it does."""

    heard: set[str] = set()

    @property
    def discovered_devices_and_advertisement_data(self) -> dict[str, Any]:
        """Return what the adapter hears now."""
        return dict.fromkeys(self.heard, (None, None))


@pytest.fixture
async def bluetooth_discovery(
    enable_bluetooth: None, discovery: Discovery
) -> Discovery:
    """Return discovery, switched on, with Home Assistant's Bluetooth set up first."""
    _ = enable_bluetooth
    return discovery


def _advertise(
    hass: HomeAssistant,
    fixture: dict[str, Any],
    *,
    address: str | None = None,
    when: float | None = None,
) -> None:
    """Have a device advertise, as a local adapter would hear it."""
    address = address or fixture["address"]
    inject_advertisement_with_time_and_source_connectable(
        hass,
        generate_ble_device(address, fixture["name"]),
        bluetooth_advertisement(fixture),
        time.monotonic() if when is None else when,
        "local",
        fixture["connectable"],
    )


async def _advertised(
    hass: HomeAssistant,
    fixture: dict[str, Any],
    *,
    address: str | None = None,
    when: float | None = None,
) -> None:
    """Have a device advertise, and wait for discovery to act on it."""
    _advertise(hass, fixture, address=address, when=when)
    await hass.async_block_till_done(wait_background_tasks=True)


async def _time_passes(hass: HomeAssistant, since: float) -> None:
    """Let enough time pass for Home Assistant to call a silent device gone."""
    later = (
        since + UNAVAILABLE_TRACK_SECONDS + FALLBACK_MAXIMUM_STALE_ADVERTISEMENT_SECONDS
    )
    with patch_bluetooth_time(later):
        async_fire_time_changed(
            hass,
            dt_util.utcnow()
            + timedelta(
                seconds=UNAVAILABLE_TRACK_SECONDS
                + FALLBACK_MAXIMUM_STALE_ADVERTISEMENT_SECONDS
            ),
        )
        await hass.async_block_till_done(wait_background_tasks=True)


async def test_a_radio_gets_a_discovered_card(
    hass: HomeAssistant, bluetooth_discovery: Discovery
) -> None:
    """A Meshtastic radio in range shows up under Spook, by its address."""
    await _advertised(hass, RADIO)

    (flow,) = bluetooth_discovery.flows()
    assert flow["step_id"] == "explain"
    assert flow["context"]["unique_id"] == RADIO_UNIQUE_ID
    assert flow["context"]["discovery_key"] == DiscoveryKey(
        domain=DOMAIN, key=("bluetooth", RADIO["address"]), version=1
    )


async def test_a_power_station_gets_a_discovered_card(
    hass: HomeAssistant, bluetooth_discovery: Discovery
) -> None:
    """An EcoFlow device, matched on all three of its manifest's signals."""
    await _advertised(hass, POWER_STATION)

    (flow,) = bluetooth_discovery.flows()
    assert flow["context"]["unique_id"] == (
        f"bluetooth:{POWER_STATION['address'].lower()}"
    )
    assert flow["context"]["title_placeholders"] == {
        "device": "EcoFlow device",
        "name": "EcoFlow BLE",
    }


@pytest.mark.parametrize(
    ("domain", "look_alike"),
    [
        (domain, fixture)
        for domain in ("ef_ble", "meshtastic")
        for fixture in fixtures(domain, "look_alikes", "bluetooth")
    ],
    ids=lambda value: value["about"] if isinstance(value, dict) else value,
)
async def test_a_look_alike_gets_no_card(
    hass: HomeAssistant,
    bluetooth_discovery: Discovery,
    domain: str,
    look_alike: dict[str, Any],
) -> None:
    """Home Assistant's own matcher turns it away, before Spook hears of it."""
    _ = domain
    await _advertised(hass, look_alike)

    assert bluetooth_discovery.flows() == []


THERMOSTAT = fixtures("daikin_madoka", "matches", "bluetooth")[0]


@pytest.mark.parametrize(
    ("domain", "look_alike"),
    [
        (domain, fixture)
        for domain in ("chihiros", "daikin_madoka", "enocean_ble", "festool_connected")
        for fixture in fixtures(domain, "look_alikes", "bluetooth")[:2]
    ],
    ids=lambda value: value["about"] if isinstance(value, dict) else value,
)
async def test_a_look_alike_a_check_turns_away_gets_no_card(
    hass: HomeAssistant,
    bluetooth_discovery: Discovery,
    domain: str,
    look_alike: dict[str, Any],
) -> None:
    """Home Assistant's matcher lets it through, Spook's checks do not."""
    _ = domain
    await _advertised(hass, look_alike)

    assert bluetooth_discovery.flows() == []


async def test_a_device_that_passes_the_checks_gets_a_card(
    hass: HomeAssistant, bluetooth_discovery: Discovery
) -> None:
    """The checks turn away the look-alike, not the device."""
    await _advertised(hass, THERMOSTAT)

    (flow,) = bluetooth_discovery.flows()
    assert flow["context"]["unique_id"] == (
        f"bluetooth:{THERMOSTAT['address'].lower()}"
    )


async def test_the_hand_off_gets_an_advertisement_that_passed(
    hass: HomeAssistant, bluetooth_discovery: Discovery
) -> None:
    """A weak one after the card is not what the integration gets: it would abort on it."""
    await _advertised(hass, THERMOSTAT)
    # With something else that changed too: Home Assistant's Bluetooth does
    # not call back for a change of signal alone.
    await _advertised(
        hass,
        {
            **THERMOSTAT,
            "rssi": -95,
            "service_data": {"0000fe2c-0000-1000-8000-00805f9b34fb": "01"},
        },
    )

    (device,) = hass.data[DATA_DISCOVERY].present.values()
    assert device.service_info.rssi == THERMOSTAT["rssi"]
    assert len(bluetooth_discovery.flows()) == 1


async def test_a_device_that_keeps_advertising_gets_one_card(
    hass: HomeAssistant,
    bluetooth_discovery: Discovery,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Advertisements come many times a second. One card, one decision."""
    found: list[str] = []
    discovery = hass.data[DATA_DISCOVERY]
    original = discovery._async_found  # noqa: SLF001  pylint: disable=protected-access

    def _counting(device: Any) -> None:
        found.append(device.unique_id)
        original(device)

    monkeypatch.setattr(discovery, "_async_found", _counting)

    for rssi_step in range(5):
        changed = {**RADIO, "service_uuids": [*RADIO["service_uuids"]]}
        if rssi_step % 2:
            changed["service_data"] = {"0000fe2c-0000-1000-8000-00805f9b34fb": "01"}
        await _advertised(hass, changed)

    assert found == [RADIO_UNIQUE_ID]
    assert len(bluetooth_discovery.flows()) == 1


async def test_the_latest_advertisement_is_kept_for_the_hand_off(
    hass: HomeAssistant, bluetooth_discovery: Discovery
) -> None:
    """One card, but the integration gets what the device said last."""
    await _advertised(hass, RADIO)
    await _advertised(
        hass, {**RADIO, "service_data": {"0000fe2c-0000-1000-8000-00805f9b34fb": "01"}}
    )

    (device,) = hass.data[DATA_DISCOVERY].present.values()
    assert device.service_info.service_data == {
        "0000fe2c-0000-1000-8000-00805f9b34fb": b"\x01"
    }
    assert len(bluetooth_discovery.flows()) == 1


async def test_spook_never_asks_for_an_active_scan(
    hass: HomeAssistant,
    enable_bluetooth: None,
    discovery: Discovery,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Every callback is passive: Spook hears what Home Assistant hears anyway."""
    _ = enable_bluetooth
    modes: list[bluetooth.BluetoothScanningMode] = []
    register = bluetooth.async_register_callback

    def _spy(*args: Any, **kwargs: Any) -> Callable[[], None]:
        modes.append(args[3])
        return register(*args, **kwargs)

    monkeypatch.setattr(bluetooth_listener.bluetooth, "async_register_callback", _spy)
    await discovery.switch(enabled=False)
    await discovery.switch(enabled=True)

    catalog = hass.data[DATA_DISCOVERY].catalog
    assert len(modes) == sum(len(entry.bluetooth) for entry in catalog.values())
    assert set(modes) == {bluetooth.BluetoothScanningMode.PASSIVE}


async def test_what_bluetooth_heard_before_is_found_too(
    hass: HomeAssistant, enable_bluetooth: None, discovery: Discovery
) -> None:
    """A device heard while discovery was off gets its card once it is on."""
    _ = enable_bluetooth
    await discovery.switch(enabled=False)
    _advertise(hass, RADIO)

    await discovery.switch(enabled=True)
    await hass.async_block_till_done(wait_background_tasks=True)

    assert [flow["context"]["unique_id"] for flow in discovery.flows()] == [
        RADIO_UNIQUE_ID
    ]


async def test_a_device_that_goes_away_loses_its_card(
    hass: HomeAssistant, bluetooth_discovery: Discovery
) -> None:
    """Out of range, off the page. Back in range, back on it."""
    start = time.monotonic()
    await _advertised(hass, RADIO, when=start)
    assert len(bluetooth_discovery.flows()) == 1

    await _time_passes(hass, start)

    assert bluetooth_discovery.flows() == []

    await _advertised(hass, RADIO)

    assert len(bluetooth_discovery.flows()) == 1


async def test_a_device_with_a_new_address_keeps_one_card(
    hass: HomeAssistant, bluetooth_discovery: Discovery
) -> None:
    """A random address changes now and then: the old card goes with the old one.

    Two cards while both addresses are heard: nothing in the advertisement
    says they are the same radio. Home Assistant's own discovery does the
    same.
    """
    start = time.monotonic()
    await _advertised(hass, RADIO, when=start)

    new_address = "7A:11:22:33:44:55"
    await _advertised(hass, RADIO, address=new_address, when=start)
    assert {flow["context"]["unique_id"] for flow in bluetooth_discovery.flows()} == {
        RADIO_UNIQUE_ID,
        f"bluetooth:{new_address.lower()}",
    }

    # An adapter still hears the new address, the old one went quiet.
    adapter = _HearingScanner("spook-test", "spook-test", connectable=True)
    adapter.heard = {new_address}
    unregister = bluetooth.async_register_scanner(hass, adapter)
    await _time_passes(hass, start)
    unregister()

    assert [flow["context"]["unique_id"] for flow in bluetooth_discovery.flows()] == [
        f"bluetooth:{new_address.lower()}"
    ]


async def test_a_passive_adapter_keeps_the_card_of_a_passive_device(
    hass: HomeAssistant, bluetooth_discovery: Discovery
) -> None:
    """A rule that takes advertisements of any kind: any adapter keeps the card.

    Heard first by an adapter that can connect, then only by a proxy that
    cannot. The rule never asked for a connection, so the device is still
    there. Once nothing hears it, the card goes.
    """
    start = time.monotonic()
    await _advertised(hass, SWITCH, when=start)
    assert len(bluetooth_discovery.flows()) == 1

    proxy = _HearingScanner("spook-proxy", "spook-proxy", connectable=False)
    proxy.heard = {SWITCH["address"]}
    unregister = bluetooth.async_register_scanner(hass, proxy)
    await _time_passes(hass, start)
    unregister()

    assert len(bluetooth_discovery.flows()) == 1

    await _time_passes(hass, start)

    assert bluetooth_discovery.flows() == []


async def test_a_passive_adapter_does_not_keep_the_card_of_a_connectable_device(
    hass: HomeAssistant, bluetooth_discovery: Discovery
) -> None:
    """A rule that asks for a connection: only an adapter that can connect counts.

    A proxy that cannot connect still hears the radio, but the integration
    could not reach it through that proxy.
    """
    start = time.monotonic()
    await _advertised(hass, RADIO, when=start)
    assert len(bluetooth_discovery.flows()) == 1

    proxy = _HearingScanner("spook-proxy", "spook-proxy", connectable=False)
    proxy.heard = {RADIO["address"]}
    unregister = bluetooth.async_register_scanner(hass, proxy)
    await _time_passes(hass, start)
    unregister()

    assert bluetooth_discovery.flows() == []


async def test_switching_off_stops_listening(
    hass: HomeAssistant, bluetooth_discovery: Discovery
) -> None:
    """Off is off, for Bluetooth too."""
    await _advertised(hass, RADIO)
    await bluetooth_discovery.switch(enabled=False)

    assert bluetooth_discovery.flows() == []

    await _advertised(hass, POWER_STATION)

    assert bluetooth_discovery.flows() == []


async def test_ignoring_sticks_and_taking_it_back_shows_the_card_again(
    hass: HomeAssistant, bluetooth_discovery: Discovery
) -> None:
    """Ignore and un-ignore work through Spook's own discovery key."""
    await _advertised(hass, RADIO)
    (flow,) = bluetooth_discovery.flows()

    await hass.config_entries.flow.async_init(
        DOMAIN,
        context={
            "source": SOURCE_IGNORE,
            "discovery_key": flow["context"]["discovery_key"],
        },
        data={"unique_id": RADIO_UNIQUE_ID, "title": "Meshtastic radio"},
    )
    await hass.async_block_till_done()
    (ignored,) = hass.config_entries.async_entries(DOMAIN, include_ignore=True)[1:]

    await _advertised(hass, RADIO)
    assert bluetooth_discovery.flows() == []

    await hass.config_entries.async_remove(ignored.entry_id)
    await hass.async_block_till_done(wait_background_tasks=True)

    assert [flow["context"]["unique_id"] for flow in bluetooth_discovery.flows()] == [
        RADIO_UNIQUE_ID
    ]


async def test_install_and_hand_off(
    hass: HomeAssistant,
    bluetooth_discovery: Discovery,
    meshtastic_repository: Repository,
    drop_integration: Callable[[], None],
) -> None:
    """The integration's own flow gets the advertisement, as Bluetooth would hand it."""
    fake_install(meshtastic_repository, drop_integration)
    await _advertised(hass, RADIO)
    (flow,) = bluetooth_discovery.flows()
    await hass.config_entries.flow.async_configure(flow["flow_id"])

    result = await hass.config_entries.flow.async_configure(flow["flow_id"], {})
    if result["type"] is FlowResultType.SHOW_PROGRESS:
        await hass.async_block_till_done()
        result = await hass.config_entries.flow.async_configure(flow["flow_id"])

    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "handed_off"
    flow_type, next_flow_id = result["next_flow"]
    assert flow_type is FlowType.CONFIG_FLOW

    handed_to = hass.config_entries.flow.async_get(next_flow_id)
    assert handed_to["handler"] == "meshtastic"
    assert handed_to["step_id"] == "discovery_bluetooth_confirm"
    assert handed_to["context"]["source"] == SOURCE_BLUETOOTH
    assert handed_to["context"]["unique_id"] == RADIO["address"]
    assert handed_to["context"]["discovery_key"] == DiscoveryKey(
        domain="bluetooth", key=RADIO["address"], version=1
    )


async def test_without_bluetooth_discovery_stays_quiet_about_it(
    hass: HomeAssistant,
    discovery: Discovery,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """No Bluetooth in this home: zeroconf alone, and not a word in the log."""
    with caplog.at_level(logging.WARNING):
        await discovery.switch(enabled=False)
        await discovery.switch(enabled=True)

    assert "bluetooth" not in hass.config.components
    assert hass.data[DATA_DISCOVERY].enabled
    assert discovery.listener.listening
    assert not caplog.records


async def test_bluetooth_that_fails_to_start_leaves_zeroconf_on(
    hass: HomeAssistant,
    enable_bluetooth: None,
    discovery: Discovery,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """A broken Bluetooth is worth a word in the log, never the end of zeroconf."""
    _ = enable_bluetooth

    def _broken(*_args: Any, **_kwargs: Any) -> Callable[[], None]:
        msg = "Bluetooth moved"
        raise RuntimeError(msg)

    monkeypatch.setattr(
        bluetooth_listener.bluetooth, "async_register_callback", _broken
    )
    await discovery.switch(enabled=False)
    await discovery.switch(enabled=True)

    assert "could not start listening to Bluetooth" in caplog.text
    assert hass.data[DATA_DISCOVERY].enabled
    assert discovery.listener.listening


async def test_a_hand_off_that_ends_without_an_answer_brings_the_card_back(
    hass: HomeAssistant,
    bluetooth_discovery: Discovery,
    meshtastic_repository: Repository,
    drop_integration: Callable[[], None],
) -> None:
    """The integration's own flow closed without an answer: the card comes back."""
    fake_install(meshtastic_repository, drop_integration)
    await _advertised(hass, RADIO)
    (flow,) = bluetooth_discovery.flows()
    await hass.config_entries.flow.async_configure(flow["flow_id"])
    result = await hass.config_entries.flow.async_configure(flow["flow_id"], {})
    if result["type"] is FlowResultType.SHOW_PROGRESS:
        await hass.async_block_till_done()
        result = await hass.config_entries.flow.async_configure(flow["flow_id"])
    _flow_type, next_flow_id = result["next_flow"]

    # Still open: advertisements only keep what it said last.
    await _advertised(hass, RADIO)
    assert bluetooth_discovery.flows() == []

    hass.config_entries.flow.async_abort(next_flow_id)
    await hass.async_block_till_done(wait_background_tasks=True)

    # Not at once: whatever closed the flow gets to land first.
    assert bluetooth_discovery.flows() == []

    async_fire_time_changed(
        hass, dt_util.utcnow() + timedelta(seconds=HANDOFF_SETTLE_SECONDS + 1)
    )
    await hass.async_block_till_done(wait_background_tasks=True)

    assert [flow["context"]["unique_id"] for flow in bluetooth_discovery.flows()] == [
        RADIO_UNIQUE_ID
    ]


async def test_taking_ignore_back_looks_at_the_connectable_advertisement(
    hass: HomeAssistant,
    bluetooth_discovery: Discovery,
    register_non_connectable_scanner: None,
) -> None:
    """Heard by a proxy that cannot connect as well: the rule asks for the other kind."""
    _ = register_non_connectable_scanner
    start = time.monotonic()
    await _advertised(hass, RADIO, when=start)
    (flow,) = bluetooth_discovery.flows()

    # The newest advertisement comes from the proxy that cannot connect.
    inject_advertisement_with_time_and_source_connectable(
        hass,
        generate_ble_device(RADIO["address"], RADIO["name"]),
        bluetooth_advertisement(RADIO),
        start + 1,
        NON_CONNECTABLE_REMOTE_SOURCE_ADDRESS,
        connectable=False,
    )
    await hass.async_block_till_done(wait_background_tasks=True)

    await hass.config_entries.flow.async_init(
        DOMAIN,
        context={
            "source": SOURCE_IGNORE,
            "discovery_key": flow["context"]["discovery_key"],
        },
        data={"unique_id": RADIO_UNIQUE_ID, "title": "Meshtastic radio"},
    )
    await hass.async_block_till_done()
    (ignored,) = hass.config_entries.async_entries(DOMAIN, include_ignore=True)[1:]
    await hass.config_entries.async_remove(ignored.entry_id)
    await hass.async_block_till_done(wait_background_tasks=True)

    assert len(bluetooth_discovery.flows()) == 1

    # Followed again: once it goes quiet, the card goes too.
    await _time_passes(hass, start + 1)

    assert bluetooth_discovery.flows() == []


async def test_bluetooth_that_fails_halfway_leaves_no_card_behind(
    hass: HomeAssistant,
    enable_bluetooth: None,
    discovery: Discovery,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A callback that registered already reported a device: it goes with the rest."""
    _ = enable_bluetooth
    await discovery.switch(enabled=False)
    _advertise(hass, POWER_STATION)

    register = bluetooth.async_register_callback
    calls: list[None] = []

    def _fails_last(*args: Any, **kwargs: Any) -> Callable[[], None]:
        calls.append(None)
        if len(calls) == BLUETOOTH_RULES:
            msg = "Bluetooth moved"
            raise RuntimeError(msg)
        return register(*args, **kwargs)

    monkeypatch.setattr(
        bluetooth_listener.bluetooth, "async_register_callback", _fails_last
    )
    await discovery.switch(enabled=True)
    await hass.async_block_till_done(wait_background_tasks=True)

    assert discovery.listener.listening
    assert discovery.flows() == []


async def test_taking_ignore_back_keeps_following_the_device(
    hass: HomeAssistant, bluetooth_discovery: Discovery
) -> None:
    """Its latest advertisement no longer matches: the card still goes when it does."""
    start = time.monotonic()
    await _advertised(hass, RADIO, when=start)
    (flow,) = bluetooth_discovery.flows()

    await hass.config_entries.flow.async_init(
        DOMAIN,
        context={
            "source": SOURCE_IGNORE,
            "discovery_key": flow["context"]["discovery_key"],
        },
        data={"unique_id": RADIO_UNIQUE_ID, "title": "Meshtastic radio"},
    )
    await hass.async_block_till_done()
    (ignored,) = hass.config_entries.async_entries(DOMAIN, include_ignore=True)[1:]

    # Meanwhile, only its Battery Service.
    await _advertised(
        hass,
        {**RADIO, "service_uuids": ["0000180f-0000-1000-8000-00805f9b34fb"]},
        when=start,
    )
    await hass.config_entries.async_remove(ignored.entry_id)
    await hass.async_block_till_done(wait_background_tasks=True)
    assert len(bluetooth_discovery.flows()) == 1

    await _time_passes(hass, start)

    assert bluetooth_discovery.flows() == []


async def _set_up_bluetooth(hass: HomeAssistant) -> MockConfigEntry:
    """Set up Home Assistant's Bluetooth now, the way an added adapter does.

    The discovery fixture skips dependencies, so Bluetooth's own comes first.
    """
    assert await async_setup_component(hass, "usb", {})
    entry = MockConfigEntry(domain="bluetooth", unique_id="00:00:00:00:00:01")
    entry.add_to_hass(hass)
    await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done(wait_background_tasks=True)
    return entry


async def test_bluetooth_set_up_after_discovery_started(
    hass: HomeAssistant,
    discovery: Discovery,
    mock_bleak_scanner_start: Any,
) -> None:
    """No Bluetooth as discovery started: listened to once Home Assistant has it."""
    _ = mock_bleak_scanner_start
    assert "bluetooth" not in hass.config.components

    entry = await _set_up_bluetooth(hass)
    await _advertised(hass, RADIO)

    assert [flow["context"]["unique_id"] for flow in discovery.flows()] == [
        RADIO_UNIQUE_ID
    ]

    await hass.config_entries.async_unload(entry.entry_id)
    await hass.async_block_till_done()


async def test_bluetooth_set_up_after_switching_off_is_left_alone(
    hass: HomeAssistant,
    discovery: Discovery,
    mock_bleak_scanner_start: Any,
) -> None:
    """Switched off before Bluetooth came: off stays off."""
    _ = mock_bleak_scanner_start
    await discovery.switch(enabled=False)

    entry = await _set_up_bluetooth(hass)
    await _advertised(hass, RADIO)

    assert discovery.flows() == []
    assert hass.data[DATA_DISCOVERY]._bluetooth is None  # noqa: SLF001  pylint: disable=protected-access

    # On again, with Bluetooth there: listening straight away.
    await discovery.switch(enabled=True)
    await hass.async_block_till_done(wait_background_tasks=True)

    assert [flow["context"]["unique_id"] for flow in discovery.flows()] == [
        RADIO_UNIQUE_ID
    ]

    await hass.config_entries.async_unload(entry.entry_id)
    await hass.async_block_till_done()
