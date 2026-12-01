"""What the discovery tests share: the fixtures of the catalog, as service info."""

from __future__ import annotations

from ipaddress import ip_address
import json
from pathlib import Path
from typing import Any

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


def fixtures(domain: str, kind: str) -> list[dict[str, Any]]:
    """Return the fixtures of an entry: `matches` or `look_alikes`."""
    path = FIXTURES / domain / f"{kind}.json"
    return json.loads(path.read_text(encoding="utf-8"))
