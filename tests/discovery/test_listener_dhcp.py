"""Tests for discovery's DHCP listener, against Home Assistant's own DHCP discovery.

The requests go in where a packet off the network goes in, so the internals
Spook leans on are pinned by these tests: when Home Assistant moves them, a
test here fails before a user notices.
"""

# pylint: disable=redefined-outer-name
from __future__ import annotations

from dataclasses import fields, replace
import logging
from typing import TYPE_CHECKING

import aiodhcpwatcher
import pytest
from pytest_homeassistant.common import async_fire_time_changed

from homeassistant.components import dhcp
from homeassistant.components.dhcp import helpers as dhcp_helpers
from homeassistant.components.dhcp.models import DATA_DHCP
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util

from custom_components.spook.discovery.entries import CatalogEntry, DhcpRule
from custom_components.spook.discovery.listeners.dhcp import (
    SNAPSHOT_INTERVAL,
    DhcpListener,
    running_matchers,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.service_info.dhcp import DhcpServiceInfo

# A made-up plug, on a locally administered block no maker owns. The one
# with a name only takes plugs that call themselves one.
PLUG = CatalogEntry(
    domain="ghost_plug",
    repository="spook/ghost-plug",
    name="Ghost Plug",
    device="Ghost plug",
    zeroconf=(),
    dhcp=(DhcpRule(macaddress="02DEAD*", hostname=None),),
)
NAMED_PLUG = CatalogEntry(
    domain="ghost_plug",
    repository="spook/ghost-plug",
    name="Ghost Plug",
    device="Ghost plug",
    zeroconf=(),
    dhcp=(DhcpRule(macaddress="02DEAD*", hostname="ghost-*"),),
)
PLUG_MAC = "02:de:ad:be:ef:01"


def _no_goodbye(macaddress: str, domain: str) -> None:
    """Fail a test that does not expect a device to stop matching."""
    pytest.fail(f"{macaddress} is not expected to be gone for {domain}")


class _Found(list[tuple[str, str, str, str]]):
    """What the listener reported: domain, MAC address, address, host name."""

    def __call__(self, entry: CatalogEntry, info: DhcpServiceInfo) -> None:
        """Note a report."""
        self.append((entry.domain, info.macaddress, info.ip, info.hostname))


@pytest.fixture
async def watcher(hass: HomeAssistant) -> dhcp.DHCPWatcher:
    """Return Home Assistant's DHCP discovery, with the watcher that reads packets.

    Not started: the test hands it the packets the network would.
    """
    assert await async_setup_component(hass, "dhcp", {})
    return dhcp.DHCPWatcher(hass, hass.data[DATA_DHCP])


def _packet(
    watcher: dhcp.DHCPWatcher,
    ip_address: str = "192.168.1.20",
    hostname: str = "Ghost-Plug",
    mac_address: str = PLUG_MAC,
) -> None:
    """Hand Home Assistant's DHCP discovery a request, as one off the network."""
    # pylint: disable-next=protected-access
    watcher._async_process_dhcp_request(  # noqa: SLF001
        aiodhcpwatcher.DHCPRequest(
            ip_address=ip_address, hostname=hostname, mac_address=mac_address
        )
    )


def test_the_internals_spook_leans_on_are_there() -> None:
    """The callback and the matcher table discovery reads, as Spook knows them.

    Both are marked internal by Home Assistant. When this fails, Spook still
    works on the public list and the loader's matchers, only slower.
    """
    assert callable(dhcp_helpers.async_register_dhcp_callback_internal)
    assert callable(dhcp.async_discovered_service_info)
    assert {"callbacks", "address_data", "integration_matchers"} <= {
        field.name for field in fields(dhcp.DHCPData)
    }
    assert {"registered_devices_domains", "no_oui_matchers", "oui_matchers"} <= {
        field.name for field in fields(dhcp.DhcpMatchers)
    }


async def test_a_request_is_heard_as_it_comes(
    hass: HomeAssistant, watcher: dhcp.DHCPWatcher
) -> None:
    """Through the callback, at once, with what Home Assistant made of it."""
    found = _Found()
    listener = DhcpListener(hass, [PLUG], found, _no_goodbye)
    await listener.async_start()

    _packet(watcher)
    _packet(watcher, mac_address="02:de:ae:be:ef:01")

    assert found == [("ghost_plug", "02deadbeef01", "192.168.1.20", "ghost-plug")]

    await listener.async_stop()
    assert not hass.data[DATA_DHCP].callbacks


async def test_what_dhcp_saw_before_is_heard_at_the_start(
    hass: HomeAssistant, watcher: dhcp.DHCPWatcher
) -> None:
    """A plug that asked before Spook listened is not missed."""
    _packet(watcher)
    found = _Found()
    listener = DhcpListener(hass, [PLUG], found, _no_goodbye)

    await listener.async_start()

    assert found == [("ghost_plug", "02deadbeef01", "192.168.1.20", "ghost-plug")]
    await listener.async_stop()


async def test_a_device_is_reported_again_only_with_news(
    hass: HomeAssistant, watcher: dhcp.DHCPWatcher
) -> None:
    """The same request once, a new address again. The timer adds nothing new."""
    found = _Found()
    listener = DhcpListener(hass, [PLUG], found, _no_goodbye)
    await listener.async_start()

    _packet(watcher)
    _packet(watcher, hostname="Ghost-Plug", ip_address="192.168.1.20")
    async_fire_time_changed(hass, dt_util.utcnow() + SNAPSHOT_INTERVAL)
    await hass.async_block_till_done()
    _packet(watcher, ip_address="192.168.1.21")

    assert [address for _, _, address, _ in found] == [
        "192.168.1.20",
        "192.168.1.21",
    ]
    await listener.async_stop()


async def test_without_the_callback_the_timer_hears_it(
    hass: HomeAssistant,
    watcher: dhcp.DHCPWatcher,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Home Assistant moved its callback: slower, never broken."""
    monkeypatch.delattr(dhcp_helpers, "async_register_dhcp_callback_internal")
    found = _Found()
    listener = DhcpListener(hass, [PLUG], found, _no_goodbye)
    await listener.async_start()

    _packet(watcher)
    assert not found

    async_fire_time_changed(hass, dt_util.utcnow() + SNAPSHOT_INTERVAL)
    await hass.async_block_till_done()

    assert found == [("ghost_plug", "02deadbeef01", "192.168.1.20", "ghost-plug")]
    await listener.async_stop()


async def test_trouble_in_spook_never_reaches_home_assistant_discovery(
    hass: HomeAssistant,
    watcher: dhcp.DHCPWatcher,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Home Assistant calls the callback before it puts up its own cards."""

    def _broken(_entry: CatalogEntry, _info: DhcpServiceInfo) -> None:
        msg = "Spook tripped"
        raise RuntimeError(msg)

    listener = DhcpListener(hass, [PLUG], _broken, _no_goodbye)
    await listener.async_start()

    with caplog.at_level(logging.ERROR):
        _packet(watcher)

    assert "could not handle what DHCP discovery heard" in caplog.text
    assert "02deadbeef01" in hass.data[DATA_DHCP].address_data
    await listener.async_stop()


async def test_the_timer_hears_what_spook_tripped_over(
    hass: HomeAssistant, watcher: dhcp.DHCPWatcher
) -> None:
    """A request that did not get through is news again for the timer."""
    found = _Found()
    tripped: list[str] = []

    def _found_once_tripped(entry: CatalogEntry, info: DhcpServiceInfo) -> None:
        if not tripped:
            tripped.append(info.macaddress)
            msg = "Spook tripped"
            raise RuntimeError(msg)
        found(entry, info)

    listener = DhcpListener(hass, [PLUG], _found_once_tripped, _no_goodbye)
    await listener.async_start()
    _packet(watcher)
    assert not found

    async_fire_time_changed(hass, dt_util.utcnow() + SNAPSHOT_INTERVAL)
    await hass.async_block_till_done()

    assert found == [("ghost_plug", "02deadbeef01", "192.168.1.20", "ghost-plug")]
    await listener.async_stop()


async def test_a_device_that_no_longer_matches_is_gone(
    hass: HomeAssistant, watcher: dhcp.DHCPWatcher
) -> None:
    """Asking again under a name no rule takes is the closest DHCP has to goodbye."""
    found = _Found()
    gone: list[tuple[str, str]] = []
    listener = DhcpListener(
        hass, [NAMED_PLUG], found, lambda *goodbye: gone.append(goodbye)
    )
    await listener.async_start()

    _packet(watcher)
    _packet(watcher, hostname="Printer", ip_address="192.168.1.21")
    _packet(watcher, hostname="Printer", ip_address="192.168.1.22")

    assert len(found) == 1
    assert gone == [("02deadbeef01", "ghost_plug")]

    _packet(watcher, ip_address="192.168.1.23")
    assert [address for _, _, address, _ in found] == [
        "192.168.1.20",
        "192.168.1.23",
    ]
    await listener.async_stop()


async def test_a_device_moving_to_another_entry_is_gone_for_the_first(
    hass: HomeAssistant, watcher: dhcp.DHCPWatcher
) -> None:
    """Two entries on one block, told apart by name: a new name moves the device."""
    socket = replace(
        NAMED_PLUG,
        domain="ghost_socket",
        dhcp=(DhcpRule(macaddress="02DEAD*", hostname="socket-*"),),
    )
    found = _Found()
    gone: list[tuple[str, str]] = []
    listener = DhcpListener(
        hass, [NAMED_PLUG, socket], found, lambda *goodbye: gone.append(goodbye)
    )
    await listener.async_start()

    _packet(watcher)
    _packet(watcher, hostname="Socket-1")

    assert [domain for domain, _, _, _ in found] == ["ghost_plug", "ghost_socket"]
    assert gone == [("02deadbeef01", "ghost_plug")]
    await listener.async_stop()


async def test_looking_again_finds_a_new_name_the_callback_missed(
    hass: HomeAssistant, watcher: dhcp.DHCPWatcher
) -> None:
    """Taken back from Ignore, a device renamed meanwhile is gone for its old entry."""
    gone: list[tuple[str, str]] = []
    listener = DhcpListener(
        hass, [NAMED_PLUG], _Found(), lambda *goodbye: gone.append(goodbye)
    )
    await listener.async_start()
    _packet(watcher)

    # What DHCP discovery knows now, without the callback having said so.
    hass.data[DATA_DHCP].address_data["02deadbeef01"] = {
        "ip": "192.168.1.21",
        "hostname": "Printer",
    }
    listener.async_look_again("02deadbeef01")

    assert gone == [("02deadbeef01", "ghost_plug")]
    await listener.async_stop()


async def test_data_of_another_shape_is_skipped(
    hass: HomeAssistant, watcher: dhcp.DHCPWatcher
) -> None:
    """What the callback hands over changed: skipped, the timer reads the list."""
    _ = watcher
    found = _Found()
    listener = DhcpListener(hass, [PLUG], found, _no_goodbye)
    await listener.async_start()
    (callback,) = hass.data[DATA_DHCP].callbacks

    callback({"02deadbeef01": {"address": "192.168.1.20"}})

    assert not found
    await listener.async_stop()


async def test_looking_again_reports_a_device_once_more(
    hass: HomeAssistant, watcher: dhcp.DHCPWatcher
) -> None:
    """Once ignoring it is taken back, the device is news again."""
    found = _Found()
    listener = DhcpListener(hass, [PLUG], found, _no_goodbye)
    await listener.async_start()
    _packet(watcher)

    listener.async_look_again("02deadbeef01")
    listener.async_look_again("02deadbeef02")

    assert [macaddress for _, macaddress, _, _ in found] == [
        "02deadbeef01",
        "02deadbeef01",
    ]
    await listener.async_stop()


async def test_without_dhcp_rules_it_touches_nothing(
    hass: HomeAssistant, watcher: dhcp.DHCPWatcher
) -> None:
    """A catalog without DHCP rules leaves Home Assistant's DHCP discovery alone."""
    _ = watcher
    listener = DhcpListener(
        hass, [CatalogEntry("vaca", "a/b", "Vaca", "Vaca", ())], _Found(), _no_goodbye
    )

    await listener.async_start()

    assert not hass.data[DATA_DHCP].callbacks
    await listener.async_stop()


async def test_without_dhcp_discovery_it_waits_quietly(hass: HomeAssistant) -> None:
    """Home Assistant without DHCP discovery: nothing to listen to, no error."""
    found = _Found()
    listener = DhcpListener(hass, [PLUG], found, _no_goodbye)

    await listener.async_start()
    async_fire_time_changed(hass, dt_util.utcnow() + SNAPSHOT_INTERVAL)
    await hass.async_block_till_done()
    listener.async_look_again("02deadbeef01")

    assert not found
    await listener.async_stop()


async def test_dhcp_discovery_set_up_later_is_listened_to(
    hass: HomeAssistant,
) -> None:
    """Set up after the listener started: heard from then on, the requests before too."""
    found = _Found()
    listener = DhcpListener(hass, [PLUG], found, _no_goodbye)
    await listener.async_start()

    assert await async_setup_component(hass, "dhcp", {})
    watcher = dhcp.DHCPWatcher(hass, hass.data[DATA_DHCP])
    _packet(watcher)

    assert found == [("ghost_plug", "02deadbeef01", "192.168.1.20", "ghost-plug")]

    await listener.async_stop()
    assert not hass.data[DATA_DHCP].callbacks


async def test_stopped_before_dhcp_discovery_is_set_up_it_stays_off(
    hass: HomeAssistant,
) -> None:
    """Switched off while waiting: DHCP discovery set up later is left alone."""
    listener = DhcpListener(hass, [PLUG], _Found(), _no_goodbye)
    await listener.async_start()
    await listener.async_stop()

    assert await async_setup_component(hass, "dhcp", {})

    assert not hass.data[DATA_DHCP].callbacks


async def test_the_running_matchers_as_dhcp_discovery_indexed_them(
    hass: HomeAssistant,
) -> None:
    """Read back from the index Home Assistant's DHCP discovery started with."""
    assert running_matchers(hass) is None

    hass.data[DATA_DHCP] = dhcp.DHCPData(
        integration_matchers=dhcp.async_index_integration_matchers(
            [
                {"domain": "plug", "macaddress": "02DEAD*"},
                {"domain": "printer", "hostname": "printer*"},
                {"domain": "router", "registered_devices": True},
            ]
        )
    )

    assert running_matchers(hass) == [
        {"domain": "plug", "macaddress": "02DEAD*"},
        {"domain": "printer", "hostname": "printer*"},
        {"domain": "router", "registered_devices": True},
    ]
