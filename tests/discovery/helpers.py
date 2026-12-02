"""What the discovery tests share: the fixtures of the catalog, as service info.

A fixture is for zeroconf unless its `protocol` says otherwise.
"""

from __future__ import annotations

from ipaddress import ip_address
import json
from pathlib import Path
import time
from typing import Any

from pytest_homeassistant.components.bluetooth import (
    generate_advertisement_data,
    generate_ble_device,
)

from homeassistant.components.bluetooth import BluetoothServiceInfoBleak
from homeassistant.helpers.service_info.dhcp import DhcpServiceInfo
from homeassistant.helpers.service_info.hassio import HassioServiceInfo
from homeassistant.helpers.service_info.ssdp import SsdpServiceInfo
from homeassistant.helpers.service_info.zeroconf import ZeroconfServiceInfo

FIXTURES = Path(__file__).parent / "fixtures"


def zeroconf_info(fixture: dict[str, Any]) -> ZeroconfServiceInfo:
    """Return a fixture as the service info Home Assistant's zeroconf builds.

    `ip_address` is the one Home Assistant hands the flow, `ip_addresses` all
    the device announced, when there is more than that one.
    """
    address = ip_address(fixture["ip_address"])
    return ZeroconfServiceInfo(
        ip_address=address,
        ip_addresses=[
            ip_address(each) for each in fixture.get("ip_addresses", [address])
        ],
        port=fixture["port"],
        hostname=fixture["hostname"],
        type=fixture["type"],
        name=fixture["name"],
        properties=fixture["properties"],
    )


def dhcp_info(fixture: dict[str, Any]) -> DhcpServiceInfo:
    """Return a fixture as the service info Home Assistant's DHCP discovery builds.

    The MAC address in lower case without separators, the host name in lower
    case, the way Home Assistant hands them out.
    """
    return DhcpServiceInfo(
        ip=fixture["ip"],
        hostname=fixture["hostname"].lower(),
        macaddress=fixture["macaddress"].lower().replace(":", ""),
    )


def ssdp_info(fixture: dict[str, Any]) -> SsdpServiceInfo:
    """Return a fixture as the service info Home Assistant's SSDP builds."""
    return SsdpServiceInfo(
        ssdp_usn=fixture["ssdp_usn"],
        ssdp_st=fixture["ssdp_st"],
        ssdp_location=fixture.get("ssdp_location"),
        ssdp_udn=fixture.get("ssdp_udn"),
        ssdp_server=fixture.get("ssdp_server"),
        ssdp_headers=fixture["ssdp_headers"],
        upnp=fixture["upnp"],
    )


def bluetooth_info(fixture: dict[str, Any]) -> BluetoothServiceInfoBleak:
    """Return a fixture as the service info Home Assistant's Bluetooth builds."""
    advertisement = bluetooth_advertisement(fixture)
    return BluetoothServiceInfoBleak(
        name=fixture["name"],
        address=fixture["address"],
        rssi=advertisement.rssi,
        manufacturer_data=advertisement.manufacturer_data,
        service_data=advertisement.service_data,
        service_uuids=advertisement.service_uuids,
        source="local",
        device=generate_ble_device(fixture["address"], fixture["name"]),
        advertisement=advertisement,
        connectable=fixture["connectable"],
        time=time.monotonic(),
        tx_power=advertisement.tx_power,
    )


def bluetooth_advertisement(fixture: dict[str, Any]) -> Any:
    """Return what a Bluetooth fixture advertises, as bleak hands it over."""
    return generate_advertisement_data(
        local_name=fixture["name"],
        manufacturer_data={
            int(company): bytes.fromhex(data)
            for company, data in fixture.get("manufacturer_data", {}).items()
        },
        service_data={
            uuid: bytes.fromhex(data)
            for uuid, data in fixture.get("service_data", {}).items()
        },
        service_uuids=fixture.get("service_uuids", []),
        rssi=fixture.get("rssi", -60),
    )


def app_message(fixture: dict[str, Any]) -> tuple[str, HassioServiceInfo]:
    """Return a fixture as the service an app named, and what Home Assistant builds.

    The config gets the app's name, the way Home Assistant adds it.
    """
    return fixture["service"], HassioServiceInfo(
        config={**fixture["config"], "addon": fixture["name"]},
        name=fixture["name"],
        slug=fixture["slug"],
        uuid=fixture["uuid"],
    )


def fixtures(
    domain: str, kind: str, protocol: str = "zeroconf"
) -> list[dict[str, Any]]:
    """Return the fixtures of an entry for a protocol: `matches` or `look_alikes`."""
    path = FIXTURES / domain / f"{kind}.json"
    return [
        fixture
        for fixture in json.loads(path.read_text(encoding="utf-8"))
        if fixture.get("protocol", "zeroconf") == protocol
    ]
