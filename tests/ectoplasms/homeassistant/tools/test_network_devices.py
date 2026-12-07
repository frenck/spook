"""Tests for the spook__network_devices tool.

The three sources stand in the way Home Assistant keeps them: DHCP's list
behind its public helper, an SSDP scanner with its devices and the
descriptions it fetched, and a real Zeroconf cache with real records. Only
the network is missing, and the tool never asks it anything.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import socket
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from pytest_homeassistant.common import MockConfigEntry
from zeroconf import DNSAddress, DNSCache, DNSPointer, DNSService, DNSText

from homeassistant.components.diagnostics import REDACTED
from homeassistant.components.zeroconf.const import DATA_DISCOVERY, DATA_INSTANCE
from homeassistant.config_entries import SOURCE_IGNORE, DiscoveryKey
from homeassistant.helpers import area_registry as ar, device_registry as dr
from homeassistant.helpers.service_info.dhcp import DhcpServiceInfo

import pytest

if TYPE_CHECKING:
    from collections.abc import Iterator

    from pytest_homeassistant.common import MockUser

    from homeassistant.auth.models import User
    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.homeassistant.tools.conftest import CallTool

_NAME = "spook__network_devices"

_PRINTER_MAC = "aa:bb:cc:00:00:37"
_LAMP_MAC = "aa:bb:cc:00:00:05"
_PLUG_MAC = "aa:bb:cc:00:00:50"

_IPP = "_ipp._tcp.local."
_ESPHOME = "_esphomelib._tcp.local."
_TTL = 4500

_IPP_PORT = 631

# A secret a device should never have put in its TXT record, but did.
_TOKEN = "hunter22"  # noqa: S105


def _zeroconf_cache() -> DNSCache:
    """Return a Zeroconf cache with a printer and a plug in it, both resolved.

    The printer has an IPv4 address that DHCP knows. The plug only an IPv6
    one, and tells its MAC address in its TXT record instead.
    """
    printer = f"Office printer.{_IPP}"
    plug = f"plug.{_ESPHOME}"
    cache = DNSCache()
    cache.async_add_records(
        [
            DNSPointer(_IPP, 12, 1, _TTL, printer),
            DNSService(printer, 33, 1, _TTL, 0, 0, 631, "printer.local."),
            DNSText(
                printer, 16, 1, _TTL, b"\x0bty=LaserJet\x0etoken=" + _TOKEN.encode()
            ),
            DNSAddress("printer.local.", 1, 1, _TTL, socket.inet_aton("192.168.1.37")),
            DNSPointer(_ESPHOME, 12, 1, _TTL, plug),
            DNSService(plug, 33, 1, _TTL, 0, 0, 6053, "plug.local."),
            DNSText(plug, 16, 1, _TTL, b"\x10mac=aabbcc000050"),
            DNSAddress(
                "plug.local.",
                28,
                1,
                _TTL,
                socket.inet_pton(socket.AF_INET6, "fd00::50"),
            ),
            # Announced, never resolved: no service record, no address.
            DNSPointer(_IPP, 12, 1, _TTL, f"Basement printer.{_IPP}"),
        ]
    )
    return cache


# pylint: disable-next=too-few-public-methods
class _Descriptions:
    """The SSDP scanner's cache of UPnP descriptions, as fetched before."""

    def __init__(self, descriptions: dict[str, dict[str, str]]) -> None:
        """Keep the descriptions by location."""
        self._descriptions = descriptions

    def peek_description_dict(self, location: str | None) -> tuple[bool, Any]:
        """Return a description only when it was fetched already."""
        if location in self._descriptions:
            return True, self._descriptions[location]
        return False, None


def _ssdp_scanner() -> SimpleNamespace:
    """Return an SSDP scanner that heard a TV, and a speaker it has no description of."""
    tv_location = "http://192.168.1.20:8080/description.xml"
    devices = {
        "uuid:tv": SimpleNamespace(
            udn="uuid:tv",
            location=tv_location,
            all_combined_headers={"urn:dial-multiscreen-org:service:dial:1": {}},
        ),
        "uuid:speaker": SimpleNamespace(
            udn="uuid:speaker",
            location="http://192.168.1.60:1400/xml/device_description.xml",
            all_combined_headers={"upnp:rootdevice": {}},
        ),
    }
    descriptions = _Descriptions(
        {
            tv_location: {
                "friendlyName": "Living room TV",
                "manufacturer": "Samsung",
                "modelName": "QE55",
                "UDN": "uuid:tv",
            }
        }
    )
    return SimpleNamespace(
        _device_tracker=SimpleNamespace(devices=devices),
        _description_cache=descriptions,
    )


