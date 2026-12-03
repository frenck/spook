"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from ....settings import NUMBER_SETTINGS, SWITCH_SETTINGS, async_get_settings
from ....websocket import AbstractSpookWebSocketCommand
from .settings_subscribe import async_describe_settings

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


def _whole_number(value: Any) -> int:
    """Return the value if it is a whole number, and refuse anything else.

    Not coerced: 20.5 or "20" from a frontend is a mistake to hear about, not
    a level to guess. Nor a yes or no, which Python counts as a number.
    """
    if isinstance(value, bool) or not isinstance(value, int):
        msg = "expected a whole number"
        raise vol.Invalid(msg)
    return value


def _yes_or_no(value: Any) -> bool:
    """Return the value if it is a yes or a no, and refuse anything else.

    Not coerced either: "off" or 0 from a frontend is a mistake to hear
    about, not a switch to guess.
    """
    if not isinstance(value, bool):
        msg = "expected true or false"
        raise vol.Invalid(msg)
    return value


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Change Spook's own settings, one or several at once."""

    command = "spook/settings/update"
    admin_only = True
    # Every setting, each optional: a whole number within what it can be,
    # or a switch.
    schema = {
        **{
            vol.Optional(key): vol.All(
                _whole_number, vol.Range(min=setting.lowest, max=setting.highest)
            )
            for key, setting in NUMBER_SETTINGS.items()
        },
        **{vol.Optional(key): _yes_or_no for key in SWITCH_SETTINGS},
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Change what was asked, and answer with every setting as it is now.

        A setting left out stays as it is.
        """
        async_get_settings(hass).async_set(
            {
                key: msg[key]
                for key in (*NUMBER_SETTINGS, *SWITCH_SETTINGS)
                if key in msg
            }
        )

        connection.send_result(msg["id"], {"settings": async_describe_settings(hass)})
