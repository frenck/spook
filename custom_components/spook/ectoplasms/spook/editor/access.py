"""Where VS Code may connect to this home from.

Somebody picks it in Spook's panel, under Settings: anywhere, only from the
home's own network, or nowhere. It is about Spook's editor commands, the
ones VS Code uses. Home Assistant's own code editor, and Spook's panel, do
not go through it. AI agents have settings of their own.
"""

from __future__ import annotations

from ipaddress import ip_address
from typing import TYPE_CHECKING, Final

from homeassistant.components.http.const import is_supervisor_unix_socket_request
from homeassistant.helpers.http import current_request
from homeassistant.util.network import is_local

from ....base.settings import (
    VSCODE_ACCESS,
    VSCODE_ANYWHERE,
    VSCODE_HOME_NETWORK,
    VSCODE_NOWHERE,
    async_get_settings,
)
from ....const import LOGGER

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant

#: Forever once shipped, each of them: the error code of the handshake, and
#: of what VS Code is handed from a page, when this home does not take VS
#: Code. The extension tells the person why with it.
ERR_VSCODE_NOWHERE: Final = "vscode_access_nowhere"
#: Same, for a home that takes VS Code from its own network only.
ERR_VSCODE_HOME_NETWORK: Final = "vscode_access_home_network"

# What goes along with the code, for whoever reads the message instead. An
# extension of before this setting only says to check the logs.
_MESSAGES: Final = {
    ERR_VSCODE_NOWHERE: (
        "This home does not accept VS Code. An administrator can change that "
        "in Spook's panel, under Settings"
    ),
    ERR_VSCODE_HOME_NETWORK: (
        "This home only accepts VS Code from its own network. An "
        "administrator can change that in Spook's panel, under Settings"
    ),
}


def from_home_network(connection: ActiveConnection) -> bool:
    """Return whether this connection comes from the home's own network.

    The rule Home Assistant has for a user that may only sign in from the
    home network (`components/http/auth_util.py`), by the address alone.
    Home Assistant Link hands over the address of whoever connects through
    it, so that is from outside. An address that is missing, or that is no
    address, is from outside too. The Supervisor's own socket is from
    inside: only the Supervisor has it, and it is how an app like Studio
    Code Server can come in.

    Only right while a command of this connection runs: the request is what
    that command runs in, not what is around a setting that changes later.
    """
    if (request := current_request.get()) is not None and (
        is_supervisor_unix_socket_request(request)
    ):
        return True

    try:
        address = ip_address(connection.remote or "")
    except ValueError:
        return False

    return is_local(address)


def refusal(hass: HomeAssistant, *, home_network: bool) -> str | None:
    """Return why VS Code may not connect, or `None` when it may.

    `home_network` is whether it connects from the home's own network, see
    `from_home_network`.
    """
    access = async_get_settings(hass).choice(VSCODE_ACCESS)
    if access == VSCODE_ANYWHERE:
        return None

    if access == VSCODE_HOME_NETWORK and home_network:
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