@pytest.fixture
def network(hass: HomeAssistant) -> Iterator[None]:
    """Have Home Assistant's three discovery integrations hear the network."""
    hass.config.components.update({"dhcp", "ssdp", "zeroconf"})
    hass.data["ssdp"] = {"scanner": _ssdp_scanner()}
    hass.data[DATA_INSTANCE] = SimpleNamespace(
        zeroconf=SimpleNamespace(cache=_zeroconf_cache())
    )
    hass.data[DATA_DISCOVERY] = SimpleNamespace(zeroconf_types={_IPP: [], _ESPHOME: []})

    leases = [
        DhcpServiceInfo(
            ip="192.168.1.37", hostname="printer", macaddress="aabbcc000037"
        ),
        DhcpServiceInfo(ip="192.168.1.5", hostname="lamp", macaddress="aabbcc000005"),
        DhcpServiceInfo(ip="192.168.1.50", hostname="plug", macaddress="aabbcc000050"),
    ]
    with patch(
        "homeassistant.components.dhcp.async_discovered_service_info",
        return_value=leases,
    ):
        yield


@pytest.fixture
def lamp(hass: HomeAssistant) -> str:
    """Return the ID of the lamp, a device Home Assistant has, in the kitchen."""
    entry = MockConfigEntry(domain="wiz", title="Lamp")
    entry.add_to_hass(hass)
    kitchen = ar.async_get(hass).async_create("Kitchen")
    device = dr.async_get(hass).async_get_or_create(
        config_entry_id=entry.entry_id,
        connections={(dr.CONNECTION_NETWORK_MAC, _LAMP_MAC.upper())},
        name="Kitchen lamp",
    )
    dr.async_get(hass).async_update_device(device.id, area_id=kitchen.id)
    return device.id


def _by_ip(result: Any) -> dict[str, dict[str, Any]]:
    """Return the rows of an answer by IP address."""
    return {row["ip"]: row for row in result.data["devices"]}


