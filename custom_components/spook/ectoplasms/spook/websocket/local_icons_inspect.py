"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from ....local_icons import LOCAL_ICONS_FOLDER, async_get_local_icons, meant_icon
from ....websocket import AbstractSpookWebSocketCommand

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Hand out what `spook/icons/` holds, for the Icons tab of the panel.

    The icons, like `spook/local_icons/list` does, and next to them the
    files that cannot be used, with the reason the repair gives. For
    administrators only: a file name and why it fails is about the
    configuration, not about what a dashboard draws.

    The icons come along here, not only from the list, so the panel shows
    them also without the dashboard bundle, which is what draws them
    anywhere else.
    """

    command = "spook/local_icons/inspect"
    admin_only = True

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Answer with the icons and the files that cannot be used, read again."""
        found = await async_get_local_icons(hass)
        connection.send_result(
            msg["id"],
            {
                "folder": LOCAL_ICONS_FOLDER,
                "folder_exists": found.folder_exists,
                "icons": [
                    {
                        "name": name,
                        "path": icon.path,
                        "viewBox": icon.view_box,
                        **(
                            {"secondaryPath": icon.secondary_path}
                            if icon.secondary_path
                            else {}
                        ),
                    }
                    for name, icon in sorted(found.icons.items())
                ],
                "unusable": [
                    {
                        "file": file,
                        # The icon it is meant to be, like the repair says.
                        "icon": meant_icon(file),
                        "reason": reason,
                    }
                    for file, reason in sorted(found.unusable.items())
                ],
            },
        )
