"""Where VS Code connects from, and whether this home takes it from there."""

from __future__ import annotations

from typing import TYPE_CHECKING
from unittest.mock import MagicMock

import pytest

from homeassistant.components.http.const import KEY_SUPERVISOR_UNIX_SOCKET
from homeassistant.helpers.http import current_request

from custom_components.spook.base.settings import VSCODE_ACCESS, async_get_settings
from custom_components.spook.ectoplasms.spook.editor.access import (
    from_home_network,
    nowhere,
    refusal,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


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
        # Tailscale over IPv6: in a private range, so the home network.
        "fd7a:115c:a1e0::1",
    ],
)
def test_the_home_network(address: str) -> None:
    """An address Home Assistant counts as local is the home network."""
    assert from_home_network(_connection(address))


@pytest.mark.parametrize(
    "address",
    [
        "203.0.113.9",
        "8.8.8.8",
        "2001:db8::1",
        # Tailscale over IPv4: carrier grade NAT, not a private range.
        "100.101.102.103",
        # Nothing, or no address at all.
        None,
        "",
        "homeassistant.local",
        "192.168.1.300",
    ],
)
def test_from_outside(address: str | None) -> None:
    """Any other address is from outside, and so is one that cannot be read."""
    assert not from_home_network(_connection(address))


def test_the_supervisor_socket_is_the_home_network() -> None:
    """Only the Supervisor has it, and it has no address."""
    request = MagicMock()
    request.get.side_effect = {KEY_SUPERVISOR_UNIX_SOCKET: True}.get
    token = current_request.set(request)
    try:
        assert from_home_network(_connection(""))
    finally:
        current_request.reset(token)


@pytest.mark.parametrize(
    ("access", "home_network", "expected"),
    [
        ("anywhere", True, None),
        ("anywhere", False, None),
        ("home_network", True, None),
        ("home_network", False, "vscode_access_home_network"),
        ("nowhere", True, "vscode_access_nowhere"),
        ("nowhere", False, "vscode_access_nowhere"),
    ],
)
def test_each_choice(
    hass: HomeAssistant,
    access: str,
    home_network: bool,  # noqa: FBT001
    expected: str | None,
) -> None:
    """Anywhere takes all, the home network only its own, nowhere none."""
    async_get_settings(hass).async_set(choices={VSCODE_ACCESS: access})

    assert refusal(hass, home_network=home_network) == expected
    assert nowhere(hass) is (access == "nowhere")
