"""Where VS Code may connect to this home from.

Somebody picks it in Spook's panel, under Settings: anywhere, the home's own
network with or without Tailscale, or nowhere. It is about Spook's editor
commands, the ones VS Code uses. Home Assistant's own code editor, and Spook's
panel, do not go through it. AI agents have settings of their own.
"""

from __future__ import annotations

from enum import Enum, auto
from ipaddress import ip_address
from typing import TYPE_CHECKING, Final

from homeassistant.components.http.const import is_supervisor_unix_socket_request
from homeassistant.components.network import async_reload_adapters
from homeassistant.helpers.http import current_request
from homeassistant.util.network import is_local

from ....base.settings import (
    VSCODE_ACCESS,
    VSCODE_ANYWHERE,
    VSCODE_HOME_NETWORK,
    VSCODE_HOME_NETWORK_TAILSCALE,
    VSCODE_NOWHERE,
    async_get_settings,
)
from ....const import LOGGER
from .tailscale import is_on_tailscale, is_tailscale

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant

#: Forever once shipped, each of them: the error code of the handshake, and
#: of what VS Code is handed from a page, when this home does not take VS
#: Code. The extension tells the person why with it.
ERR_VSCODE_NOWHERE: Final = "vscode_access_nowhere"
#: Same, for a home that takes VS Code from its own network only, with or
#: without Tailscale.
ERR_VSCODE_HOME_NETWORK: Final = "vscode_access_home_network"

# What goes along with the code, for whoever reads the message instead. An
# extension of before this setting only says to check the logs.
_MESSAGES: Final = {
    ERR_VSCODE_NOWHERE: (
        "This home does not accept VS Code. An administrator can change that "
        "in Spook's panel, under Settings"
    ),
    ERR_VSCODE_HOME_NETWORK: (
        "This home only accepts VS Code from its own network, or over "
        "Tailscale when that is allowed. An administrator can change that in "
        "Spook's panel, under Settings"
    ),
}


class Origin(Enum):
    """Where VS Code connects from."""

    HOME_NETWORK = auto()
    TAILSCALE = auto()
    ELSEWHERE = auto()


_TAKEN: Final = {
    VSCODE_ANYWHERE: frozenset(Origin),
    VSCODE_HOME_NETWORK_TAILSCALE: frozenset({Origin.HOME_NETWORK, Origin.TAILSCALE}),
    VSCODE_HOME_NETWORK: frozenset({Origin.HOME_NETWORK}),
    VSCODE_NOWHERE: frozenset(),
}


def origin_of(hass: HomeAssistant, connection: ActiveConnection) -> Origin:
    """Return where this connection comes from.

    The home network is the rule Home Assistant has for a user that may only
    sign in from there (`components/http/auth_util.py`), by the address alone.
    Home Assistant Link hands over the address of whoever connects through
    it, so that is from outside. An address that is missing, or that is no
    address, is from outside too. The Supervisor's own socket is from
    inside: only the Supervisor has it, and it is how an app like Studio
    Code Server can come in.

    Home Assistant counts the IPv6 addresses of Tailscale as local, and the
    IPv4 ones not. Here, both are Tailscale, and only when this home is on it
    itself: an internet provider can use the same IPv4 addresses.

    Only right while a command of this connection runs: the request is what
    that command runs in, not what is around a setting that changes later.
    """
    if (request := current_request.get()) is not None and (
        is_supervisor_unix_socket_request(request)
    ):
        return Origin.HOME_NETWORK

    try:
        address = ip_address(connection.remote or "")
    except ValueError:
        return Origin.ELSEWHERE

    if is_tailscale(address):
        return Origin.TAILSCALE if is_on_tailscale(hass) else Origin.ELSEWHERE

    return Origin.HOME_NETWORK if is_local(address) else Origin.ELSEWHERE


async def async_look_for_tailscale(
    hass: HomeAssistant, connection: ActiveConnection
) -> None:
    """Look at the network adapters again for who could be on Tailscale.

    Home Assistant looks when it starts. Somebody can install Tailscale, or
    turn it on, after that.
    """
    try:
        address = ip_address(connection.remote or "")
    except ValueError:
        return

    if is_tailscale(address) and not is_on_tailscale(hass):
        await async_reload_adapters(hass)


def refusal(hass: HomeAssistant, origin: Origin) -> str | None:
    """Return why VS Code may not connect from there, or `None` when it may."""
    access = async_get_settings(hass).choice(VSCODE_ACCESS)
    if origin in _TAKEN[access]:
        return None

    return ERR_VSCODE_NOWHERE if access == VSCODE_NOWHERE else ERR_VSCODE_HOME_NETWORK


def refuse(
    connection: ActiveConnection, msg_id: int, reason: str, *, log: bool = False
) -> None:
    """Say no to VS Code, with the reason and where to change it.

    With `log`, the log has it too. For the handshake: an extension of before
    this setting does not know the reason, and says to check the logs.
    """
    message = _MESSAGES[reason]
    if log:
        LOGGER.warning(
            "VS Code of %s could not connect from %s: %s",
            connection.user.name,
            connection.remote or "an unknown address",
            message,
        )

    connection.send_error(msg_id, reason, f"{message}.")


def nowhere(hass: HomeAssistant) -> bool:
    """Return whether this home takes VS Code from nowhere at all.

    For what a page hands to VS Code: a page cannot know where VS Code
    will connect from, only that it never will.
    """
    return async_get_settings(hass).choice(VSCODE_ACCESS) == VSCODE_NOWHERE
