"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from ....base.websocket import AbstractSpookWebSocketCommand
from ....icons.cleaning import IconCleaningError
from ....icons.composing import (
    DRAWINGS_SCHEMA,
    RECIPE_SCHEMA,
    IconComposingError,
    async_save_composed,
)
from ....icons.iconify import IconifyError, async_icon_file, origin_of
from ....icons.local_icon_writing import LocalIconWriteError
from ....icons.local_icons import MAX_KEYWORD_LENGTH, MAX_KEYWORDS, IconOrigin
from ....icons.uploads import IconSource, async_icon_source, async_save_icon
from .local_icons_clean import SOURCE_FIELDS, SOURCES, trace_settings

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Save a file as one of your icons, in `spook/icons/`, cleaned.

    The file is cleaned again here, the same way as for the preview: what
    the panel showed is never what gets written. Always a `my:` icon. A
    picture is traced again too, with the settings sent along.

    For a file in the folder that Spook cannot use, the cleaned icon takes
    its place, and the file is kept next to it as `<file>.original`.

    An icon of Iconify, by its name like `lucide:heater`, is fetched again
    here, never taken from the browser, and saved with where it came from:
    the source, its licence and who made it.

    A recipe, an icon to start from and steps, is composed again here, and
    saved with the recipe in the file, so it opens in Compose again.
    """

    command = "spook/local_icons/create"
    admin_only = True
    schema = {
        **SOURCE_FIELDS,
        vol.Exclusive("iconify", "source"): vol.All(str, vol.Length(min=3, max=200)),
        vol.Exclusive("recipe", "source"): RECIPE_SCHEMA,
        # For a recipe: the icons of a set Spook cannot read itself.
        vol.Optional("drawings"): DRAWINGS_SCHEMA,
        vol.Required("name"): vol.All(str, vol.Length(min=1, max=255)),
        vol.Optional("keywords", default=list): vol.All(
            [vol.All(str, vol.Length(max=MAX_KEYWORD_LENGTH))],
            vol.Length(max=MAX_KEYWORDS),
        ),
        # Write over an icon of the same name.
        vol.Optional("replace", default=False): bool,
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Clean, write, read back, and answer with the icon's full name.

        Fails with why, as the error code: `invalid_name`, `taken`,
        `too_many`, `not_found`, `not_written`, the code of a file that
        cannot be cleaned, like `text`, one of Iconify that gave no
        answer, like `iconify_unreachable`, or a recipe that makes no icon,
        like `unknown_icon`.
        """
        if "recipe" in msg:
            await self._async_save_composed(hass, connection, msg)
            return

        if not any(key in msg for key in (*SOURCES, "iconify")):
            connection.send_error(
                msg["id"],
                "invalid_format",
                "Send the content, a picture, a file, or an icon",
            )
            return

        origin: IconOrigin | None = None
        try:
            if "iconify" in msg:
                content, found_set = await async_icon_file(hass, msg["iconify"])
                source = IconSource(content, None)
                origin = origin_of(msg["iconify"], found_set)
            else:
                source = await async_icon_source(
                    hass,
                    content=msg.get("content"),
                    file_name=msg.get("file_name"),
                    folder_file_name=msg.get("file"),
                    picture=msg.get("picture"),
                )
            icon = await async_save_icon(
                hass,
                source,
                msg["name"],
                fit=msg.get("fit"),
                replace=msg["replace"],
                keywords=msg["keywords"],
                origin=origin,
                trace=trace_settings(msg),
            )
        except (IconCleaningError, IconifyError, LocalIconWriteError) as err:
            connection.send_error(msg["id"], err.code, str(err))
            return

        connection.send_result(msg["id"], {"icon": icon})

    async def _async_save_composed(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Compose the recipe again, write it, and answer with the icon's name."""
        try:
            icon, _ = await async_save_composed(
                hass,
                msg["recipe"],
                msg["name"],
                sent=msg.get("drawings"),
                keywords=msg["keywords"],
                replace=msg["replace"],
            )
        except (IconComposingError, LocalIconWriteError) as err:
            connection.send_error(msg["id"], err.code, str(err))
            return

        connection.send_result(msg["id"], {"icon": icon})
