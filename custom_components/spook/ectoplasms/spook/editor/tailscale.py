"""Whether this home is on Tailscale, and which addresses are out of there."""

from __future__ import annotations

from ipaddress import IPv4Network, IPv6Network, ip_address
from typing import TYPE_CHECKING, Final

from homeassistant.components.network import async_get_loaded_adapters

if TYPE_CHECKING:
    from ipaddress import IPv4Address, IPv6Address

    from homeassistant.components.network import Adapter
    from homeassistant.core import HomeAssistant

# Tailscale gives every machine an address out of both of these. An internet
# provider can hand out the IPv4 ones too.
_IPV4: Final = IPv4Network("100.64.0.0/10")
_IPV6: Final = IPv6Network("fd7a:115c:a1e0::/48")


def is_tailscale(address: IPv4Address | IPv6Address) -> bool:
    """Return whether Tailscale could have handed out this address."""
    if address.version == 4:  # noqa: PLR2004
        return address in _IPV4

    if (ipv4 := address.ipv4_mapped) is not None:
        return ipv4 in _IPV4

    return address in _IPV6


def _is_adapter_of_tailscale(adapter: Adapter) -> bool:
    """Return whether Tailscale made this network adapter.

    An IPv4 address alone does not tell: an internet provider can hand out the
    same ones. Tailscale names its adapter after itself on Linux and Windows.
    On macOS it does not, and then its IPv6 address tells.
    """
    return adapter["name"].lower().startswith("tailscale") or any(
        ip_address(ipv6["address"]) in _IPV6 for ipv6 in adapter["ipv6"]
    )


def _own_addresses(hass: HomeAssistant) -> list[IPv4Address | IPv6Address]:
    """Return the addresses of this machine in Tailscale.

    Home Assistant turns on only the network adapter it uses itself, so this
    looks at the others as well.
    """
    return [
        address
        for adapter in async_get_loaded_adapters(hass)
        if _is_adapter_of_tailscale(adapter)
        for configured in (*adapter["ipv4"], *adapter["ipv6"])
        if is_tailscale(address := ip_address(configured["address"]))
    ]


def is_on_tailscale(hass: HomeAssistant) -> bool:
    """Return whether this machine is on Tailscale."""
    return bool(_own_addresses(hass))


def own_tailscale_addresses(hass: HomeAssistant) -> list[str]:
    """Return the IPv4 addresses of this machine in Tailscale."""
    return [
        str(address)
        for address in _own_addresses(hass)
        if address.version == 4  # noqa: PLR2004
    ]
