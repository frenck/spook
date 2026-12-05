"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from ....local_icons import async_get_local_icons
from ....websocket import AbstractSpookWebSocketCommand

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Hand out the icons in `spook/icons/`, as path data.

    For everybody: an icon on a dashboard is seen by users without admin
    rights too, and the folder holds nothing but what anyone can see drawn.
    The files that cannot be used are left out, the repair is about those.
    """

    command = "spook/local_icons/list"
    admin_only = False

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Answer with every icon in the folder, read again for the occasion."""
        found = await async_get_local_icons(hass)
        connection.send_result(
            msg["id"],
            {
                "icons": [
                    {
                        "name": name,
                        "path": icon.path,
                        "viewBox": icon.view_box,
                        # Only for a duotone icon, like the frontend has it.
                        **(
                            {"secondaryPath": icon.secondary_path}
                            if icon.secondary_path
                            else {}
                        ),
                    }
                    for name, icon in sorted(found.icons.items())
                ]
            },
        )
