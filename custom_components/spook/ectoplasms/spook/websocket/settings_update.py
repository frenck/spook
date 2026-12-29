"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from homeassistant.components import websocket_api

from ....base.settings import (
    BROWSER_TAB_ICON,
    CHOICE_SETTINGS,
    NUMBER_SETTINGS,
    SWITCH_SETTINGS,
    TEXT_SETTINGS,
    async_get_settings,
)
from ....base.websocket import AbstractSpookWebSocketCommand
from ....frontend.browser_tab import async_icon_image
from .settings_subscribe import async_settings_event

if TYPE_CHECKING:
    from collections.abc import Callable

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


def _text(check: Callable[[str], str]) -> Callable[[Any], str | None]:
    """Return what takes a text setting, `None` or empty to unset it.

    The reason a value is refused goes back to the frontend, which shows it.
    """

    def _validate(value: Any) -> str | None:
        if value is None:
            return None

        if not isinstance(value, str):
            msg = "expected text"
            raise vol.Invalid(msg)

        if not value.strip():
            return None

        try:
            return check(value)
        except ValueError as err:
            raise vol.Invalid(str(err)) from err

    return _validate


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Change Spook's own settings, one or several at once."""

    command = "spook/settings/update"
    admin_only = True
    # Every setting, each optional: a whole number within what it can be,
    # a switch, text, or one of a few choices.
    schema = {
        **{
            vol.Optional(key): vol.All(
                _whole_number, vol.Range(min=setting.lowest, max=setting.highest)
            )
            for key, setting in NUMBER_SETTINGS.items()
        },
        **{vol.Optional(key): _yes_or_no for key in SWITCH_SETTINGS},
        **{vol.Optional(key): _text(check) for key, check in TEXT_SETTINGS.items()},
        **{
            vol.Optional(key): vol.In(setting.choices)
            for key, setting in CHOICE_SETTINGS.items()
        },
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Change what was asked, and answer with every setting as it is now.

        A setting left out stays as it is. The answer is an event of
        `spook/settings/subscribe`, home batteries and all.
        """
        # Only an image the panel uploaded as an icon. One that is not there
        # would be a broken image in every tab. And one of somebody else, like
        # the picture of a person, Spook would delete once it is replaced.
        if (icon := msg.get(BROWSER_TAB_ICON)) is not None and (
            async_icon_image(hass, icon) is None
        ):
            connection.send_error(
                msg["id"],
                websocket_api.ERR_NOT_FOUND,
                f"There is no icon {icon} uploaded in Spook's panel",
            )
            return

        # One message is one change: one save, and followers hear it once.
        async_get_settings(hass).async_set(
            numbers={key: msg[key] for key in NUMBER_SETTINGS if key in msg},
            switches={key: msg[key] for key in SWITCH_SETTINGS if key in msg},
            texts={key: msg[key] for key in TEXT_SETTINGS if key in msg},
            choices={key: msg[key] for key in CHOICE_SETTINGS if key in msg},
        )

        connection.send_result(msg["id"], async_settings_event(hass))
