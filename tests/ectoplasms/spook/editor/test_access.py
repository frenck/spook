"""Where VS Code connects from, and whether this home takes it from there."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any
from unittest.mock import MagicMock, patch

import pytest

from homeassistant.components.http.const import KEY_SUPERVISOR_UNIX_SOCKET
from homeassistant.components.network import async_get_loaded_network
from homeassistant.helpers.http import current_request
from homeassistant.setup import async_setup_component

from custom_components.spook.base.settings import VSCODE_ACCESS, async_get_settings
from custom_components.spook.ectoplasms.spook.editor.access import (
    Origin,
    async_look_for_tailscale,
    nowhere,
    origin_of,
    refusal,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


@pytest.fixture(name="network_home")
async def fixture_network_home(hass: HomeAssistant) -> None:
    """Set up what knows the network adapters of this machine."""
    assert await async_setup_component(hass, "network", {})


def _connection(address: str | None) -> MagicMock:
    """Return a connection from this address, as Home Assistant has it."""
    return MagicMock(remote=address)


@pytest.mark.parametrize(
    "address",
    [
        # The machine itself: the terminal of VS Code in the home.
        "127.0.0.1",
        "::1",
        "::ffff:127.0.0.1",
        # The home network.
        "192.168.1.20",
        "10.0.0.5",
        "172.16.4.2",
        # The Docker network of Home Assistant: the Supervisor, and an app
        # like Studio Code Server.
        "172.30.32.2",
        "172.30.33.5",
        "fd00::5",
        # Link local.
        "169.254.10.1",
        "fe80::1",
    ],
)
def test_the_home_network(hass: HomeAssistant, address: str) -> None:
    """An address Home Assistant counts as local is the home network."""
    assert origin_of(hass, _connection(address)) is Origin.HOME_NETWORK


@pytest.mark.parametrize(
    "address",
    [
        "203.0.113.9",
        "8.8.8.8",
        "2001:db8::1",
        # Nothing, or no address at all.
        None,
        "",
        "homeassistant.local",
        "192.168.1.300",
    ],
)
def test_from_outside(hass: HomeAssistant, address: str | None) -> None:
    """Any other address is from outside, and so is one that cannot be read."""
    assert origin_of(hass, _connection(address)) is Origin.ELSEWHERE


def _adapter(
    *addresses: str, name: str = "tailscale0", ipv6: str | None = None
) -> dict[str, Any]:
    """Return a network adapter Home Assistant does not use, with this address."""
    return {
        "name": name,
        "enabled": False,
        "ipv4": [{"address": address, "network_prefix": 32} for address in addresses],
        "ipv6": [{"address": ipv6, "network_prefix": 128}] if ipv6 else [],
    }


@pytest.mark.parametrize(
    "address",
    ["100.101.102.103", "::ffff:100.101.102.103", "fd7a:115c:a1e0::1"],
)
@pytest.mark.parametrize(
    ("own", "origin"),
    [
        (_adapter("100.64.0.1"), Origin.TAILSCALE),
        (_adapter("100.64.0.1", name="Tailscale"), Origin.TAILSCALE),
        # On macOS, the name says nothing.
        (
            _adapter("100.64.0.1", name="utun4", ipv6="fd7a:115c:a1e0::2"),
            Origin.TAILSCALE,
        ),
        (_adapter(ipv6="fd7a:115c:a1e0::2"), Origin.TAILSCALE),
        # An internet provider can hand out such an address too, also to the
        # machine itself.
        (_adapter("100.70.0.2", name="eth0"), Origin.ELSEWHERE),
        (_adapter("100.70.0.2", name="eth0", ipv6="2001:db8::2"), Origin.ELSEWHERE),
        (_adapter("192.168.1.10", name="eth0"), Origin.ELSEWHERE),
        # Tailscale is there, and not connected.
        (_adapter(), Origin.ELSEWHERE),
    ],
)
@pytest.mark.usefixtures("network_home")
async def test_tailscale_only_counts_for_a_home_that_is_on_it(
    hass: HomeAssistant, address: str, own: dict[str, Any], origin: Origin
) -> None:
    """Whatever Home Assistant itself says about the address."""
    with patch.object(async_get_loaded_network(hass), "adapters", [own]):
        assert origin_of(hass, _connection(address)) is origin


@pytest.mark.parametrize(
    ("address", "origin"),
    [
        ("100.101.102.103", Origin.TAILSCALE),
        # No reason to look.
        ("203.0.113.9", Origin.ELSEWHERE),
        (None, Origin.ELSEWHERE),
    ],
)
@pytest.mark.usefixtures("network_home")
async def test_tailscale_that_came_after_the_start_is_found(
    hass: HomeAssistant, address: str | None, origin: Origin
) -> None:
    """Home Assistant looks at the adapters when it starts, Spook once more."""
    connection = _connection(address)
    network = async_get_loaded_network(hass)
    with (
        patch.object(network, "adapters", [_adapter("192.168.1.10")]),
        patch(
            "homeassistant.components.network.network.async_load_adapters",
            return_value=[{**_adapter("100.64.0.1"), "auto": False}],
        ) as load,
    ):
        await async_look_for_tailscale(hass, connection)
        assert origin_of(hass, connection) is origin
        assert load.called is (origin is Origin.TAILSCALE)

        # Found once is enough.
        load.reset_mock()
        await async_look_for_tailscale(hass, connection)
        load.assert_not_called()


def test_the_supervisor_socket_is_the_home_network(hass: HomeAssistant) -> None:
    """Only the Supervisor has it, and it has no address."""
    request = MagicMock()
    request.get.side_effect = {KEY_SUPERVISOR_UNIX_SOCKET: True}.get
    token = current_request.set(request)
    try:
        assert origin_of(hass, _connection("")) is Origin.HOME_NETWORK
    finally:
        current_request.reset(token)


@pytest.mark.parametrize(
    ("access", "taken"),
    [
        ("anywhere", {Origin.HOME_NETWORK, Origin.TAILSCALE, Origin.ELSEWHERE}),
        ("home_network_tailscale", {Origin.HOME_NETWORK, Origin.TAILSCALE}),
        ("home_network", {Origin.HOME_NETWORK}),
        ("nowhere", set()),
    ],
)
def test_each_choice(hass: HomeAssistant, access: str, taken: set[Origin]) -> None:
    """Every choice takes a bit less than the one before it."""
    async_get_settings(hass).async_set(choices={VSCODE_ACCESS: access})

    reason = (
        "vscode_access_nowhere" if access == "nowhere" else "vscode_access_home_network"
    )
    for origin in Origin:
        assert refusal(hass, origin) == (None if origin in taken else reason)

    assert nowhere(hass) is (access == "nowhere")
