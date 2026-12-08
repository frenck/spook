"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from ....base.websocket import AbstractSpookWebSocketCommand
from ....icons.usage import async_icons_in_use

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Say where every icon of the home is used, for the panel's Icons tab.

    For administrators only: it names every automation, script, dashboard
    and setting, like the panel it is for.
    """

    command = "spook/icons/usages"
    admin_only = True

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Answer with `icons`: per icon, the places it is used in.

        By the icon it draws, like `mdi:lamp`. Each place has `kind`, `id`,
        `name`, and where it has them `edit_url`, `where` (the view of a
        dashboard, the scope of a category) and `as`: what was written,
        when that is another name for the icon, like an old name of a `my:`
        icon. `not_read` names the dashboards that could not be read.

        Kept until something changes it, so ask once per visit.
        """
        connection.send_result(msg["id"], await async_icons_in_use(hass))
