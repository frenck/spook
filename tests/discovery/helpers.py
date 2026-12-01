"""What the discovery tests share: the fixtures of the catalog, as service info.

A fixture is for zeroconf unless its `protocol` says otherwise.
"""

from __future__ import annotations

from ipaddress import ip_address
import json
from pathlib import Path
from typing import Any

from homeassistant.helpers.service_info.dhcp import DhcpServiceInfo
from homeassistant.helpers.service_info.ssdp import SsdpServiceInfo
from homeassistant.helpers.service_info.zeroconf import ZeroconfServiceInfo

FIXTURES = Path(__file__).parent / "fixtures"


def zeroconf_info(fixture: dict[str, Any]) -> ZeroconfServiceInfo:
    """Return a fixture as the service info Home Assistant's zeroconf builds."""
    address = ip_address(fixture["ip_address"])
    return ZeroconfServiceInfo(
        ip_address=address,
        ip_addresses=[address],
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
