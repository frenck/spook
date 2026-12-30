"""Whether this home is on Tailscale, and which addresses are out of there."""

from __future__ import annotations

from ipaddress import IPv4Network, IPv6Network, ip_address
from typing import TYPE_CHECKING, Final

from homeassistant.components.network import async_get_loaded_adapters

if TYPE_CHECKING:
    from ipaddress import IPv4Address, IPv6Address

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


def own_tailscale_addresses(hass: HomeAssistant) -> list[str]:
    """Return the IPv4 addresses of this machine in Tailscale.

    Home Assistant turns on only the network adapter it uses itself, so this
    looks at the others as well.
    """
    return [
        ipv4["address"]
        for adapter in async_get_loaded_adapters(hass)
        for ipv4 in adapter["ipv4"]
        if is_tailscale(ip_address(ipv4["address"]))
    ]
