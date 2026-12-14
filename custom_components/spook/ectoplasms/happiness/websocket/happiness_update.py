"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import voluptuous as vol

from ....base.settings import async_get_settings
from ....base.websocket import AbstractSpookWebSocketCommand
from ....happiness.catalogue import CHECKS

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant

# The error code of a switch for a check that has none. Forever once shipped.
ERR_CANNOT_SWITCH: Final = "cannot_switch"

_CAN_SWITCH_OFF: Final = frozenset(
    check.key for check in CHECKS if check.can_switch_off
)


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Switch checks of Spook's happiness off or on, one or several at once.

    Spook's own rules are not switched here, but with `spook/rules/update`.
    """

    command = "spook/happiness/update"
    admin_only = True
    schema = {
        vol.Required("checks"): vol.All({str: bool}, vol.Length(min=1)),
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Switch the checks, and answer once they are.

        All or nothing: one check that cannot be switched, and none is. The
        happiness without them comes over `spook/happiness/subscribe`.
        """
        switches: dict[str, bool] = msg["checks"]
        if refused := sorted(set(switches) - _CAN_SWITCH_OFF):
            connection.send_error(
                msg["id"],
                ERR_CANNOT_SWITCH,
                f"Spook cannot switch {', '.join(refused)}.",
            )
            return

        async_get_settings(hass).async_set_happiness_checks_enabled(switches)
        connection.send_result(msg["id"])