@pytest.mark.usefixtures("network", "lamp")
async def test_one_row_per_device_sorted_by_ip(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test what every source heard of one device comes together, in IP order."""
    result = await call(_NAME, hass_admin_user)

    assert not result.error, result.data
    assert [row["ip"] for row in result.data["devices"]] == [
        "192.168.1.5",
        "192.168.1.20",
        "192.168.1.37",
        "192.168.1.50",
        "192.168.1.60",
    ]
    assert result.data["total"] == len(result.data["devices"])
    assert result.data["truncated"] is False

    # DHCP's lease and the Zeroconf service on the same IP address.
    printer = _by_ip(result)["192.168.1.37"]
    assert printer["mac"] == _PRINTER_MAC
    assert printer["hostname"] == "printer"
    assert printer["name"] == "Office printer"
    assert printer["model"] == "LaserJet"
    assert printer["sources"] == ["dhcp", "zeroconf"]
    assert printer["mdns"][0]["type"] == "_ipp._tcp"
    assert printer["mdns"][0]["port"] == _IPP_PORT

    # The TV only SSDP heard, with what its UPnP description said.
    tv = _by_ip(result)["192.168.1.20"]
    assert tv["name"] == "Living room TV"
    assert tv["manufacturer"] == "Samsung"
    assert tv["model"] == "QE55"
    assert tv["upnp"][0]["udn"] == "uuid:tv"

    # A speaker whose description Home Assistant never fetched: not now
    # either, as that would be a request on the network.
    speaker = _by_ip(result)["192.168.1.60"]
    assert "name" not in speaker
    assert speaker["upnp"][0]["description_read"] is False


@pytest.mark.usefixtures("network")
async def test_merged_by_mac_address(call: CallTool, hass_admin_user: MockUser) -> None:
    """Test a service with only an IPv6 address joins the lease with its MAC address."""
    result = await call(_NAME, hass_admin_user)

    plug = _by_ip(result)["192.168.1.50"]
    assert plug["mac"] == _PLUG_MAC
    assert plug["sources"] == ["dhcp", "zeroconf"]
    assert plug["ips"] == ["192.168.1.50", "fd00::50"]
    assert not any(row["ip"] == "fd00::50" for row in result.data["devices"])


@pytest.mark.usefixtures("network")
async def test_known_and_unknown(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser, lamp: str
) -> None:
    """Test a device by MAC address, and an entry by IP address, make it known."""
    MockConfigEntry(
        domain="samsungtv", title="TV", data={"host": "192.168.1.20"}
    ).add_to_hass(hass)

    result = await call(_NAME, hass_admin_user)
    rows = _by_ip(result)

    assert rows["192.168.1.5"]["known"] is True
    assert rows["192.168.1.5"]["devices"] == [
        {
            "device_id": lamp,
            "name": "Kitchen lamp",
            "area": "Kitchen",
            "integration": "wiz",
        }
    ]
    assert rows["192.168.1.20"]["known"] is True
    assert rows["192.168.1.20"]["config_entries"][0]["integration"] == "samsungtv"
    assert rows["192.168.1.37"]["known"] is False
    assert (result.data["known"], result.data["unknown"]) == (2, 3)
    assert "spook__ignore_discovery" in result.data["next"]


@pytest.mark.usefixtures("network", "lamp")
async def test_unknown_only(call: CallTool, hass_admin_user: MockUser) -> None:
    """Test asking for what Home Assistant does not know leaves out the lamp."""
    result = await call(_NAME, hass_admin_user, unknown_only=True)

    assert list(_by_ip(result)) == [
        "192.168.1.20",
        "192.168.1.37",
        "192.168.1.50",
        "192.168.1.60",
    ]
    assert all(row["known"] is False for row in result.data["devices"])


@pytest.mark.usefixtures("network")
async def test_known_by_its_configuration_url(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a device without a MAC address is matched by its configuration URL.

    Like an Itho fan over MQTT: no MAC address in the registry, but its web
    page is on its own IP address, or on a hostname it goes by. A device
    behind a bridge has the bridge's page, so it is not matched, and a page
    of Home Assistant itself never is.
    """
    mqtt = MockConfigEntry(domain="mqtt", title="Mosquitto")
    mqtt.add_to_hass(hass)
    devices = dr.async_get(hass)
    fan = devices.async_get_or_create(
        config_entry_id=mqtt.entry_id,
        identifiers={("mqtt", "itho")},
        name="Itho fan",
        configuration_url="http://192.168.1.37/",
    )
    plug = devices.async_get_or_create(
        config_entry_id=mqtt.entry_id,
        identifiers={("mqtt", "plug")},
        name="Plug",
        configuration_url="http://plug.local",
    )
    bridge = devices.async_get_or_create(
        config_entry_id=mqtt.entry_id,
        identifiers={("mqtt", "bridge")},
        name="Bridge",
    )
    devices.async_get_or_create(
        config_entry_id=mqtt.entry_id,
        identifiers={("mqtt", "behind")},
        name="Behind the bridge",
        configuration_url="http://192.168.1.37/",
        via_device_id=bridge.id,
    )
    devices.async_get_or_create(
        config_entry_id=mqtt.entry_id,
        identifiers={("mqtt", "panel")},
        name="Panel",
        configuration_url="homeassistant://config/mqtt",
    )

    result = await call(_NAME, hass_admin_user)
    rows = _by_ip(result)

    assert rows["192.168.1.37"]["known"] is True
    assert rows["192.168.1.37"]["devices"] == [
        {
            "device_id": fan.id,
            "name": "Itho fan",
            "area": None,
            "integration": "mqtt",
            "matched_by": "configuration_url",
        }
    ]
    assert [device["device_id"] for device in rows["192.168.1.50"]["devices"]] == [
        plug.id
    ]
    assert rows["192.168.1.5"]["known"] is False


@pytest.mark.usefixtures("network")
async def test_discovered_and_ignored(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a waiting discovery and an ignored one show, and neither is known."""
    MockConfigEntry(
        domain="ipp",
        title="Office printer",
        source=SOURCE_IGNORE,
        discovery_keys={
            "dhcp": (DiscoveryKey(domain="dhcp", key="aabbcc000037", version=1),)
        },
    ).add_to_hass(hass)
    waiting = {
        "flow_id": "01JFLOWTVSAMSUNG",
        "handler": "samsungtv",
        "context": {
            "source": "ssdp",
            "discovery_key": DiscoveryKey(domain="ssdp", key="uuid:tv", version=1),
        },
    }

    with patch.object(
        hass.config_entries.flow, "async_progress", return_value=[waiting]
    ):
        result = await call(_NAME, hass_admin_user)
    rows = _by_ip(result)

    assert rows["192.168.1.37"]["known"] is False
    assert rows["192.168.1.37"]["ignored"][0]["integration"] == "ipp"
    assert rows["192.168.1.20"]["known"] is False
    assert rows["192.168.1.20"]["discovered"] == [
        {"flow_id": "samsungtv:SUNG", "integration": "samsungtv"}
    ]


@pytest.mark.usefixtures("network")
@pytest.mark.parametrize(
    ("query", "expected"),
    [
        ("laserjet", ["192.168.1.37"]),
        ("AA-BB-CC-00-00-50", ["192.168.1.50"]),
        ("samsung", ["192.168.1.20"]),
        ("192.168.1.6", ["192.168.1.60"]),
        ("PLUG", ["192.168.1.50"]),
    ],
)
async def test_query(
    call: CallTool, hass_admin_user: MockUser, query: str, expected: list[str]
) -> None:
    """Test a query finds a device by model, MAC address, maker, IP or name."""
    result = await call(_NAME, hass_admin_user, query=query)

    assert [row["ip"] for row in result.data["devices"]] == expected


@pytest.mark.usefixtures("network")
async def test_source_and_limit(call: CallTool, hass_admin_user: MockUser) -> None:
    """Test only what one source heard, cut at the limit, still says what others did."""
    result = await call(_NAME, hass_admin_user, source="zeroconf", limit=1)

    assert (result.data["total"], result.data["truncated"]) == (2, True)
    (printer,) = result.data["devices"]
    assert printer["sources"] == ["dhcp", "zeroconf"]


@pytest.mark.usefixtures("network")
async def test_txt_secrets_never_leave(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a token in a TXT record is redacted, and nowhere in the answer."""
    result = await call(_NAME, hass_admin_user)

    printer = _by_ip(result)["192.168.1.37"]
    assert printer["mdns"][0]["properties"]["token"] == REDACTED
    assert _TOKEN not in repr(result.data)


@pytest.mark.usefixtures("network")
async def test_unresolved_services_are_counted(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a service the cache cannot resolve is counted, not looked up."""
    result = await call(_NAME, hass_admin_user)

    assert any("1 announced services" in note for note in result.data["notes"])


async def test_a_missing_source_is_a_note(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a source not loaded, and one that moved, are notes and not a failure."""
    hass.config.components.update({"dhcp", "zeroconf"})
    hass.data[DATA_INSTANCE] = SimpleNamespace(zeroconf=SimpleNamespace())
    hass.data[DATA_DISCOVERY] = SimpleNamespace()

    with patch(
        "homeassistant.components.dhcp.async_discovered_service_info",
        return_value=[
            DhcpServiceInfo(
                ip="192.168.1.5", hostname="lamp", macaddress="aabbcc000005"
            )
        ],
    ):
        result = await call(_NAME, hass_admin_user)

    assert not result.error, result.data
    assert [row["ip"] for row in result.data["devices"]] == ["192.168.1.5"]
    ssdp, zeroconf = result.data["notes"]
    assert ssdp.startswith("ssdp:")
    assert "not loaded" in ssdp
    assert zeroconf.startswith("zeroconf:")
    assert "could not read" in zeroconf


async def test_administrators_only(call: CallTool, paulus: User) -> None:
    """Test somebody who is not an administrator is refused."""
    result = await call(_NAME, paulus)

    assert result.error
